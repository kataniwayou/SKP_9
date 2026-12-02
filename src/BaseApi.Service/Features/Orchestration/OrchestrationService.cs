using BaseApi.Core.Exceptions;
using BaseApi.Core.Persistence;
using BaseApi.Service.Features.Cache;
using BaseApi.Service.Features.Orchestration.Loading;
using BaseApi.Service.Features.Orchestration.Projection;
using BaseApi.Service.Features.Orchestration.Validation;
using BaseApi.Service.Features.Workflow;
using BaseApi.Service.Features.Workflow.Delete;
using FluentValidation;
using FluentValidation.Results;
using Messaging.Contracts;
using Messaging.Transport;
using Microsoft.EntityFrameworkCore;
using Microsoft.Extensions.Logging;
using StackExchange.Redis;

namespace BaseApi.Service.Features.Orchestration;

/// <summary>
/// Thin cross-entity orchestrator. Deliberately not a <c>BaseService</c> subclass — there is no
/// single entity to project.
/// <para>
/// <b>Both verbs validate synchronously and apply asynchronously, and the split is the design.</b>
/// Everything that can tell the caller they are wrong — an unknown workflow, a cyclic graph,
/// mismatched schemas, a dead processor — happens here, while there is still a request to answer. The
/// projection write itself is sent to a durable queue and applied by a consumer, because it is the one
/// step that must survive the store being unavailable, and no HTTP request can wait that long.
/// </para>
/// <para>
/// <b>The start writes one thing to the projection store itself: the workflow's caches</b> (2026-12-02).
/// It refuses a workflow that is running or being started, takes the starting marker, uploads every bound
/// cache and reads it back, and only then sends the start message — a cache that did not arrive whole is a
/// 422 and nothing is sent. The stop path still writes nothing. Every other contact is a read, such as the
/// liveness gate's, which produce a 422 for a dead processor and a 500 for a transport fault — tagged with
/// a stable operation name so the response body names an operation rather than an error.
/// </para>
/// </summary>
public sealed class OrchestrationService
{
    private readonly BaseDbContext _db;
    private readonly IWorkflowGraphLoader _loader;
    private readonly CycleDetector _cycleDetector;
    private readonly SchemaEdgeValidator _schemaEdgeValidator;
    private readonly PayloadConfigSchemaValidator _payloadConfigSchemaValidator;
    private readonly ProcessorLivenessValidator _processorLivenessValidator;
    private readonly MissingCacheValidator _missingCacheValidator;
    private readonly StartCacheUploader _cacheUploader;
    private readonly IQueueSender _sender;
    private readonly ILogger<OrchestrationService> _logger;
    private readonly IWorkflowRunGuard _runGuard;

    // The constructor is internal rather than public: it accepts internal seam types, which the
    // compiler forbids on a public member. The class itself stays public and sealed so the
    // controller can inject the concrete type. Dependency injection resolves this in-assembly.
    internal OrchestrationService(
        BaseDbContext db,
        IWorkflowGraphLoader loader,
        CycleDetector cycleDetector,
        SchemaEdgeValidator schemaEdgeValidator,
        PayloadConfigSchemaValidator payloadConfigSchemaValidator,
        ProcessorLivenessValidator processorLivenessValidator,
        MissingCacheValidator missingCacheValidator,
        StartCacheUploader cacheUploader,
        IQueueSender sender,
        ILogger<OrchestrationService> logger,
        IWorkflowRunGuard runGuard)
    {
        _runGuard                     = runGuard                     ?? throw new ArgumentNullException(nameof(runGuard));
        _missingCacheValidator        = missingCacheValidator        ?? throw new ArgumentNullException(nameof(missingCacheValidator));
        _cacheUploader                = cacheUploader                ?? throw new ArgumentNullException(nameof(cacheUploader));
        _db                           = db                           ?? throw new ArgumentNullException(nameof(db));
        _loader                       = loader                       ?? throw new ArgumentNullException(nameof(loader));
        _cycleDetector                = cycleDetector                ?? throw new ArgumentNullException(nameof(cycleDetector));
        _schemaEdgeValidator          = schemaEdgeValidator          ?? throw new ArgumentNullException(nameof(schemaEdgeValidator));
        _payloadConfigSchemaValidator = payloadConfigSchemaValidator ?? throw new ArgumentNullException(nameof(payloadConfigSchemaValidator));
        _processorLivenessValidator   = processorLivenessValidator   ?? throw new ArgumentNullException(nameof(processorLivenessValidator));
        _sender                       = sender                       ?? throw new ArgumentNullException(nameof(sender));
        _logger                       = logger                       ?? throw new ArgumentNullException(nameof(logger));
    }

    /// <summary>
    /// Validates one workflow and its graph, then sends the validated definition to be projected.
    /// <para>
    /// The gate order is locked: existence, then cycle, then schema edge, then payload against config
    /// schema, then processor liveness, then the starting marker (refused while another start holds it),
    /// then running (live), then missing cache, then the cache upload; the start message is sent last. The snapshot is disposed by the <c>using</c>
    /// declaration on success and on any throw above it.
    /// </para>
    /// <para>
    /// <b>The starting marker.</b> Taken before the live check, so two starts of one workflow cannot
    /// interleave their uploads, and a start cannot slip in between another start's live read and its
    /// handler's live add. It has no owner, so a start refused because another holds it leaves it alone;
    /// any failure after this request took it, the live refusal included, releases it (the TTL covers a
    /// crash). A good start keeps it: the start message's handler releases it after the live add.
    /// </para>
    /// </summary>
    public async Task StartAsync(Guid workflowId, CancellationToken ct)
    {
        await ExistenceCheckAsync(workflowId, ct);

        // A workflow being deleted (or deleted) is never started (2026-10-10): started then, its id would be live with no
        // row left to stop it by.
        if (await _runGuard.IsDeletingAsync(workflowId, ct))
            throw OrchestrationValidationException.WorkflowDeleting(workflowId);

        // The loader takes a list; this path always supplies exactly one id.
        using var snapshot = await _loader.LoadL1Async(new[] { workflowId }, ct);

        // No entry step (2026-10-10): the design save stores a workflow in progress without one, but started it would be
        // scheduled and dispatch nothing.
        if (snapshot.Workflows.TryGetValue(workflowId, out var held) && (held.EntryStepIds is null || held.EntryStepIds.Count == 0))
        {
            var ex = OrchestrationValidationException.NoEntryStep(workflowId);
            ex.Data["workflowId"] = workflowId;
            throw ex;
        }

        // The gate order is locked: cycle, then schema edge, then payload against config schema.
        //
        // WHICH WORKFLOW WAS REFUSED IS TAGGED HERE, because the gates do not know. A gate sees a
        // snapshot and throws about the step, edge or assignment it found; nothing in the exception
        // says which start request that was. The refusal log is written by the problem-details
        // customizer, so without this a 422 reaches the log store with no WorkflowId at all -- and a
        // query filtered by workflow, which is the obvious query, returns NOTHING for a refused
        // start. Indistinguishable from a request that was never made.
        try
        {
            _cycleDetector.Validate(snapshot);
            _schemaEdgeValidator.Validate(snapshot);
            _payloadConfigSchemaValidator.Validate(snapshot);
        }
        catch (OrchestrationValidationException ex)
        {
            ex.Data["workflowId"] = workflowId;
            throw;
        }

        // A dead or stale processor throws OrchestrationValidationException (gate
        // "processorLiveness") and propagates past this catch to the 422 handler. Only a transport
        // fault is tagged here, so the 500 body reports a stable op name.
        try
        {
            await _processorLivenessValidator.ValidateAsync(snapshot, ct);
        }
        catch (RedisException ex)
        {
            ex.Data["redisOp"] = "ProcessorLiveness";
            throw;
        }
        catch (OrchestrationValidationException ex)
        {
            // The liveness gate refuses too, and it is outside the block above.
            ex.Data["workflowId"] = workflowId;
            throw;
        }

        // The marker FIRST, the live check after it. A good start keeps its marker until its handler has
        // added the workflow to live, so with the marker held here the live set is final: checked the other
        // way round, a start could read "not live", the other start's handler could then go live and
        // release, and this start would take the free marker and upload over a running workflow's caches.
        //
        // Refused WITHOUT releasing: the marker is the other start's, and it carries no owner token, so a
        // release here would free it while that start is still uploading.
        if (!await _runGuard.TryBeginStartAsync(workflowId, ct))
        {
            throw Tagged(OrchestrationValidationException.WorkflowRunningOnStart(workflowId, starting: true), workflowId);
        }

        try
        {
            // Running (2026-12-02): a change reaches a running workflow by Stop then Start, which is also what
            // keeps a failed upload from damaging the caches its running copy reads. Inside the release
            // scope: this request holds the marker now, so a refusal here frees it.
            if (await _runGuard.IsLiveAsync(workflowId, ct))
            {
                throw Tagged(OrchestrationValidationException.WorkflowRunningOnStart(workflowId, starting: false), workflowId);
            }

            List<CacheRefL1> versioned;
            try
            {
                _missingCacheValidator.Validate(snapshot, workflowId);
                versioned = await _cacheUploader.UploadAsync(workflowId, BoundCacheRefs(snapshot, workflowId), ct);
            }
            catch (OrchestrationValidationException ex)
            {
                ex.Data["workflowId"] = workflowId;
                throw;
            }
            catch (RedisException ex)
            {
                // Connection loss, a Redis timeout or a zero-root server fault: the outcome is unknown,
                // which is a 500 naming the operation, not a 422.
                ex.Data["redisOp"] = "CacheUpload";
                throw;
            }

            var definition = ToDefinition(snapshot, workflowId, versioned);

            // The broker is a hard dependency for this path: a send that fails means the projection will
            // never be applied, and the caller has to learn that now rather than be told the work was
            // accepted. The fault is tagged so the response body names a stable operation instead of
            // leaking a transport message that can carry host and credential detail.
            try
            {
                await _sender.SendAsync(
                    OrchestratorQueues.Control, MessageTypes.StartOrchestration, new StartOrchestration(definition), ct);
            }
            catch (Exception ex)
            {
                ex.Data["brokerOp"] = "SendStartOrchestration";
                throw;
            }
        }
        catch (Exception)
        {
            // Anything after the marker was taken, the caller's cancellation included, frees the workflow
            // for the next start.
            await ReleaseStartAsync(workflowId);
            throw;
        }

        _logger.LogInformation("accepted start for workflow {WorkflowId}", workflowId);
    }

    private static OrchestrationValidationException Tagged(OrchestrationValidationException ex, Guid workflowId)
    {
        ex.Data["workflowId"] = workflowId;
        return ex;
    }

    /// <summary>
    /// Releases the starting marker after a failed start, on <see cref="CancellationToken.None"/> so a
    /// cancelled request still releases it. A release that fails itself is logged and swallowed: the
    /// marker's TTL frees the workflow anyway, and the start's own failure is what the caller must see.
    /// </summary>
    private async Task ReleaseStartAsync(Guid workflowId)
    {
        try
        {
            await _runGuard.EndStartAsync(workflowId, CancellationToken.None);
        }
        catch (Exception ex)
        {
            _logger.LogWarning(ex, "could not release the starting marker of workflow {WorkflowId}; its TTL frees it", workflowId);
        }
    }

    /// <summary>
    /// Validates the requested workflow id and sends the removal.
    /// <para>
    /// There is deliberately no existence check. A stop is a statement about the projection, not about
    /// the workflow row, and the two can legitimately disagree — a workflow may be deleted while its
    /// projection is still stored, and refusing to clean that up would strand it permanently.
    /// </para>
    /// </summary>
    public async Task StopAsync(Guid workflowId, CancellationToken ct)
    {
        GuardNotEmpty(workflowId);

        try
        {
            await _sender.SendAsync(
                OrchestratorQueues.Control, MessageTypes.StopOrchestration, new StopOrchestration(workflowId), ct);
        }
        catch (Exception ex)
        {
            ex.Data["brokerOp"] = "SendStopOrchestration";
            throw;
        }

        _logger.LogInformation("accepted stop for workflow {WorkflowId}", workflowId);
    }

    /// <summary>
    /// Flattens the validated snapshot into the definition that travels on the wire.
    /// <para>
    /// Processors and schemas are left behind: they exist to feed the validators that have already
    /// run, and the projection never reads them. The assignment payload is resolved here, while both
    /// sides of that binding are in hand, so the consumer never has to know the junction exists.
    /// </para>
    /// <para>
    /// The cache refs are not built here: they are the uploaded ones, each carrying the row version the
    /// upload read (<see cref="StartCacheUploader"/>).
    /// </para>
    /// </summary>
    private static WorkflowL1 ToDefinition(WorkflowGraphSnapshot snapshot, Guid workflowId, IReadOnlyList<CacheRefL1> cacheRefs)
    {
        var workflow = snapshot.Workflows[workflowId];

        var steps = snapshot.Steps.Values.Select(step => new StepL1(
            StepId: step.Id,
            EntryCondition: (int)step.EntryCondition,
            ProcessorId: step.ProcessorId,
            // A step need not carry an assignment: a workflow may hold steps with no payload binding,
            // and an unbound step projects an empty payload rather than a null the reader must guard.
            Payload: snapshot.Assignments.Values
                .FirstOrDefault(a => a.StepId == step.Id)?.Payload ?? string.Empty,
            NextStepIds: step.NextStepIds ?? new List<Guid>())).ToList();

        // The workflow and each of its steps, each id once. Processors are absent on purpose: every
        // processor instance writes its own name key.
        var names = new Dictionary<Guid, string>();
        foreach (var w in snapshot.Workflows.Values)
        {
            names[w.Id] = EntityNames.Format(w.Name, w.Version, w.Id);
        }

        foreach (var s in snapshot.Steps.Values)
        {
            names[s.Id] = EntityNames.Format(s.Name, s.Version, s.Id);
        }

        return new WorkflowL1(
            WorkflowId: workflowId,
            EntryStepIds: workflow.EntryStepIds ?? new List<Guid>(),
            Steps: steps,
            Caches: [],
            Names: names,
            EntryCrons: workflow.EntryCrons,
            CacheRefs: [.. cacheRefs]);
    }

    /// <summary>
    /// The workflow's bound caches as refs — identity and root, no version yet — resolved while both
    /// sides of the junction are in hand, so the consumer never has to know the junction exists.
    /// <para>
    /// A cache id naming no loaded row is skipped rather than throwing: on the start path the
    /// <c>missingCache</c> gate has refused one already. Identity and root only: a cache's items can
    /// outgrow one broker message, so the upload reads the rows itself.
    /// </para>
    /// </summary>
    private static List<CacheRefL1> BoundCacheRefs(WorkflowGraphSnapshot snapshot, Guid workflowId)
        => (snapshot.Workflows[workflowId].CacheIds ?? new List<Guid>())
            .Where(snapshot.Caches.ContainsKey)
            .Select(id => new CacheRefL1(id, snapshot.Caches[id].Root))
            .ToList();

    /// <summary>
    /// Exposes <see cref="ToDefinition"/> to the test assembly, fed the unversioned refs the snapshot
    /// binds. The method is static and pure, and reaching it through a constructed service would mean
    /// supplying dependencies none of which it touches.
    /// </summary>
    internal static WorkflowL1 ToDefinitionForTests(WorkflowGraphSnapshot snapshot, Guid workflowId)
        => ToDefinition(snapshot, workflowId, BoundCacheRefs(snapshot, workflowId));

    /// <summary>
    /// Rejects an empty id, then verifies the workflow row exists. An empty id raises a validation
    /// exception, which becomes a 400; an unresolved id raises <see cref="NotFoundException"/>, which
    /// becomes a 404. Existence is a single row probe rather than a materialized entity.
    /// </summary>
    private async Task ExistenceCheckAsync(Guid workflowId, CancellationToken ct)
    {
        GuardNotEmpty(workflowId);

        var exists = await _db.Set<WorkflowEntity>()
            .AsNoTracking()
            .AnyAsync(w => w.Id == workflowId, ct);

        if (!exists)
        {
            throw new NotFoundException(nameof(WorkflowEntity), workflowId);
        }
    }

    /// <summary>
    /// The one input rule left now that the body carries a single id: it must not be
    /// <see cref="Guid.Empty"/>. It throws the same exception type the validation pipeline uses, so
    /// the 400 response shape is unchanged.
    /// </summary>
    private static void GuardNotEmpty(Guid workflowId)
    {
        if (workflowId == Guid.Empty)
        {
            throw new ValidationException(new[]
            {
                new ValidationFailure(nameof(workflowId), "WorkflowId must not be Guid.Empty."),
            });
        }
    }
}
