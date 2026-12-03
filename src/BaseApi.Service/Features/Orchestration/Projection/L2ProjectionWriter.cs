using System.Runtime.ExceptionServices;
using System.Text.Json;
using Messaging.Contracts;
using Messaging.Contracts.Projections;
using StackExchange.Redis;

namespace BaseApi.Service.Features.Orchestration.Projection;

/// <summary>
/// Writes one workflow into L2 and aligns every entity that participates in it with the database:
/// <c>skp:wf:{id}</c> (name, store, roots), its cache dictionaries, and each of its steps' names.
/// <para>
/// <b>Added and kept participants are overwritten; removed ones follow the database.</b> The previous
/// start's participants are read back from what it recorded (the <c>store</c>'s step ids, the
/// <c>roots</c> field and each root's key list) and compared with this start's:
/// </para>
/// <list type="bullet">
///   <item><description>cache roots no longer bound and cache items no longer held are deleted — those
///   keys belong to this workflow alone;</description></item>
///   <item><description>a step this workflow dropped loses its <c>skp:step:{id}</c> key only when its
///   database row is gone. Every reference to a step is <c>ON DELETE RESTRICT</c>, so a missing row means
///   no workflow references it any more; a dropped step that still exists may belong to another
///   workflow and keeps its key.</description></item>
/// </list>
/// <para>
/// Processors and schemas are not aligned here: each processor instance owns its own keys, and
/// schemas have none.
/// </para>
/// <para>
/// <b>Two halves, two callers.</b> <see cref="BeginCachesAsync"/>, <see cref="WriteCachePagedAsync"/> per
/// root and <see cref="FinishCachesAsync"/> write the caches (the <c>roots</c> field, each root's marker,
/// key set and entries) page by page, and are what the start's HTTP request calls, so it can verify the
/// upload before it sends the start message. <see cref="WriteDefinitionAsync"/> writes
/// the definition (the <c>store</c> field, the names, the removed steps' deletes) and never touches a
/// cache key; the start message's queue handler calls it. <see cref="WriteAsync"/> writes both halves
/// in one batch, for a start message sent before the split, which still carries its caches.
/// </para>
/// <para>
/// <b>One batch per call, and the delete goes first in it.</b> A batch is pipelined, not MULTI: a
/// connection that dies part-way through leaves a prefix of it applied. The leftovers are computed from
/// records the same batch overwrites — the cache leftovers from the <c>roots</c> field and each root's
/// key list, the removed steps from the <c>store</c> — so
/// were the delete queued last, a batch torn after the writes would leave the NEW records in place, the
/// rerun would find no leftovers, and a removed item would stay readable for good. Queued first, and
/// commands on one connection apply in order, any torn prefix either has not deleted yet or has deleted
/// with the old records still intact; the rerun reads the same previous state and computes the same
/// leftovers. The deletes and the writes are disjoint by construction, so putting the delete first
/// costs nothing. Neither half reads what the other writes, so the halves can run as separate batches.
/// A failure is retried by running the same call again.
/// </para>
/// </summary>
internal class L2ProjectionWriter
{
    private readonly IConnectionMultiplexer _multiplexer;
    private readonly IStepRowLookup _stepRows;

    public L2ProjectionWriter(IConnectionMultiplexer multiplexer, IStepRowLookup stepRows)
    {
        _multiplexer = multiplexer ?? throw new ArgumentNullException(nameof(multiplexer));
        _stepRows    = stepRows ?? throw new ArgumentNullException(nameof(stepRows));
    }

    /// <summary>
    /// Both halves — the caches and what <see cref="WriteDefinitionAsync"/> writes —
    /// in one batch: the path of a start message sent before the split, which still carries its caches.
    /// Both halves' leftovers go in one leading <c>DEL</c>, and the first fault of any command is thrown,
    /// so the requeued message runs the whole method again.
    /// </summary>
    public async Task WriteAsync(WorkflowL1 workflow, CancellationToken ct)
    {
        ArgumentNullException.ThrowIfNull(workflow);

        var db = _multiplexer.GetDatabase();
        var workflowId = workflow.WorkflowId;
        var workflowKey = L2ProjectionKeys.Workflow(workflowId);
        var steps = workflow.Steps ?? new List<StepL1>();
        var caches = UniqueCaches(workflow.Caches ?? []);

        var stale = await FindOwnLeftoversAsync(db, workflowId, workflowKey, caches).ConfigureAwait(false);
        stale.AddRange(await FindRemovedStepsAsync(db, workflowKey, steps, ct).ConfigureAwait(false));

        var batch = db.CreateBatch();
        var writes = new List<Task>();

        // FIRST, before anything that overwrites the records the leftovers were computed from — see the
        // class summary: a batch torn after this point still leaves the rerun the same previous state.
        if (stale.Count > 0)
        {
            writes.Add(batch.KeyDeleteAsync(stale.ToArray()));
        }

        writes.Add(batch.HashSetAsync(workflowKey, [StoreEntry(workflow, steps), RootsEntry(caches)]));

        foreach (var cache in caches)
        {
            writes.AddRange(QueueCache(batch, workflowId, cache));
        }

        writes.AddRange(QueueNames(batch, workflow, steps));

        batch.Execute();
        await Task.WhenAll(writes).ConfigureAwait(false);
    }

    /// <summary>
    /// The start's cache upload, step one of three (Begin → <see cref="WriteCachePagedAsync"/> per root →
    /// <see cref="FinishCachesAsync"/>): reads the previous start's <c>roots</c> and records
    /// <c>roots</c> = previous ∪ <paramref name="nextRoots"/> (blank and duplicate roots dropped, the next
    /// roots first), so every root about to be written is recorded before its first entry exists and a torn
    /// start leaves nothing a delete or the next start cannot find. Returns the dropped roots: previous minus
    /// next, for <see cref="FinishCachesAsync"/> to delete. A server reply error throws
    /// <see cref="RedisServerException"/>.
    /// </summary>
    public virtual async Task<IReadOnlyList<string>> BeginCachesAsync(
        Guid workflowId, IReadOnlyList<string> nextRoots, CancellationToken ct)
    {
        ArgumentNullException.ThrowIfNull(nextRoots);
        ct.ThrowIfCancellationRequested();

        var db = _multiplexer.GetDatabase();
        var workflowKey = L2ProjectionKeys.Workflow(workflowId);
        var next = UniqueRoots(nextRoots);
        var previous = UniqueRoots(ReadList(
            await db.HashGetAsync(workflowKey, L2ProjectionKeys.RootsField).ConfigureAwait(false)));

        var union = UniqueRoots(next.Concat(previous));
        await db.HashSetAsync(workflowKey, [RootsEntry(union)]).ConfigureAwait(false);

        var kept = next.ToHashSet(StringComparer.Ordinal);
        return previous.Where(r => !kept.Contains(r)).ToList();
    }

    /// <summary>
    /// The start's cache upload, last step: deletes each <paramref name="dropped"/> root in chunks
    /// (<see cref="L2CacheRoot.DeleteRootAsync"/>, legacy list names included), then records
    /// <c>roots</c> = <paramref name="nextRoots"/>. Runs even with no next roots, so a start that binds no
    /// cache still aligns away the previous start's. A server reply error throws
    /// <see cref="RedisServerException"/>; a rerun of the whole upload repairs it, since Begin still
    /// recorded every dropped root.
    /// </summary>
    public virtual async Task FinishCachesAsync(
        Guid workflowId, IReadOnlyList<string> nextRoots, IReadOnlyList<string> dropped, CancellationToken ct)
    {
        ArgumentNullException.ThrowIfNull(nextRoots);
        ArgumentNullException.ThrowIfNull(dropped);
        ct.ThrowIfCancellationRequested();

        var db = _multiplexer.GetDatabase();
        foreach (var root in UniqueRoots(dropped))
        {
            await L2CacheRoot.DeleteRootAsync(db, workflowId, root, ct).ConfigureAwait(false);
        }

        ct.ThrowIfCancellationRequested();
        await db.HashSetAsync(L2ProjectionKeys.Workflow(workflowId), [RootsEntry(UniqueRoots(nextRoots))])
            .ConfigureAwait(false);
    }

    /// <summary>
    /// The definition half, called by the start message's queue handler once the caches are in L2:
    /// the <c>store</c> field, the workflow's and its steps' names, and the deletes of the steps this
    /// workflow dropped whose rows are gone, in one batch with the delete first. Never touches the
    /// <c>roots</c> field or any cache key — those are the cache half's.
    /// </summary>
    public async Task WriteDefinitionAsync(WorkflowL1 workflow, CancellationToken ct)
    {
        ArgumentNullException.ThrowIfNull(workflow);

        var db = _multiplexer.GetDatabase();
        var workflowKey = L2ProjectionKeys.Workflow(workflow.WorkflowId);
        var steps = workflow.Steps ?? new List<StepL1>();

        var stale = (await FindRemovedStepsAsync(db, workflowKey, steps, ct).ConfigureAwait(false)).ToArray();

        var batch = db.CreateBatch();
        var writes = new List<Task>();

        // FIRST, before the store the removed steps were computed from is overwritten.
        if (stale.Length > 0)
        {
            writes.Add(batch.KeyDeleteAsync(stale));
        }

        writes.Add(batch.HashSetAsync(workflowKey, [StoreEntry(workflow, steps)]));
        writes.AddRange(QueueNames(batch, workflow, steps));

        batch.Execute();
        await Task.WhenAll(writes).ConfigureAwait(false);
    }

    /// <summary>
    /// What L2 holds for one cache root right now: whether the root marker exists (<c>EXISTS</c>) and
    /// how many key names its key set records (<c>SCARD</c>). The start's HTTP request reads it after
    /// <see cref="FinishCachesAsync"/> to verify the upload. Virtual so a test can stage a short read.
    /// </summary>
    public virtual async Task<(bool RootPresent, long Keys)> ReadCacheStateAsync(Guid workflowId, string root)
    {
        ArgumentException.ThrowIfNullOrWhiteSpace(root);

        var db = _multiplexer.GetDatabase();
        var exists = db.KeyExistsAsync(L2ProjectionKeys.Cache(workflowId, root));
        var keys = db.SetLengthAsync(L2ProjectionKeys.CacheKeySet(workflowId, root));

        return (await exists.ConfigureAwait(false), await keys.ConfigureAwait(false));
    }

    /// <summary>
    /// Deduplicated by root, blank roots dropped — unchanged from the previous writer, for the same
    /// reason: a root written twice or blank is a key set nothing would find again.
    /// </summary>
    private static List<CacheL1> UniqueCaches(IEnumerable<CacheL1> caches)
        => caches
            .Where(c => c is not null && !string.IsNullOrWhiteSpace(c.Root))
            .GroupBy(c => c.Root, StringComparer.Ordinal)
            .Select(g => g.First())
            .ToList();

    /// <summary>Distinct non-blank roots, first occurrence first.</summary>
    private static List<string> UniqueRoots(IEnumerable<string> roots)
        => roots.Where(r => !string.IsNullOrWhiteSpace(r)).Distinct(StringComparer.Ordinal).ToList();

    private static HashEntry RootsEntry(List<CacheL1> caches) => RootsEntry(caches.Select(c => c.Root).ToList());

    private static HashEntry RootsEntry(List<string> roots)
        => new(L2ProjectionKeys.RootsField, JsonSerializer.Serialize(roots, MessagingJson.Options));

    private static HashEntry StoreEntry(WorkflowL1 workflow, List<StepL1> steps)
        => new(L2ProjectionKeys.StoreField, JsonSerializer.Serialize(
            new WorkflowStoreProjection(workflow.EntryStepIds ?? new List<Guid>(), steps, workflow.EntryCrons),
            MessagingJson.Options));

    /// <summary>One root's marker, key set and entries, queued on <paramref name="batch"/>.</summary>
    private static List<Task> QueueCache(IBatch batch, Guid workflowId, CacheL1 cache)
    {
        var items = cache.Items ?? new Dictionary<string, string>();

        // The root is only the "was projected" marker (a processor tells an absent root from an
        // empty whitelist by it); the key names go in the set, so the next start, a delete and an
        // incremental apply can find them without parsing a list.
        var writes = new List<Task> { batch.StringSetAsync(L2ProjectionKeys.Cache(workflowId, cache.Root), EmptyMarker) };
        writes.AddRange(QueueKeySet(batch, L2ProjectionKeys.CacheKeySet(workflowId, cache.Root), items.Keys));

        foreach (var (key, value) in items)
        {
            writes.Add(batch.StringSetAsync(L2ProjectionKeys.CacheEntry(workflowId, cache.Root, key), value));
        }

        return writes;
    }

    /// <summary>
    /// THE NAMES, each on its own entity hash. Only the workflow and its own steps: an id that is
    /// neither has no key this start owns. A name key is deleted only by FindRemovedStepsAsync, for a
    /// dropped step whose row is gone -- never because another workflow or a stop stopped using it,
    /// since entities are shared and records keep arriving after a stop.
    /// </summary>
    private static List<Task> QueueNames(IBatch batch, WorkflowL1 workflow, List<StepL1> steps)
    {
        var writes = new List<Task>();

        // A null guard, not `?? new Dictionary<...>()`: that fallback inside a deconstructing foreach
        // crashes Roslyn's IDE0028 analyzer (AD0001), which fails the Release build under
        // EnforceCodeStyleInBuild + TreatWarningsAsErrors.
        if (workflow.Names is not null)
        {
            var stepIds = steps.Select(s => s.StepId).ToHashSet();
            foreach (var (id, name) in workflow.Names)
            {
                L2EntityKind? kind = id == workflow.WorkflowId ? L2EntityKind.Workflow
                    : stepIds.Contains(id) ? L2EntityKind.Step
                    : null;

                if (kind is { } k)
                {
                    writes.Add(batch.HashSetAsync(L2ProjectionKeys.Entity(k, id), L2ProjectionKeys.NameField, name));
                }
            }
        }

        return writes;
    }

    /// <summary>The server's reply error of a faulted task, or null (succeeded, or another failure).</summary>
    private static RedisServerException? ServerFault(Task task)
        => task.IsFaulted ? task.Exception!.InnerException as RedisServerException : null;

    /// <summary>
    /// Aligns one cache's dictionary of an already projected workflow with the row, and nothing else:
    /// the store, the roots field, the names and every other cache stay as the start wrote them.
    /// <para>
    /// <b>Only a root the workflow's last start recorded is written</b>, and false is returned otherwise.
    /// A cache bound after the start is a binding change, which waits for the next start like every
    /// other; writing it here would hand the running workflow a dictionary its start never had.
    /// </para>
    /// <para>
    /// <b>The same discipline as <see cref="WriteAsync"/>: one batch, the delete first.</b> The leftovers
    /// are computed from the root's key list, which this batch overwrites, so a batch torn after the
    /// delete leaves the rerun the same previous state.
    /// </para>
    /// </summary>
    public async Task<bool> WriteCacheAsync(Guid workflowId, CacheL1 cache, CancellationToken ct)
    {
        ArgumentNullException.ThrowIfNull(cache);
        ct.ThrowIfCancellationRequested();

        var db = _multiplexer.GetDatabase();

        var roots = ReadList(await db.HashGetAsync(L2ProjectionKeys.Workflow(workflowId), L2ProjectionKeys.RootsField)
            .ConfigureAwait(false));
        if (!roots.Contains(cache.Root, StringComparer.Ordinal))
        {
            return false;
        }

        var rootKey = L2ProjectionKeys.Cache(workflowId, cache.Root);
        var setKey = L2ProjectionKeys.CacheKeySet(workflowId, cache.Root);
        var items = cache.Items ?? new Dictionary<string, string>();

        var stale = (await ReadKeyNamesAsync(db, workflowId, cache.Root).ConfigureAwait(false))
            .Where(k => !string.IsNullOrEmpty(k) && !items.ContainsKey(k))
            .Distinct(StringComparer.Ordinal)
            .Select(k => (RedisKey)L2ProjectionKeys.CacheEntry(workflowId, cache.Root, k))
            .Append(setKey)
            .ToArray();

        var batch = db.CreateBatch();
        var writes = new List<Task>
        {
            // The stale entries and the old set go in one DEL, first; the set is rebuilt below.
            batch.KeyDeleteAsync(stale),
            batch.StringSetAsync(rootKey, EmptyMarker),
        };

        writes.AddRange(QueueKeySet(batch, setKey, items.Keys));

        foreach (var (key, value) in items)
        {
            writes.Add(batch.StringSetAsync(L2ProjectionKeys.CacheEntry(workflowId, cache.Root, key), value));
        }

        batch.Execute();
        await Task.WhenAll(writes).ConfigureAwait(false);
        return true;
    }

    /// <summary>
    /// Writes one cache root from a stream of batches, holding no more than one batch (and one
    /// <see cref="L2CacheRoot.Chunk"/> of stale names) at a time. Returns the distinct non-empty names written.
    /// <para>
    /// <b>The order is what makes a torn run safe to rerun</b> (spec §2): a legacy JSON list is copied into
    /// the key set; the <c>[]</c> marker is written; each batch's entries are SET and their names SADDed to
    /// both the live key set and this run's run set (TTL refreshed), and the batch is awaited before the next
    /// is read; only then are the names the key set holds but the run did not write (<c>SDIFFSTORE</c>)
    /// deleted, chunk by chunk, entry first and name second; last the run and stale sets go. Kept keys are
    /// overwritten in place and removed ones go only after every new one is in, so a running workflow never
    /// misses a key the cache still holds; every entry is in the key set from the moment it is written, so
    /// nothing a torn run leaves is unrecorded; its run and stale sets expire on their own.
    /// </para>
    /// <para>
    /// An entry with an empty key is written, as the old writer did, but recorded in neither set nor
    /// counted. A Redis server reply error (an OOM, say) throws <see cref="RedisServerException"/> once every
    /// command of its batch has settled; connection faults, timeouts and cancellation propagate.
    /// </para>
    /// </summary>
    public virtual async Task<long> WriteCachePagedAsync(Guid workflowId, string root,
        IAsyncEnumerable<IReadOnlyList<KeyValuePair<string, string>>> batches, CancellationToken ct)
    {
        ArgumentException.ThrowIfNullOrWhiteSpace(root);
        ArgumentNullException.ThrowIfNull(batches);
        ct.ThrowIfCancellationRequested();

        var db = _multiplexer.GetDatabase();
        var runId = Guid.NewGuid();
        var setKey = L2ProjectionKeys.CacheKeySet(workflowId, root);
        var runKey = L2CacheRoot.RunSet(workflowId, root, runId);
        var staleKey = L2CacheRoot.StaleSet(workflowId, root, runId);

        await L2CacheRoot.MigrateLegacyNamesAsync(db, workflowId, root).ConfigureAwait(false);
        await db.StringSetAsync(L2ProjectionKeys.Cache(workflowId, root), EmptyMarker).ConfigureAwait(false);

        long written = 0;
        await foreach (var page in batches.WithCancellation(ct).ConfigureAwait(false))
        {
            ct.ThrowIfCancellationRequested();
            if (page is null || page.Count == 0) continue;

            var batch = db.CreateBatch();
            var writes = new List<Task>();
            foreach (var (key, value) in page)
            {
                writes.Add(batch.StringSetAsync(L2ProjectionKeys.CacheEntry(workflowId, root, key), value));
            }

            var names = page.Select(p => p.Key).ToList();
            writes.AddRange(QueueKeySet(batch, setKey, names));

            // The run set is fresh per run, so the sum of its SADD replies is the distinct count across batches.
            var runAdds = QueueKeySet(batch, runKey, names).ToList();
            writes.AddRange(runAdds);
            if (runAdds.Count > 0)
            {
                writes.Add(batch.KeyExpireAsync(runKey, L2CacheRoot.RunSetTtl, ExpireWhen.Always, CommandFlags.None));
            }

            batch.Execute();
            await SettleAsync(writes, ct).ConfigureAwait(false);
            written += runAdds.Sum(t => t.Result);
        }

        await db.SetCombineAndStoreAsync(SetOperation.Difference, staleKey, setKey, runKey).ConfigureAwait(false);
        await db.KeyExpireAsync(staleKey, L2CacheRoot.RunSetTtl, ExpireWhen.Always, CommandFlags.None).ConfigureAwait(false);

        var chunk = new List<string>(L2CacheRoot.Chunk);
        await foreach (var member in db.SetScanAsync(staleKey, default, L2CacheRoot.Chunk, 0, 0, CommandFlags.None)
                           .ConfigureAwait(false))
        {
            chunk.Add(member.ToString());
            if (chunk.Count >= L2CacheRoot.Chunk)
            {
                await DropStaleAsync(db, workflowId, root, setKey, chunk, ct).ConfigureAwait(false);
                chunk.Clear();
            }
        }

        if (chunk.Count > 0)
        {
            await DropStaleAsync(db, workflowId, root, setKey, chunk, ct).ConfigureAwait(false);
        }

        await db.KeyDeleteAsync([runKey, staleKey]).ConfigureAwait(false);
        return written;
    }

    /// <summary>
    /// <see cref="WriteCachePagedAsync"/> for a root the workflow's last start recorded in its <c>roots</c>
    /// field; false, with nothing written, for any other (see <see cref="WriteCacheAsync"/> for why).
    /// </summary>
    public async Task<bool> RewriteRecordedCacheAsync(Guid workflowId, string root,
        IAsyncEnumerable<IReadOnlyList<KeyValuePair<string, string>>> batches, CancellationToken ct)
    {
        ArgumentException.ThrowIfNullOrWhiteSpace(root);
        ct.ThrowIfCancellationRequested();

        var db = _multiplexer.GetDatabase();
        var roots = ReadList(await db.HashGetAsync(L2ProjectionKeys.Workflow(workflowId), L2ProjectionKeys.RootsField)
            .ConfigureAwait(false));
        if (!roots.Contains(root, StringComparer.Ordinal))
        {
            return false;
        }

        await WriteCachePagedAsync(workflowId, root, batches, ct).ConfigureAwait(false);
        return true;
    }

    /// <summary>One chunk of stale names: the entries first, then their names, so no entry is left unrecorded.</summary>
    private static async Task DropStaleAsync(
        IDatabase db, Guid workflowId, string root, string setKey, List<string> names, CancellationToken ct)
    {
        ct.ThrowIfCancellationRequested();
        await db.KeyDeleteAsync(names.Select(n => (RedisKey)L2ProjectionKeys.CacheEntry(workflowId, root, n)).ToArray())
            .ConfigureAwait(false);
        await db.SetRemoveAsync(setKey, names.Select(n => (RedisValue)n).ToArray()).ConfigureAwait(false);
    }

    /// <summary>
    /// Awaits a batch's commands; every task settles before any is inspected, so a connection fault queued
    /// behind a server fault is not hidden by it. Non-server faults rethrow first, then the first server fault.
    /// </summary>
    private static async Task SettleAsync(List<Task> writes, CancellationToken ct)
    {
        await Task.WhenAll(writes).WaitAsync(ct).ConfigureAwait(ConfigureAwaitOptions.SuppressThrowing);
        ct.ThrowIfCancellationRequested();

        foreach (var task in writes.Where(t => t.IsCanceled || (t.IsFaulted && ServerFault(t) is null)))
        {
            await task.ConfigureAwait(false); // rethrows the connection fault, timeout or cancellation
        }

        if (writes.Select(ServerFault).FirstOrDefault(e => e is not null) is { } fault)
        {
            ExceptionDispatchInfo.Throw(fault);
        }
    }

    /// <summary>
    /// Applies a delta to one cache of an already projected workflow: each key with a value is written
    /// (<c>SET entry</c> + <c>SADD</c>), each key with a null value is dropped (<c>DEL entry</c> +
    /// <c>SREM</c>). Nothing else is read or written, so the cost follows the keys passed - except once
    /// per cache after the deploy that introduced the key set: a root still holding the old JSON list
    /// has no set, so the set is seeded from that list and the root rewritten to the <c>[]</c> marker.
    /// <para>
    /// False, with nothing written, when the root is not among the workflow's <c>roots</c> (never
    /// started, or bound after the start - see <see cref="WriteCacheAsync"/>).
    /// </para>
    /// <para>
    /// <b>One batch, deletes first, idempotent.</b> The seed's SADD precedes the root rewrite, so a torn
    /// batch leaves either the legacy root (the rerun seeds again) or both. Applying the same delta twice
    /// leaves the same L2, which is what a redelivered refresh needs.
    /// </para>
    /// </summary>
    public async Task<bool> ApplyCacheKeysAsync(
        Guid workflowId, string root, IReadOnlyDictionary<string, string?> current, CancellationToken ct)
    {
        ArgumentException.ThrowIfNullOrWhiteSpace(root);
        ArgumentNullException.ThrowIfNull(current);
        ct.ThrowIfCancellationRequested();

        var db = _multiplexer.GetDatabase();

        var roots = ReadList(await db.HashGetAsync(L2ProjectionKeys.Workflow(workflowId), L2ProjectionKeys.RootsField)
            .ConfigureAwait(false));
        if (!roots.Contains(root, StringComparer.Ordinal))
        {
            return false;
        }

        var rootKey = L2ProjectionKeys.Cache(workflowId, root);
        var setKey = L2ProjectionKeys.CacheKeySet(workflowId, root);

        // The legacy seed: no set yet, and a root that lists names. An empty or marker root seeds nothing.
        List<string> legacy = [];
        if (!await db.KeyExistsAsync(setKey).ConfigureAwait(false))
        {
            legacy = ReadList(await db.StringGetAsync(rootKey).ConfigureAwait(false))
                .Where(k => !string.IsNullOrEmpty(k))
                .Distinct(StringComparer.Ordinal)
                .ToList();
        }

        var dropped = current.Where(p => p.Value is null && !string.IsNullOrEmpty(p.Key)).Select(p => p.Key).ToList();
        var written = current.Where(p => p.Value is not null && !string.IsNullOrEmpty(p.Key)).ToList();

        var batch = db.CreateBatch();
        var writes = new List<Task>();

        if (dropped.Count > 0)
        {
            writes.Add(batch.KeyDeleteAsync(
                dropped.Select(k => (RedisKey)L2ProjectionKeys.CacheEntry(workflowId, root, k)).ToArray()));
        }

        if (legacy.Count > 0)
        {
            writes.AddRange(QueueKeySet(batch, setKey, legacy));
        }

        foreach (var (key, value) in written)
        {
            writes.Add(batch.StringSetAsync(L2ProjectionKeys.CacheEntry(workflowId, root, key), value!));
        }

        writes.AddRange(QueueKeySet(batch, setKey, written.Select(p => p.Key)));

        if (dropped.Count > 0)
        {
            writes.Add(batch.SetRemoveAsync(setKey, dropped.Select(k => (RedisValue)k).ToArray()));
        }

        if (legacy.Count > 0)
        {
            // Last: only once the names are in the set is the root reduced to the marker.
            writes.Add(batch.StringSetAsync(rootKey, EmptyMarker));
        }

        batch.Execute();
        await Task.WhenAll(writes).ConfigureAwait(false);
        return true;
    }

    /// <summary>The root's content now: the "was projected" marker, an empty JSON list.</summary>
    private const string EmptyMarker = "[]";

    /// <summary>SADD in chunks, so a large dictionary is not one oversized command.</summary>
    private static IEnumerable<Task<long>> QueueKeySet(IBatch batch, string setKey, IEnumerable<string> names)
    {
        foreach (var chunk in names.Where(k => !string.IsNullOrEmpty(k)).Distinct(StringComparer.Ordinal).Chunk(1000))
        {
            yield return batch.SetAddAsync(setKey, chunk.Select(k => (RedisValue)k).ToArray());
        }
    }

    /// <summary>
    /// The key names of one projected dictionary: the union of the set's members and the root's JSON list
    /// (how a start before the key set existed recorded them). Both are read, not "set, else list": during a
    /// rolling overlap an old pod can rewrite the root as a list while the set exists, and a name only in
    /// the list would otherwise leak its entry. A new root holds the <c>[]</c> marker, so the list adds
    /// nothing then. <c>WorkflowRunGuard</c> reads the same union.
    /// </summary>
    private static async Task<List<string>> ReadKeyNamesAsync(IDatabase db, Guid workflowId, string root)
    {
        var members = await db.SetMembersAsync(L2ProjectionKeys.CacheKeySet(workflowId, root)).ConfigureAwait(false);
        var legacy = ReadList(await db.StringGetAsync(L2ProjectionKeys.Cache(workflowId, root)).ConfigureAwait(false));
        return members.Select(m => m.ToString()).Concat(legacy).Distinct(StringComparer.Ordinal).ToList();
    }

    /// <summary>
    /// The step name keys of steps this workflow dropped since its previous start and the database no
    /// longer holds. Only the dropped steps are looked up — kept and added steps are participants, so
    /// they exist by definition — and a start that dropped nothing makes no database read. A previous
    /// store that is missing or unreadable contributes nothing: without it there is no record of what
    /// was dropped, and deleting on a guess is the one thing this must not do.
    /// </summary>
    private async Task<IEnumerable<RedisKey>> FindRemovedStepsAsync(
        IDatabase db, string workflowKey, List<StepL1> next, CancellationToken ct)
    {
        var previous = ReadStore(await db.HashGetAsync(workflowKey, L2ProjectionKeys.StoreField).ConfigureAwait(false));
        if (previous?.Steps is not { Count: > 0 } previousSteps)
        {
            return [];
        }

        var current = next.Select(s => s.StepId).ToHashSet();
        var dropped = previousSteps.Select(s => s.StepId).Where(id => !current.Contains(id)).Distinct().ToList();
        if (dropped.Count == 0)
        {
            return [];
        }

        var existing = await _stepRows.ExistingAsync(dropped, ct).ConfigureAwait(false);
        return dropped.Where(id => !existing.Contains(id)).Select(id => (RedisKey)L2ProjectionKeys.StepEntity(id));
    }

    private static WorkflowStoreProjection? ReadStore(RedisValue json)
    {
        if (json.IsNullOrEmpty)
        {
            return null;
        }

        try
        {
            return JsonSerializer.Deserialize<WorkflowStoreProjection>(json.ToString(), MessagingJson.Options);
        }
        catch (JsonException)
        {
            return null;
        }
    }

    /// <summary>
    /// The cache keys the previous start of this workflow wrote that this start does not: every key of
    /// a root no longer bound, and every item no longer in a root that still is. Read before anything is
    /// written, from what the previous start recorded (each root's key set, or the JSON list of a start
    /// before the set existed). A root or list that is missing or unreadable
    /// contributes nothing — its keys are already unreachable, and aborting would strand the rest.
    /// </summary>
    private static async Task<List<RedisKey>> FindOwnLeftoversAsync(
        IDatabase db, Guid workflowId, string workflowKey, List<CacheL1> next)
    {
        var stale = new List<RedisKey>();
        var nextByRoot = next.ToDictionary(c => c.Root, c => c.Items ?? new Dictionary<string, string>(), StringComparer.Ordinal);

        var previousRoots = ReadList(await db.HashGetAsync(workflowKey, L2ProjectionKeys.RootsField).ConfigureAwait(false));

        foreach (var root in previousRoots.Where(r => !string.IsNullOrWhiteSpace(r)).Distinct(StringComparer.Ordinal))
        {
            var rootKey = L2ProjectionKeys.Cache(workflowId, root);
            var previousKeys = (await ReadKeyNamesAsync(db, workflowId, root).ConfigureAwait(false))
                .Where(k => !string.IsNullOrEmpty(k))
                .Distinct(StringComparer.Ordinal);

            if (!nextByRoot.TryGetValue(root, out var items))
            {
                stale.Add(rootKey);
                stale.Add(L2ProjectionKeys.CacheKeySet(workflowId, root));
                stale.AddRange(previousKeys.Select(k => (RedisKey)L2ProjectionKeys.CacheEntry(workflowId, root, k)));
                continue;
            }

            stale.Add(L2ProjectionKeys.CacheKeySet(workflowId, root));
            stale.AddRange(previousKeys
                .Where(k => !items.ContainsKey(k))
                .Select(k => (RedisKey)L2ProjectionKeys.CacheEntry(workflowId, root, k)));
        }

        return stale;
    }

    private static List<string> ReadList(RedisValue json)
    {
        if (json.IsNullOrEmpty)
        {
            return new List<string>();
        }

        try
        {
            return JsonSerializer.Deserialize<List<string>>(json.ToString(), MessagingJson.Options) ?? new List<string>();
        }
        catch (JsonException)
        {
            return new List<string>();
        }
    }
}
