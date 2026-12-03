using System.Text.Json;
using BaseApi.Service.Features.Orchestration.Projection;
using BaseApi.Service.Features.Workflow.Delete;
using BaseApi.Core.Persistence;
using BaseApi.Service.Features.Cache;
using BaseApi.Service.Features.Workflow;
using Messaging.Contracts;
using Messaging.Transport;
using Microsoft.EntityFrameworkCore;
using Microsoft.Extensions.Logging;

namespace BaseApi.Service.Features.Orchestration.Messaging;

/// <summary>
/// Projects a workflow definition into L2 and marks it live. The only component that writes a workflow store; the one
/// other writer under a workflow's key, <see cref="RefreshCacheHandler"/>, rewrites a single cache's dictionary.
/// <para>
/// <b>The caches are already in L2.</b> The start's HTTP request uploaded and verified every
/// bound cache (<see cref="StartCacheUploader"/>) and stamped each <see cref="CacheRefL1.Version"/> with the cache
/// row's <c>xmin</c>, read before its items. A message with no inline caches whose refs all carry a version (no refs
/// counts) is therefore handled without validating or writing caches: deleting guard → row check → the definition
/// (<see cref="L2ProjectionWriter.WriteDefinitionAsync"/>: store, names, removed steps) → <b>the version compare</b>
/// → the live-set add → the <c>OrchestrationStarted</c> announcement.
/// </para>
/// <para>
/// <b>The version compare closes the item-edit gap, and runs BEFORE the live add.</b> A refresh reaches only live
/// workflows, so an item edit committed between the upload's read and the live add would reach nobody. Each ref's
/// current <c>xmin</c> is re-read: a cache whose version moved is rewritten from its rows page by page
/// (<see cref="L2ProjectionWriter.RewriteRecordedCacheAsync"/>), a cache whose row is gone is skipped with a warning. Before the
/// live add, a catch-up write that fails throws with the workflow NOT live (parked or requeued by the consumer's
/// classifier) instead of live on a half-written cache; an edit committed after the compare queues a refresh, which
/// the serially consumed control queue runs after this message, when the workflow is live.
/// </para>
/// <para>
/// <b>An old message is not projected.</b> Inline caches, or any ref without a version, mark a message sent before
/// the 2026-12-02 upload existed. It is logged as an error and acknowledged, neither written nor made live: the
/// workflow stays stopped until Start is pressed again, which uploads its caches. (The inline path read and wrote a
/// whole cache at once; it was removed with the paged upload.)
/// </para>
/// <para>
/// <b>The starting marker is always released.</b> The start request takes <c>skp:starting:{id}</c> before it sends
/// this message; once the message is read, the handler deletes the marker in a <c>finally</c> — on success, on the
/// deleting guard's early return and on a fault — so a failed start does not stay "being started" until the TTL. A
/// release that fails is logged and never replaces the handler's own outcome.
/// </para>
/// <para>
/// <b>Write, then join the live set, unconditionally.</b> There is no check for whether the workflow is
/// already projected: a start is a statement about what the stored workflow should be, not a request to
/// create something new, so it applies whether or not something is there. Running it twice with the
/// same definition leaves the same state, which is what lets the message be redelivered freely — after
/// a failure part-way through, after a broker redelivery, or after the gate reopens.
/// </para>
/// <para>
/// <b>The live set is joined only after the write.</b> Every orchestrator hydrates from the live set and
/// reads the store of each id it finds there, so an id that joined first could be read before its store
/// exists. The write itself aligns only what this workflow owns — its hash, its caches and its steps'
/// names — and deletes nothing that belongs to any other workflow.
/// </para>
/// <para>
/// <b>Validation already happened, upstream, before this message existed.</b> Nothing is re-checked
/// here: a definition that reached the queue was accepted, and refusing it now would park work the
/// caller was already told had been accepted. What this handler still refuses is a body it cannot
/// read at all, which is a different failure and is not recoverable by retrying.
/// </para>
/// </summary>
internal sealed class StartOrchestrationHandler : IQueueMessageHandler
{
    private readonly L2ProjectionWriter _writer;
    private readonly L2LiveSet _live;
    private readonly IQueueFanoutPublisher _publisher;
    private readonly ILogger<StartOrchestrationHandler> _logger;
    private readonly IWorkflowRunGuard _runGuard;
    private readonly BaseDbContext? _db;
    private readonly CacheItemsStore? _items;

    public StartOrchestrationHandler(
        L2ProjectionWriter writer, L2LiveSet live, IQueueFanoutPublisher publisher,
        ILogger<StartOrchestrationHandler> logger, IWorkflowRunGuard runGuard,
        BaseDbContext? db = null, CacheItemsStore? items = null)
    {
        _db        = db;
        _items     = items;
        _runGuard  = runGuard ?? throw new ArgumentNullException(nameof(runGuard));
        _writer    = writer ?? throw new ArgumentNullException(nameof(writer));
        _live      = live ?? throw new ArgumentNullException(nameof(live));
        _publisher = publisher ?? throw new ArgumentNullException(nameof(publisher));
        _logger    = logger ?? throw new ArgumentNullException(nameof(logger));
    }

    public string MessageType => MessageTypes.StartOrchestration;

    public async Task HandleAsync(ReadOnlyMemory<byte> body, CancellationToken ct)
    {
        // A body that will not deserialize, or one carrying no workflow, is a producer defect. It
        // throws, and the consumer parks it — retrying cannot turn an unreadable message into a
        // readable one, and the message is worth more parked where it can be inspected.
        var message = JsonSerializer.Deserialize<StartOrchestration>(body.Span, MessagingJson.Options)
                      ?? throw new JsonException("start message deserialized to null");

        var workflow = message.Workflow
                       ?? throw new JsonException("start message carries no workflow");

        if (workflow.WorkflowId == Guid.Empty)
        {
            throw new JsonException("start message carries an empty workflow id");
        }

        try
        {
            await ProjectAsync(workflow, ct).ConfigureAwait(false);
        }
        finally
        {
            await ReleaseStartingMarkerAsync(workflow.WorkflowId).ConfigureAwait(false);
        }
    }

    private async Task ProjectAsync(WorkflowL1 workflow, CancellationToken ct)
    {
        // A start queued before its workflow's deletion began is never projected (2026-10-10): applied now, the id
        // would be live with no row left to stop it by. Acknowledged, not parked: there is nothing to retry.
        if (await _runGuard.IsDeletingAsync(workflow.WorkflowId, ct).ConfigureAwait(false))
        {
            _logger.LogWarning("workflow {WorkflowId} is being deleted or was deleted; its start is not projected", workflow.WorkflowId);
            return;
        }

        // A workflow deleted while its start uploaded its caches (2026-12-02): projected now, it would be live with no
        // row behind it. Acknowledged, not parked, like the deleting guard. No database (a test) skips it.
        if (_db is not null
            && !await _db.Set<WorkflowEntity>().AsNoTracking().AnyAsync(w => w.Id == workflow.WorkflowId, ct).ConfigureAwait(false))
        {
            _logger.LogWarning("workflow {WorkflowId} no longer exists; its start is not projected", workflow.WorkflowId);
            return;
        }

        // A message from before the upload existed (2026-12-02): acknowledged, not parked, and not projected. Its
        // caches were never uploaded, and reading them whole here is what the paged upload removed.
        if (!IsVersioned(workflow))
        {
            _logger.LogError(
                "workflow {WorkflowId}: start message from before 2026-12-02; press Start again (not projected)",
                workflow.WorkflowId);
            return;
        }

        _logger.LogInformation(
            "projecting workflow {WorkflowId} with {StepCount} step(s)",
            workflow.WorkflowId, workflow.Steps?.Count ?? 0);

        await _writer.WriteDefinitionAsync(workflow, ct).ConfigureAwait(false);

        // Before the live add: a catch-up write that fails must leave the workflow not live.
        await CatchUpEditedCachesAsync(workflow.WorkflowId, workflow.CacheRefs ?? [], ct).ConfigureAwait(false);

        // Live only once written: a replica hydrating from the live set must never find an id whose
        // store is not there yet.
        await _live.AddAsync(workflow.WorkflowId).ConfigureAwait(false);

        // The announcement goes out only now, because only now is "validated AND written" true. The
        // service validated before it sent this message; the write happened just above. A replica
        // reading L2 on an announcement published any earlier could see the previous definition, or
        // none, and could not distinguish that from a workflow that was never started.
        //
        // A failure here escapes as a transient send fault, so the delivery is requeued and the whole
        // handler runs again — the write and the live-set add are unconditional and idempotent by
        // design, so the repeat is safe, and the replicas learn about the projection on the retry.
        await _publisher.PublishAsync(
            OrchestratorFanout.Exchange, MessageTypes.OrchestrationStarted,
            new OrchestrationStarted(workflow.WorkflowId), ct).ConfigureAwait(false);
    }

    /// <summary>
    /// The start request uploaded the caches: no inline caches, and every ref carries the version the upload read.
    /// No refs at all counts — the upload ran (and aligned the roots field) with nothing to write.
    /// </summary>
    private static bool IsVersioned(WorkflowL1 workflow)
        => workflow.Caches is not { Count: > 0 }
           && (workflow.CacheRefs ?? []).All(r => r.Version is not null);

    /// <summary>
    /// Re-reads every ref's row version (<c>xmin</c>, as <see cref="StartCacheUploader"/> reads it) in one query. A
    /// cache whose version differs from the one the upload stamped had an item edit since, and is rewritten from its
    /// rows now, page by page; a cache whose row is gone is skipped with a warning.
    /// </summary>
    private async Task CatchUpEditedCachesAsync(Guid workflowId, IReadOnlyList<CacheRefL1> refs, CancellationToken ct)
    {
        if (refs.Count == 0)
        {
            return;
        }

        if (_db is null || _items is null)
        {
            throw new InvalidOperationException("start message carries cache refs but the handler has no database");
        }

        var ids = refs.Select(r => r.CacheId).Distinct().ToList();
        var versions = await _db.Set<CacheEntity>().AsNoTracking()
            .Where(c => ids.Contains(c.Id))
            .Select(c => new { c.Id, Version = EF.Property<uint>(c, "xmin") })
            .ToDictionaryAsync(c => c.Id, c => c.Version, ct)
            .ConfigureAwait(false);

        foreach (var r in refs)
        {
            if (!versions.TryGetValue(r.CacheId, out var current))
            {
                _logger.LogWarning("cache {CacheId} ({CacheRoot}) no longer exists; not caught up", r.CacheId, r.Root);
                continue;
            }

            if (current == r.Version)
            {
                continue;
            }

            _logger.LogInformation(
                "cache {CacheId} ({CacheRoot}) changed since the start's upload (version {Uploaded} -> {Current}); rewriting it",
                r.CacheId, r.Root, r.Version, current);

            if (!await _writer.RewriteRecordedCacheAsync(workflowId, r.Root, _items.ReadBatchesAsync(r.CacheId, ct), ct)
                    .ConfigureAwait(false))
            {
                // The upload recorded every root, so this is unexpected; the workflow starts on what was uploaded.
                _logger.LogWarning(
                    "cache {CacheId} ({CacheRoot}) is not among workflow {WorkflowId}'s recorded roots; not caught up",
                    r.CacheId, r.Root, workflowId);
            }
        }
    }

    /// <summary>Deletes the starting marker. A failure is logged and never masks the handler's own outcome.</summary>
    private async Task ReleaseStartingMarkerAsync(Guid workflowId)
    {
        try
        {
            await _runGuard.EndStartAsync(workflowId, CancellationToken.None).ConfigureAwait(false);
        }
        catch (Exception ex)
        {
            _logger.LogWarning(ex, "workflow {WorkflowId}: the starting marker was not released; its TTL frees it", workflowId);
        }
    }
}
