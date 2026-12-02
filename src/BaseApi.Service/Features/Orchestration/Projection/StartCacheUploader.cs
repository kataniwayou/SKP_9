using BaseApi.Core.Persistence;
using BaseApi.Service.Features.Cache;
using Messaging.Contracts;
using Microsoft.EntityFrameworkCore;
using Microsoft.Extensions.Logging;

namespace BaseApi.Service.Features.Orchestration.Projection;

/// <summary>How long the start's cache upload (the L2 write and its read-back) may take.</summary>
internal sealed record StartCacheUploadOptions(TimeSpan Timeout)
{
    public static StartCacheUploadOptions Default { get; } = new(TimeSpan.FromSeconds(30));
}

/// <summary>
/// The start's HTTP request, before it sends the start message: writes every bound cache into L2 and
/// reads each one back, so a workflow never starts on a cache that did not arrive whole.
/// <para>
/// <b>Order.</b> (1) One query reads the version (<c>xmin</c>) of every referenced cache row, BEFORE the
/// items are read: an item edit after that bumps the row past the version the start carries, so a later
/// refresh is not mistaken for already applied. (2) Each cache's items are read. (3) The caches are
/// written in one batch (<see cref="L2ProjectionWriter.WriteCachesAsync"/>), which also aligns away the
/// previous start's leftovers — so it runs even with no refs. (4) Each cache is read back: the root
/// marker must exist and its key set must hold as many names as the database has non-empty keys (an
/// empty key has an entry but no key-set member).
/// </para>
/// <para>
/// <b>The timeout bounds steps 3 and 4 only</b> — the database reads happen before it starts. When it
/// fires, every cache not yet verified fails <c>timed out</c> with nothing counted as written. The
/// caller's own cancellation is not a timeout and propagates as <see cref="OperationCanceledException"/>.
/// </para>
/// <para>
/// <b>Failures.</b> A server reply error on a cache's commands fails it (<c>OOM…</c> is "out of memory",
/// any other "refused"), with the written count read back; a short read-back fails it "count mismatch";
/// a ref whose row vanished after the <c>missingCache</c> gate fails "count mismatch" with 0 expected.
/// Every failed cache is listed in one <see cref="OrchestrationValidationException.CacheUpload"/>.
/// Anything that is not a server reply (connection loss, a Redis timeout, a zero-root shared fault)
/// propagates: the outcome is unknown, which is not a 422. The raw server reply never reaches the 422; it is
/// logged as a warning, once per failed root.
/// </para>
/// </summary>
internal sealed class StartCacheUploader(
    BaseDbContext db, CacheItemsStore items, L2ProjectionWriter writer, StartCacheUploadOptions options,
    ILogger<StartCacheUploader> logger)
{
    public async Task<List<CacheRefL1>> UploadAsync(Guid workflowId, IReadOnlyList<CacheRefL1> refs, CancellationToken ct)
    {
        ArgumentNullException.ThrowIfNull(refs);

        // (1) Versions first, before any item is read.
        var ids = refs.Select(r => r.CacheId).Distinct().ToList();
        var versions = await db.Set<CacheEntity>().AsNoTracking()
            .Where(c => ids.Contains(c.Id))
            .Select(c => new { c.Id, Version = EF.Property<uint>(c, "xmin") })
            .ToDictionaryAsync(c => c.Id, c => c.Version, ct)
            .ConfigureAwait(false);

        // (2) The items of every cache that still exists.
        var expected = new Dictionary<Guid, long>();
        var caches = new List<CacheL1>();
        foreach (var r in refs.Where(r => versions.ContainsKey(r.CacheId)))
        {
            var all = await items.ReadAllAsync(r.CacheId, ct).ConfigureAwait(false);
            expected[r.CacheId] = all.Keys.Count(k => k.Length > 0);
            caches.Add(new CacheL1(r.Root, all));
        }

        var failures = new Dictionary<Guid, CacheUploadFailure>();
        foreach (var r in refs.Where(r => !versions.ContainsKey(r.CacheId)))
        {
            failures[r.CacheId] = new CacheUploadFailure(r.CacheId, r.Root, 0, 0, CacheUploadReasons.CountMismatch);
        }

        // (3) + (4) under the timeout.
        var verified = new HashSet<Guid>();
        var logged = new HashSet<string>(StringComparer.Ordinal);
        using var timeout = new CancellationTokenSource(options.Timeout);
        using var linked = CancellationTokenSource.CreateLinkedTokenSource(ct, timeout.Token);
        try
        {
            var faults = await writer.WriteCachesAsync(workflowId, caches, linked.Token)
                .WaitAsync(linked.Token).ConfigureAwait(false);

            foreach (var r in refs.Where(r => versions.ContainsKey(r.CacheId)))
            {
                var (rootPresent, written) = await writer.ReadCacheStateAsync(workflowId, r.Root)
                    .WaitAsync(linked.Token).ConfigureAwait(false);
                var want = expected[r.CacheId];
                var fault = faults.GetValueOrDefault(r.Root);
                if (fault is not null && logged.Add(r.Root))
                {
                    logger.LogWarning(fault, "cache {CacheRoot} of workflow {WorkflowId} was not uploaded to L2: {Reason}",
                        r.Root, workflowId, fault.Message);
                }

                var reason = fault switch
                {
                    { } f when f.Message.StartsWith("OOM", StringComparison.Ordinal) => CacheUploadReasons.OutOfMemory,
                    { } => CacheUploadReasons.Refused,
                    null when !rootPresent || written != want => CacheUploadReasons.CountMismatch,
                    null => null,
                };

                if (reason is not null)
                {
                    failures[r.CacheId] = new CacheUploadFailure(r.CacheId, r.Root, want, written, reason);
                }

                verified.Add(r.CacheId);
            }
        }
        catch (OperationCanceledException) when (timeout.IsCancellationRequested && !ct.IsCancellationRequested)
        {
            foreach (var r in refs.Where(r => versions.ContainsKey(r.CacheId) && !verified.Contains(r.CacheId)))
            {
                failures[r.CacheId] = new CacheUploadFailure(r.CacheId, r.Root, expected[r.CacheId], 0, CacheUploadReasons.TimedOut);
            }
        }

        if (failures.Count > 0)
        {
            // In the refs' order, each cache once.
            var listed = refs.Select(r => r.CacheId).Distinct().Where(failures.ContainsKey).Select(id => failures[id]).ToList();
            throw OrchestrationValidationException.CacheUpload(workflowId, ids.Count, listed);
        }

        return refs.Select(r => r with { Version = versions[r.CacheId] }).ToList();
    }
}
