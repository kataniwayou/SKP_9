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
/// <c>roots</c> field and each root's key set) and compared with this start's:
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
/// upload before it sends the start message; the start handler's catch-up and the full refresh rewrite one
/// recorded root the same way (<see cref="RewriteRecordedCacheAsync"/>). <see cref="WriteDefinitionAsync"/> writes
/// the definition (the <c>store</c> field, the names, the removed steps' deletes) and never touches a
/// cache key; the start message's queue handler calls it. Neither half reads what the other writes.
/// </para>
/// <para>
/// <b>The cache half: the roots union first, every entry recorded in the key set when written.</b> Begin records
/// <c>roots</c> = previous ∪ next before any entry of a next root exists, and each page's entries are SADDed to
/// their root's key set in the same batch that SETs them, so a run torn at any point leaves nothing a delete or the
/// next start cannot find; removed names go only after every page is in, and a rerun repairs to the clean end state.
/// </para>
/// <para>
/// <b>The definition half: one batch, the delete first.</b> A batch is pipelined, not MULTI: a connection that
/// dies part-way through leaves a prefix of it applied. The removed steps are computed from the <c>store</c> the
/// same batch overwrites, so the delete is queued before it: a torn prefix either has not deleted yet or has
/// deleted with the old store intact, and the rerun computes the same removal. A failure is retried by running the
/// same call again.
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
        var previous = UniqueRoots(L2CacheRoot.ReadList(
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

    /// <summary>Distinct non-blank roots, first occurrence first.</summary>
    private static List<string> UniqueRoots(IEnumerable<string> roots)
        => roots.Where(r => !string.IsNullOrWhiteSpace(r)).Distinct(StringComparer.Ordinal).ToList();

    private static HashEntry RootsEntry(List<string> roots)
        => new(L2ProjectionKeys.RootsField, JsonSerializer.Serialize(roots, MessagingJson.Options));

    private static HashEntry StoreEntry(WorkflowL1 workflow, List<StepL1> steps)
        => new(L2ProjectionKeys.StoreField, JsonSerializer.Serialize(
            new WorkflowStoreProjection(workflow.EntryStepIds ?? new List<Guid>(), steps, workflow.EntryCrons),
            MessagingJson.Options));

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
    /// Writes one cache root from a stream of batches, holding no more than one batch (and one
    /// <see cref="L2CacheRoot.Chunk"/> of stale names) at a time. Returns the distinct non-empty names written.
    /// <para>
    /// <b>The order is what makes a torn run safe to rerun</b> (spec §2): a legacy JSON list is copied into
    /// the key set; the <c>[]</c> marker is written; each batch SADDs its names to both the live key set and
    /// this run's run set (TTL refreshed) in one awaited round trip, and only once every one of those
    /// succeeded SETs its entries in a second (a name without its entry is harmless, an entry without its
    /// name is never found again; one pipeline would not do, since a torn batch leaves a prefix applied and
    /// under <c>noeviction</c> a refused SADD can be followed by an accepted SET), and the page is settled
    /// before the next is read; the run set is checked to still hold every name the run wrote (else
    /// <see cref="InvalidOperationException"/> "run set expired", with nothing deleted);
    /// only then are the names the key set holds but the run did not write (<c>SDIFFSTORE</c>)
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

            var names = page.Select(p => p.Key).ToList();

            // Round trip 1, the names, settled before any entry is sent. Not one pipeline with the entries: a
            // torn batch leaves a prefix applied, and under noeviction Redis judges each command on its own, so a
            // refused SADD could be followed by an accepted SET, an entry no key set records. A refused name
            // throws here, before its page's entries exist.
            var nameBatch = db.CreateBatch();
            var nameWrites = new List<Task>(QueueKeySet(nameBatch, setKey, names));

            // The run set is fresh per run, so the sum of its SADD replies is the distinct count across batches.
            var runAdds = QueueKeySet(nameBatch, runKey, names).ToList();
            nameWrites.AddRange(runAdds);
            if (runAdds.Count > 0)
            {
                nameWrites.Add(nameBatch.KeyExpireAsync(runKey, L2CacheRoot.RunSetTtl, ExpireWhen.Always, CommandFlags.None));
            }

            nameBatch.Execute();
            await SettleAsync(nameWrites, ct).ConfigureAwait(false);
            written += runAdds.Sum(t => t.Result);

            // Round trip 2, the entries, every name of the page now recorded: one MSET for the page. Redis applies
            // or refuses an MSET whole (an OOM refuses all of it), so a page's entries are never half written, and
            // one command per page instead of one per entry is what keeps a 1M-row start fast (2026-12-07: 11.7 s
            // with one SET per entry). An empty key is written but recorded in neither set nor counted, as the old
            // writer did.
            var entries = new KeyValuePair<RedisKey, RedisValue>[page.Count];
            for (var i = 0; i < page.Count; i++)
            {
                entries[i] = new(L2ProjectionKeys.CacheEntry(workflowId, root, page[i].Key), page[i].Value);
            }

            // The three-argument overload (When.Always is MSET), named so it never binds to the Expiration one.
            await SettleAsync([db.StringSetAsync(entries, When.Always, CommandFlags.None)], ct).ConfigureAwait(false);
        }

        // The run set must still hold every name the run wrote. Had it expired mid-run (or been recreated by a
        // later page's SADD), the diff below would count the run's own live names as stale and delete them.
        if (written > 0 && await db.SetLengthAsync(runKey).ConfigureAwait(false) != written)
        {
            throw new InvalidOperationException("run set expired");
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
    /// field; false, with nothing written, for any other. The start handler's catch-up and the full refresh call it.
    /// <para>
    /// <b>Only a recorded root is written.</b> A cache bound after the start is a binding change, which waits for
    /// the next start like every other; writing it here would hand the running workflow a dictionary its start
    /// never had.
    /// </para>
    /// </summary>
    public async Task<bool> RewriteRecordedCacheAsync(Guid workflowId, string root,
        IAsyncEnumerable<IReadOnlyList<KeyValuePair<string, string>>> batches, CancellationToken ct)
    {
        ArgumentException.ThrowIfNullOrWhiteSpace(root);
        ct.ThrowIfCancellationRequested();

        var db = _multiplexer.GetDatabase();
        var roots = L2CacheRoot.ReadList(await db.HashGetAsync(L2ProjectionKeys.Workflow(workflowId), L2ProjectionKeys.RootsField)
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
    /// (<c>SADD</c> + <c>SET entry</c>), each key with a null value is dropped (<c>DEL entry</c> +
    /// <c>SREM</c>). Nothing else is read or written, so the cost follows the keys passed - except once
    /// per cache after the deploy that introduced the key set: a root still holding the old JSON list
    /// has no set, so the set is seeded from that list and the root rewritten to the <c>[]</c> marker.
    /// <para>
    /// False, with nothing written, when the root is not among the workflow's <c>roots</c> (never
    /// started, or bound after the start - see <see cref="RewriteRecordedCacheAsync"/>).
    /// </para>
    /// <para>
    /// <b>Two round trips, idempotent, never an unrecorded entry.</b> The first carries the entry deletes, the
    /// legacy seed's SADD, the written names' SADD and the dropped names' SREM, in that order; the second, sent only
    /// once every command of the first succeeded, the entry SETs and the root rewrite. So neither a torn batch nor a
    /// name Redis refused (an OOM under <c>noeviction</c> judges each command on its own) can leave an entry
    /// without its name; at worst a name without its entry, which is harmless. The seed's SADD precedes the root
    /// rewrite, so a torn run leaves either the legacy root (the rerun seeds again) or both. Applying the same delta
    /// twice leaves the same L2, which is what a redelivered refresh needs.
    /// </para>
    /// </summary>
    public async Task<bool> ApplyCacheKeysAsync(
        Guid workflowId, string root, IReadOnlyDictionary<string, string?> current, CancellationToken ct)
    {
        ArgumentException.ThrowIfNullOrWhiteSpace(root);
        ArgumentNullException.ThrowIfNull(current);
        ct.ThrowIfCancellationRequested();

        var db = _multiplexer.GetDatabase();

        var roots = L2CacheRoot.ReadList(await db.HashGetAsync(L2ProjectionKeys.Workflow(workflowId), L2ProjectionKeys.RootsField)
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
            legacy = L2CacheRoot.ReadList(await db.StringGetAsync(rootKey).ConfigureAwait(false))
                .Where(k => !string.IsNullOrEmpty(k))
                .Distinct(StringComparer.Ordinal)
                .ToList();
        }

        var dropped = current.Where(p => p.Value is null && !string.IsNullOrEmpty(p.Key)).Select(p => p.Key).ToList();
        var written = current.Where(p => p.Value is not null && !string.IsNullOrEmpty(p.Key)).ToList();

        // Round trip 1, the names: entries deleted before their names are removed, every written name recorded.
        var names = db.CreateBatch();
        var nameWrites = new List<Task>();

        if (dropped.Count > 0)
        {
            nameWrites.Add(names.KeyDeleteAsync(
                dropped.Select(k => (RedisKey)L2ProjectionKeys.CacheEntry(workflowId, root, k)).ToArray()));
        }

        if (legacy.Count > 0)
        {
            nameWrites.AddRange(QueueKeySet(names, setKey, legacy));
        }

        nameWrites.AddRange(QueueKeySet(names, setKey, written.Select(p => p.Key)));

        if (dropped.Count > 0)
        {
            nameWrites.Add(names.SetRemoveAsync(setKey, dropped.Select(k => (RedisValue)k).ToArray()));
        }

        names.Execute();
        await SettleAsync(nameWrites, ct).ConfigureAwait(false); // any fault here: no entry of this delta is written

        // Round trip 2, the entries, now that every one of their names is recorded.
        var entries = db.CreateBatch();
        var entryWrites = new List<Task>();

        foreach (var (key, value) in written)
        {
            entryWrites.Add(entries.StringSetAsync(L2ProjectionKeys.CacheEntry(workflowId, root, key), value!));
        }

        if (legacy.Count > 0)
        {
            // Last: only once the names are in the set is the root reduced to the marker.
            entryWrites.Add(entries.StringSetAsync(rootKey, EmptyMarker));
        }

        if (entryWrites.Count > 0)
        {
            entries.Execute();
            await SettleAsync(entryWrites, ct).ConfigureAwait(false);
        }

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
}
