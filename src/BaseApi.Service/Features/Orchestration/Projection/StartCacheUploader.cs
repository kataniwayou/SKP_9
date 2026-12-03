using System.Runtime.ExceptionServices;
using BaseApi.Core.Persistence;
using BaseApi.Service.Features.Cache;
using Messaging.Contracts;
using Microsoft.EntityFrameworkCore;
using Microsoft.Extensions.Logging;
using StackExchange.Redis;

namespace BaseApi.Service.Features.Orchestration.Projection;

/// <summary>
/// How long the start's cache upload (the page reads, the L2 writes and the read-back) may take, and how many
/// rows each page read takes at most.
/// </summary>
internal sealed record StartCacheUploadOptions(TimeSpan Timeout, int BatchRows = CacheItemsStore.SliceSize)
{
    public static StartCacheUploadOptions Default { get; } = new(TimeSpan.FromSeconds(30));
}

/// <summary>
/// The start's HTTP request, before it sends the start message: writes every bound cache into L2 page by
/// page and reads each one back, so a workflow never starts on a cache that did not arrive whole, and
/// BaseApi never holds more than one page of a cache.
/// <para>
/// <b>Order.</b> (1) One query reads the version (<c>xmin</c>) and the stored <c>item_count</c> of every
/// referenced cache row, BEFORE any item is read: an item edit after that bumps the row past the version
/// the start carries, so a later refresh is not mistaken for already applied. (2)
/// <see cref="L2ProjectionWriter.BeginCachesAsync"/> records <c>roots</c> = previous ∪ new, so every root
/// about to be written is recorded before its first entry exists. (3) Each bound root, in ref order, is
/// written from its pages (<see cref="CacheItemsStore.ReadBatchesAsync"/> →
/// <see cref="L2ProjectionWriter.WriteCachePagedAsync"/>). (4)
/// <see cref="L2ProjectionWriter.FinishCachesAsync"/> deletes the roots no longer bound and records
/// <c>roots</c> = new; it runs even with no refs. (5) Each cache is read back: the root marker must exist
/// and its key set must hold as many names as its run wrote (so an edit made mid-upload does not fail the
/// check; the start handler's version check catches it up).
/// </para>
/// <para>
/// <b>The timeout bounds steps 2 to 5</b>, the page reads included. When it fires, every cache not yet
/// verified fails <c>timed out</c> with nothing counted as written; its <c>expected</c> is the names its run
/// wrote when the run finished, otherwise the stored <c>item_count</c>. The caller's own cancellation is
/// not a timeout and propagates as <see cref="OperationCanceledException"/>.
/// </para>
/// <para>
/// <b>Failures.</b> A server reply error while writing a root fails that root only (<c>OOM…</c> is "out of
/// memory", any other "refused"), and the next root is still written. A server reply error in step 2 or 4
/// fails every cache with that reason, and is thrown when there is no cache to carry it. Such a failure's
/// <c>expected</c> is the names written when known, otherwise <c>item_count</c>; its <c>written</c> is read
/// back. A short read-back fails "count mismatch"; a ref whose row vanished after the <c>missingCache</c>
/// gate fails "count mismatch" with 0 expected. Every failed cache is listed in one
/// <see cref="OrchestrationValidationException.CacheUpload"/>. Anything that is not a server reply
/// (connection loss, a Redis timeout) propagates: the outcome is unknown, which is not a 422. The raw server
/// reply never reaches the 422; it is logged as a warning, once per failed root.
/// </para>
/// </summary>
internal sealed class StartCacheUploader(
    BaseDbContext db, CacheItemsStore items, L2ProjectionWriter writer, StartCacheUploadOptions options,
    ILogger<StartCacheUploader> logger)
{
    public async Task<List<CacheRefL1>> UploadAsync(Guid workflowId, IReadOnlyList<CacheRefL1> refs, CancellationToken ct)
    {
        ArgumentNullException.ThrowIfNull(refs);

        // (1) Versions and stored counts first, before any item is read.
        var ids = refs.Select(r => r.CacheId).Distinct().ToList();
        var rows = await db.Set<CacheEntity>().AsNoTracking()
            .Where(c => ids.Contains(c.Id))
            .Select(c => new { c.Id, Version = EF.Property<uint>(c, "xmin"), c.ItemCount })
            .ToDictionaryAsync(c => c.Id, ct)
            .ConfigureAwait(false);

        var failures = new Dictionary<Guid, CacheUploadFailure>();
        foreach (var r in refs.Where(r => !rows.ContainsKey(r.CacheId)))
        {
            failures[r.CacheId] = new CacheUploadFailure(r.CacheId, r.Root, 0, 0, CacheUploadReasons.CountMismatch);
        }

        var existing = refs.Where(r => rows.ContainsKey(r.CacheId)).ToList();
        var nextRoots = existing.Select(r => r.Root).ToList();

        // One run per root, from the first ref naming it.
        var toWrite = existing.GroupBy(r => r.Root, StringComparer.Ordinal).Select(g => g.First()).ToList();

        var written = new Dictionary<string, long>(StringComparer.Ordinal);
        var decided = new HashSet<Guid>();
        var logged = new HashSet<string>(StringComparer.Ordinal);

        long Expected(CacheRefL1 r) => written.TryGetValue(r.Root, out var n) ? n : rows[r.CacheId].ItemCount;

        // (2) to (5) under the timeout.
        using var timeout = new CancellationTokenSource(options.Timeout);
        using var linked = CancellationTokenSource.CreateLinkedTokenSource(ct, timeout.Token);
        try
        {
            RedisServerException? shared = null;
            var faults = new Dictionary<string, RedisServerException>(StringComparer.Ordinal);

            IReadOnlyList<string> dropped = [];
            try
            {
                dropped = await writer.BeginCachesAsync(workflowId, nextRoots, linked.Token)
                    .WaitAsync(linked.Token).ConfigureAwait(false);
            }
            catch (RedisServerException e)
            {
                shared = e;
            }

            // After a failed Begin nothing more is written: a root written now might not be recorded in roots.
            if (shared is null)
            {
                foreach (var r in toWrite)
                {
                    try
                    {
                        written[r.Root] = await writer.WriteCachePagedAsync(workflowId, r.Root,
                                items.ReadBatchesAsync(r.CacheId, linked.Token, options.BatchRows), linked.Token)
                            .WaitAsync(linked.Token).ConfigureAwait(false);
                    }
                    catch (RedisServerException e)
                    {
                        faults[r.Root] = e;
                    }
                }

                try
                {
                    await writer.FinishCachesAsync(workflowId, nextRoots, dropped, linked.Token)
                        .WaitAsync(linked.Token).ConfigureAwait(false);
                }
                catch (RedisServerException e)
                {
                    shared = e;
                }
            }

            if (shared is not null && existing.Count == 0)
            {
                ExceptionDispatchInfo.Throw(shared);
            }

            // (5) Read back.
            foreach (var r in existing)
            {
                var (rootPresent, keys) = await writer.ReadCacheStateAsync(workflowId, r.Root)
                    .WaitAsync(linked.Token).ConfigureAwait(false);
                var fault = shared ?? faults.GetValueOrDefault(r.Root);
                if (fault is not null && logged.Add(r.Root))
                {
                    logger.LogWarning(fault, "cache {CacheRoot} of workflow {WorkflowId} was not uploaded to L2: {Reason}",
                        r.Root, workflowId, fault.Message);
                }

                var reason = fault switch
                {
                    { } f when f.Message.StartsWith("OOM", StringComparison.Ordinal) => CacheUploadReasons.OutOfMemory,
                    { } => CacheUploadReasons.Refused,
                    null when !rootPresent || keys != written[r.Root] => CacheUploadReasons.CountMismatch,
                    null => null,
                };

                if (reason is not null)
                {
                    failures[r.CacheId] = new CacheUploadFailure(r.CacheId, r.Root, Expected(r), keys, reason);
                }

                decided.Add(r.CacheId);
            }
        }
        catch (OperationCanceledException) when (timeout.IsCancellationRequested && !ct.IsCancellationRequested)
        {
            foreach (var r in existing.Where(r => !decided.Contains(r.CacheId)))
            {
                failures[r.CacheId] = new CacheUploadFailure(r.CacheId, r.Root, Expected(r), 0, CacheUploadReasons.TimedOut);
            }
        }

        if (failures.Count > 0)
        {
            // In the refs' order, each cache once.
            var listed = refs.Select(r => r.CacheId).Distinct().Where(failures.ContainsKey).Select(id => failures[id]).ToList();
            throw OrchestrationValidationException.CacheUpload(workflowId, ids.Count, listed);
        }

        return refs.Select(r => r with { Version = rows[r.CacheId].Version }).ToList();
    }
}
