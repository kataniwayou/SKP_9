namespace BaseApi.Service.Features.Cache;

/// <summary>
/// The cache's item rows as the rest of the service sees them: read as pairs ordered by key, turned into
/// the dictionary the projection takes.
/// </summary>
internal static class CacheItems
{
    /// <summary>The rows as pairs, ordered by key (ordinal): the table has no order of its own.</summary>
    public static List<CacheItemDto> ToDtos(IEnumerable<CacheItem> rows) =>
        rows.OrderBy(r => r.Key, StringComparer.Ordinal).Select(r => new CacheItemDto(r.Key, r.Value)).ToList();

    /// <summary>The rows as the dictionary <c>CacheL1</c> carries.</summary>
    public static Dictionary<string, string> ToDictionary(IEnumerable<CacheItem> rows) =>
        rows.ToDictionary(r => r.Key, r => r.Value, StringComparer.Ordinal);

    /// <summary>The pairs as the dictionary <c>CacheL1</c> carries; the validator has refused a key twice.</summary>
    public static Dictionary<string, string> ToDictionary(IEnumerable<CacheItemDto> items) =>
        items.ToDictionary(i => i.Key, i => i.Value, StringComparer.Ordinal);
}
