using System.Runtime.ExceptionServices;
using BaseApi.Core.Persistence;
using BaseApi.Service.Features.Cache;
using BaseApi.Service.Features.Workflow.Delete;
using Messaging.Contracts;
using Microsoft.EntityFrameworkCore;
using Microsoft.Extensions.Logging;
using StackExchange.Redis;

namespace BaseApi.Service.Features.Orchestration.Projection;

/// <summary>
/// The start's cache upload (the page reads, the L2 writes and the read-back) runs under ONE total ceiling,
/// sized by the pages it will write: <c>Base + pages × PerPage</c>, never above <c>Cap</c>. There is no
/// per-page limit: one slow page does not stop a start, only the whole upload running past its ceiling does.
/// <para>
/// <b>Pages</b> are counted per root as the larger of rows ÷ <c>BatchRows</c> and key + value characters ÷
/// <c>PageChars</c> (the two bounds <see cref="CacheItemsStore.ReadBatchesAsync"/> cuts a page by), summed over
/// the roots written. <b>Defaults</b> (2026-12-07): a page took 51 ms median, 76 ms at worst, on dev at 1.05M
/// rows, so 250 ms per page is about 5× the median; the 10 s base covers Begin, Finish, the stale diff and the
/// read-back; the cap stays a minute under the <c>skp:starting</c> marker's TTL
/// (<see cref="RedisWorkflowRunGuard.StartingTtl"/>), which is set once and never renewed, so a second start cannot
/// get in while this one is still uploading.
/// </para>
/// </summary>
internal sealed record StartCacheUploadOptions(
    TimeSpan Base, TimeSpan PerPage, TimeSpan Cap,
    int BatchRows = CacheItemsStore.SliceSize, long PageChars = CacheRules.PageCharBudget)
{
    public static StartCacheUploadOptions Default { get; } = new(
        TimeSpan.FromSeconds(10), TimeSpan.FromMilliseconds(250), RedisWorkflowRunGuard.StartingTtl - TimeSpan.FromMinutes(1));

    /// <summary>A ceiling that does not depend on the pages (tests).</summary>
    public static StartCacheUploadOptions Fixed(TimeSpan ceiling, int batchRows = CacheItemsStore.SliceSize)
        => new(ceiling, TimeSpan.Zero, ceiling, batchRows);

    /// <summary>The pages one root's run reads: the larger of its row and character bounds, at least one when it has items.</summary>
    public long PagesFor(long rows, long chars)
        => Math.Max(CeilDiv(rows, BatchRows), CeilDiv(chars, PageChars));

    /// <summary>The upload's ceiling for this many pages in total.</summary>
    public TimeSpan CeilingFor(long pages)
    {
        var sized = Base + TimeSpan.FromTicks(PerPage.Ticks * pages);
        return sized < Cap ? sized : Cap;
    }

    private static long CeilDiv(long n, long d) => n <= 0 || d <= 0 ? 0 : (n + d - 1) / d;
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
/// <b>The ceiling bounds steps 2 to 5</b>, the page reads included; it is sized by the pages the runs will
/// read (<see cref="StartCacheUploadOptions"/>), after one more read of each cache's character total. When it fires, every cache not yet
/// verified fails with nothing counted as written: with its server fault's reason when one is already known
/// (logged as below), otherwise <c>timed out</c>, and the 422's detail names the ceiling and the pages; its <c>expected</c> is the names its run wrote when the run
/// finished, otherwise the stored <c>item_count</c>. The write in flight is cancelled and awaited, never
/// abandoned, because its page reads run on the request's DbContext. The caller's own cancellation is not a
/// timeout and propagates as <see cref="OperationCanceledException"/>.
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
        RedisServerException? shared = null;
        var faults = new Dictionary<string, RedisServerException>(StringComparer.Ordinal);

        long Expected(CacheRefL1 r) => written.TryGetValue(r.Root, out var n) ? n : rows[r.CacheId].ItemCount;

        // The server fault known for a root, logged once per root with its raw reply.
        RedisServerException? KnownFault(CacheRefL1 r)
        {
            var fault = shared ?? faults.GetValueOrDefault(r.Root);
            if (fault is not null && logged.Add(r.Root))
            {
                logger.LogWarning(fault, "cache {CacheRoot} of workflow {WorkflowId} was not uploaded to L2: {Reason}",
                    r.Root, workflowId, fault.Message);
            }

            return fault;
        }

        // The ceiling, sized by the pages the runs will read (read after the versions, like every item read). Not
        // logged on success (the uploader is quiet then); a timed-out 422's detail names it and the pages.
        var chars = toWrite.Count == 0 ? []
            : await items.CharTotalsAsync(toWrite.Select(r => r.CacheId).Distinct().ToList(), ct).ConfigureAwait(false);
        var pages = toWrite.Sum(r => options.PagesFor(rows[r.CacheId].ItemCount, chars.GetValueOrDefault(r.CacheId)));
        var ceiling = options.CeilingFor(pages);

        // (2) to (5) under the ceiling.
        var timedOut = false;
        using var timeout = new CancellationTokenSource(ceiling);
        using var linked = CancellationTokenSource.CreateLinkedTokenSource(ct, timeout.Token);
        try
        {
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
                        // NOT .WaitAsync(linked.Token): the write is reading pages on the request's DbContext, and
                        // abandoning it at the timeout would leave a command in flight on a context the request
                        // goes on to dispose (Npgsql protocol errors, or a hang). The page reads and the batch
                        // waits honour the token, so the write itself stops promptly once the timeout fires.
                        written[r.Root] = await writer.WriteCachePagedAsync(workflowId, r.Root,
                                items.ReadBatchesAsync(r.CacheId, linked.Token, options.BatchRows), linked.Token)
                            .ConfigureAwait(false);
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
                var fault = KnownFault(r);
                var reason = fault is not null ? FaultReason(fault)
                    : !rootPresent || keys != written[r.Root] ? CacheUploadReasons.CountMismatch
                    : null;

                if (reason is not null)
                {
                    failures[r.CacheId] = new CacheUploadFailure(r.CacheId, r.Root, Expected(r), keys, reason);
                }

                decided.Add(r.CacheId);
            }
        }
        catch (OperationCanceledException) when (timeout.IsCancellationRequested && !ct.IsCancellationRequested)
        {
            // A root whose server fault is already known keeps that reason; the rest timed out. Nothing is read back.
            timedOut = true;
            foreach (var r in existing.Where(r => !decided.Contains(r.CacheId)))
            {
                var reason = KnownFault(r) is { } fault ? FaultReason(fault) : CacheUploadReasons.TimedOut;
                failures[r.CacheId] = new CacheUploadFailure(r.CacheId, r.Root, Expected(r), 0, reason);
            }
        }

        if (failures.Count > 0)
        {
            // In the refs' order, each cache once.
            var listed = refs.Select(r => r.CacheId).Distinct().Where(failures.ContainsKey).Select(id => failures[id]).ToList();
            var note = timedOut ? $"The upload's ceiling was {ceiling.TotalSeconds:0.#} s for {pages} pages." : null;
            throw OrchestrationValidationException.CacheUpload(workflowId, ids.Count, listed, note);
        }

        return refs.Select(r => r with { Version = rows[r.CacheId].Version }).ToList();
    }

    /// <summary><c>OOM…</c> is "out of memory"; any other server reply is "refused".</summary>
    private static string FaultReason(RedisServerException fault)
        => fault.Message.StartsWith("OOM", StringComparison.Ordinal)
            ? CacheUploadReasons.OutOfMemory
            : CacheUploadReasons.Refused;
}
