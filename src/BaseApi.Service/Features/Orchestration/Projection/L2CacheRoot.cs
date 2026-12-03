using System.Text.Json;
using Messaging.Contracts.Projections;
using StackExchange.Redis;

namespace BaseApi.Service.Features.Orchestration.Projection;

/// <summary>
/// Redis-side helpers for one cache root: the chunked delete, the migration of a legacy key list into the key set,
/// and the names of the per-run sets. Nothing here holds more than <see cref="Chunk"/> key names at a time.
/// </summary>
internal static class L2CacheRoot
{
    /// <summary>Names per SADD / SSCAN / DEL round trip.</summary>
    public const int Chunk = 1000;

    /// <summary>How long a run or stale set lives if its run never cleans up.</summary>
    public static readonly TimeSpan RunSetTtl = TimeSpan.FromMinutes(15);

    /// <summary>The names a run has written so far (under the key set's name, so never an entry: entries have no "::").</summary>
    public static string RunSet(Guid workflowId, string root, Guid runId)
        => $"{L2ProjectionKeys.CacheKeySet(workflowId, root)}:run:{runId:D}";

    /// <summary>The names a run found stale (key set minus run set).</summary>
    public static string StaleSet(Guid workflowId, string root, Guid runId)
        => $"{L2ProjectionKeys.CacheKeySet(workflowId, root)}:stale:{runId:D}";

    /// <summary>Copies a root's legacy JSON name list into its key set; a no-op for a marker, an absent or an unreadable root.</summary>
    public static async Task MigrateLegacyNamesAsync(IDatabase db, Guid workflowId, string root)
    {
        var names = ReadList(await db.StringGetAsync(L2ProjectionKeys.Cache(workflowId, root)).ConfigureAwait(false));
        var setKey = L2ProjectionKeys.CacheKeySet(workflowId, root);
        foreach (var chunk in names.Where(n => !string.IsNullOrEmpty(n)).Distinct(StringComparer.Ordinal).Chunk(Chunk))
        {
            await db.SetAddAsync(setKey, chunk.Select(n => (RedisValue)n).ToArray()).ConfigureAwait(false);
        }
    }

    /// <summary>Deletes every entry of a root (set members and legacy list names), then its key set and its marker.</summary>
    public static async Task DeleteRootAsync(IDatabase db, Guid workflowId, string root, CancellationToken ct)
    {
        var rootKey = L2ProjectionKeys.Cache(workflowId, root);
        var setKey = L2ProjectionKeys.CacheKeySet(workflowId, root);

        var legacy = ReadList(await db.StringGetAsync(rootKey).ConfigureAwait(false));
        foreach (var chunk in legacy.Where(n => !string.IsNullOrEmpty(n)).Distinct(StringComparer.Ordinal).Chunk(Chunk))
        {
            ct.ThrowIfCancellationRequested();
            await db.KeyDeleteAsync(EntryKeys(workflowId, root, chunk)).ConfigureAwait(false);
        }

        var batch = new List<string>(Chunk);
        await foreach (var member in db.SetScanAsync(setKey, default, Chunk, 0, 0, CommandFlags.None).ConfigureAwait(false))
        {
            ct.ThrowIfCancellationRequested();
            var name = member.ToString();
            if (string.IsNullOrEmpty(name)) continue;
            batch.Add(name);
            if (batch.Count >= Chunk)
            {
                await db.KeyDeleteAsync(EntryKeys(workflowId, root, batch)).ConfigureAwait(false);
                batch.Clear();
            }
        }

        if (batch.Count > 0)
        {
            await db.KeyDeleteAsync(EntryKeys(workflowId, root, batch)).ConfigureAwait(false);
        }

        await db.KeyDeleteAsync([setKey, rootKey]).ConfigureAwait(false);
    }

    /// <summary>Parses a root's legacy JSON list of key names; empty for absent, a marker or unreadable text.</summary>
    internal static List<string> ReadList(RedisValue json)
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

    private static RedisKey[] EntryKeys(Guid workflowId, string root, IEnumerable<string> names)
        => names.Select(n => (RedisKey)L2ProjectionKeys.CacheEntry(workflowId, root, n)).ToArray();
}
