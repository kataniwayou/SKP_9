using System.Text.Json;
using Messaging.Contracts.Projections;
using StackExchange.Redis;

namespace BaseApi.Service.Features.Workflow.Delete;

/// <summary>
/// What keeps a workflow's id from being orphaned (2026-10-10): a workflow is deleted only while it is not running,
/// and a start never races a deletion. The live set says whether it runs; a marker held while its deletion runs, and a
/// tombstone after, refuse a start and keep a start message queued earlier from projecting it.
/// </summary>
public interface IWorkflowRunGuard
{
    /// <summary>Whether the workflow is in the live set now.</summary>
    Task<bool> IsLiveAsync(Guid workflowId, CancellationToken ct);

    /// <summary>Whether its deletion is running, or it was deleted: a start of it must not happen.</summary>
    Task<bool> IsDeletingAsync(Guid workflowId, CancellationToken ct);

    /// <summary>Whether its deletion is running now (the marker only, not the tombstone of one that ended).</summary>
    Task<bool> IsDeletionRunningAsync(Guid workflowId, CancellationToken ct);

    /// <summary>Marks its deletion as running (before the deletion's own live check), with a TTL.</summary>
    Task BeginDeleteAsync(Guid workflowId, CancellationToken ct);

    /// <summary>
    /// Its deletion ended. Deleted: its tombstone is set and what it projected is removed (its hash, its cache
    /// dictionaries, its deleted steps' name keys). Either way the running marker goes.
    /// </summary>
    Task EndDeleteAsync(Guid workflowId, bool deleted, IReadOnlyCollection<Guid> deletedSteps, CancellationToken ct);

    /// <summary>Takes the starting marker (<c>SET NX EX</c>); false when another start of it holds it.</summary>
    Task<bool> TryBeginStartAsync(Guid workflowId, CancellationToken ct);

    /// <summary>Releases the starting marker.</summary>
    Task EndStartAsync(Guid workflowId, CancellationToken ct);

    /// <summary>Whether a start of it holds the starting marker now: a deletion of it must not happen.</summary>
    Task<bool> IsStartingAsync(Guid workflowId, CancellationToken ct);
}

/// <summary>The guard over Redis (<see cref="L2ProjectionKeys"/>).</summary>
internal sealed class RedisWorkflowRunGuard : IWorkflowRunGuard
{
    /// <summary>Long enough for any deletion; a crashed one frees the id again by itself.</summary>
    internal static readonly TimeSpan DeletingTtl = TimeSpan.FromMinutes(2);

    /// <summary>Long enough for a start's cache upload; a crashed start frees the id again by itself.</summary>
    internal static readonly TimeSpan StartingTtl = TimeSpan.FromMinutes(5);

    /// <summary>Longer than any start message can wait in the control queue.</summary>
    internal static readonly TimeSpan DeletedTtl = TimeSpan.FromDays(7);

    /// <summary>Set while a workflow's deletion runs, with a TTL (<c>skp:deleting:{id}</c>).</summary>
    internal static string Deleting(Guid workflowId) => $"{L2ProjectionKeys.Prefix}deleting:{workflowId:D}";

    /// <summary>Set while a workflow's start uploads its caches, with a TTL (<c>skp:starting:{id}</c>).</summary>
    internal static string Starting(Guid workflowId) => $"{L2ProjectionKeys.Prefix}starting:{workflowId:D}";

    /// <summary>A deleted workflow's tombstone, with a TTL (<c>skp:deleted:{id}</c>).</summary>
    internal static string Deleted(Guid workflowId) => $"{L2ProjectionKeys.Prefix}deleted:{workflowId:D}";

    private readonly IConnectionMultiplexer _multiplexer;

    public RedisWorkflowRunGuard(IConnectionMultiplexer multiplexer)
        => _multiplexer = multiplexer ?? throw new ArgumentNullException(nameof(multiplexer));

    public async Task<bool> IsLiveAsync(Guid workflowId, CancellationToken ct)
    {
        ct.ThrowIfCancellationRequested();
        return await _multiplexer.GetDatabase().SetContainsAsync(L2ProjectionKeys.Live(), workflowId.ToString("D"));
    }

    public async Task<bool> IsDeletingAsync(Guid workflowId, CancellationToken ct)
    {
        ct.ThrowIfCancellationRequested();
        var db = _multiplexer.GetDatabase();
        return await db.KeyExistsAsync(Deleting(workflowId))
               || await db.KeyExistsAsync(Deleted(workflowId));
    }

    public async Task<bool> IsDeletionRunningAsync(Guid workflowId, CancellationToken ct)
    {
        ct.ThrowIfCancellationRequested();
        return await _multiplexer.GetDatabase().KeyExistsAsync(Deleting(workflowId));
    }

    public Task BeginDeleteAsync(Guid workflowId, CancellationToken ct)
    {
        ct.ThrowIfCancellationRequested();
        return _multiplexer.GetDatabase().StringSetAsync(
            Deleting(workflowId), "1", DeletingTtl, When.Always, CommandFlags.None);
    }

    public async Task<bool> TryBeginStartAsync(Guid workflowId, CancellationToken ct)
    {
        ct.ThrowIfCancellationRequested();
        return await _multiplexer.GetDatabase().StringSetAsync(
            Starting(workflowId), "1", StartingTtl, When.NotExists, CommandFlags.None);
    }

    public async Task EndStartAsync(Guid workflowId, CancellationToken ct)
    {
        ct.ThrowIfCancellationRequested();
        await _multiplexer.GetDatabase().KeyDeleteAsync(Starting(workflowId));
    }

    public async Task<bool> IsStartingAsync(Guid workflowId, CancellationToken ct)
    {
        ct.ThrowIfCancellationRequested();
        return await _multiplexer.GetDatabase().KeyExistsAsync(Starting(workflowId));
    }

    public async Task EndDeleteAsync(Guid workflowId, bool deleted, IReadOnlyCollection<Guid> deletedSteps, CancellationToken ct)
    {
        var db = _multiplexer.GetDatabase();
        if (deleted)
        {
            await db.StringSetAsync(Deleted(workflowId), "1", DeletedTtl, When.Always, CommandFlags.None);
            var workflowKey = L2ProjectionKeys.Workflow(workflowId);
            var gone = new List<RedisKey> { workflowKey };
            // its cache dictionaries: the roots its last start recorded, each root's key list, each entry
            foreach (var root in ReadList(await db.HashGetAsync(workflowKey, L2ProjectionKeys.RootsField)).Where(r => !string.IsNullOrWhiteSpace(r)).Distinct(StringComparer.Ordinal))
            {
                var rootKey = L2ProjectionKeys.Cache(workflowId, root);
                var setKey = L2ProjectionKeys.CacheKeySet(workflowId, root);
                gone.Add(rootKey);
                gone.Add(setKey);
                // The key names are the set's members; a start before the set existed left them as the
                // root's JSON list, so that is read too (the root is only a marker now).
                var names = (await db.SetMembersAsync(setKey)).Select(m => m.ToString())
                    .Concat(ReadList(await db.StringGetAsync(rootKey)));
                gone.AddRange(names.Where(k => !string.IsNullOrEmpty(k)).Distinct(StringComparer.Ordinal)
                    .Select(k => (RedisKey)L2ProjectionKeys.CacheEntry(workflowId, root, k)));
            }
            // its steps' name keys: their rows are gone with it
            gone.AddRange(deletedSteps.Select(s => (RedisKey)L2ProjectionKeys.StepEntity(s)));
            await db.KeyDeleteAsync(gone.ToArray());
        }
        await db.KeyDeleteAsync(Deleting(workflowId));
    }

    private static List<string> ReadList(RedisValue json)
    {
        if (json.IsNullOrEmpty) return [];
        try
        {
            return JsonSerializer.Deserialize<List<string>>(json.ToString()) ?? [];
        }
        catch (JsonException)
        {
            return [];
        }
    }
}
