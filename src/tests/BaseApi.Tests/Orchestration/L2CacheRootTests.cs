using BaseApi.Service.Features.Orchestration.Projection;
using BaseApi.Tests.Support;
using Messaging.Contracts.Projections;
using StackExchange.Redis;
using Xunit;

namespace BaseApi.Tests.Orchestration;

/// <summary>The Redis-side helpers a cache root's copy and delete share: chunked delete, legacy migration, run/stale names.</summary>
public sealed class L2CacheRootTests
{
    private static readonly Guid W = Guid.Parse("11111111-1111-1111-1111-111111111111");

    [Fact]
    public async Task DeleteRootRemovesEveryEntryTheSetAndTheMarker()
    {
        var l2 = new InMemoryL2();
        var names = Enumerable.Range(0, 2500).Select(i => $"k{i}").ToArray();
        await l2.Db.StringSetAsync(L2ProjectionKeys.Cache(W, "artists"), "[]");
        await l2.Db.SetAddAsync(L2ProjectionKeys.CacheKeySet(W, "artists"), names.Select(n => (RedisValue)n).ToArray());
        foreach (var n in names)
        {
            await l2.Db.StringSetAsync(L2ProjectionKeys.CacheEntry(W, "artists", n), "v");
        }

        await L2CacheRoot.DeleteRootAsync(l2.Db, W, "artists", CancellationToken.None);

        Assert.DoesNotContain(l2.Keys(), k => k.StartsWith(L2ProjectionKeys.Cache(W, "artists"), StringComparison.Ordinal));
        Assert.Empty(l2.Members(L2ProjectionKeys.CacheKeySet(W, "artists")));
    }

    [Fact]
    public async Task DeleteRootAlsoRemovesLegacyListNames()
    {
        var l2 = new InMemoryL2();
        await l2.Db.StringSetAsync(L2ProjectionKeys.Cache(W, "artists"), "[\"old\"]");
        await l2.Db.StringSetAsync(L2ProjectionKeys.CacheEntry(W, "artists", "old"), "v");

        await L2CacheRoot.DeleteRootAsync(l2.Db, W, "artists", CancellationToken.None);

        Assert.False(l2.Has(L2ProjectionKeys.CacheEntry(W, "artists", "old")));
        Assert.False(l2.Has(L2ProjectionKeys.Cache(W, "artists")));
    }

    [Fact]
    public async Task MigrateCopiesLegacyNamesIntoTheSet()
    {
        var l2 = new InMemoryL2();
        await l2.Db.StringSetAsync(L2ProjectionKeys.Cache(W, "artists"), "[\"a\",\"b\"]");

        await L2CacheRoot.MigrateLegacyNamesAsync(l2.Db, W, "artists");

        Assert.Equal(["a", "b"], l2.Members(L2ProjectionKeys.CacheKeySet(W, "artists")));
    }

    [Fact]
    public async Task MigrateLeavesAMarkerRootAlone()
    {
        var l2 = new InMemoryL2();
        await l2.Db.StringSetAsync(L2ProjectionKeys.Cache(W, "artists"), "[]");

        await L2CacheRoot.MigrateLegacyNamesAsync(l2.Db, W, "artists");

        Assert.Empty(l2.Members(L2ProjectionKeys.CacheKeySet(W, "artists")));
    }

    [Fact]
    public void RunAndStaleSetsCannotBeEntries()
    {
        var id = Guid.NewGuid();
        Assert.StartsWith(L2ProjectionKeys.CacheKeySet(W, "r"), L2CacheRoot.RunSet(W, "r", id), StringComparison.Ordinal);
        Assert.StartsWith(L2ProjectionKeys.CacheKeySet(W, "r"), L2CacheRoot.StaleSet(W, "r", id), StringComparison.Ordinal);
        Assert.EndsWith($":run:{id}", L2CacheRoot.RunSet(W, "r", id), StringComparison.Ordinal);
        Assert.EndsWith($":stale:{id}", L2CacheRoot.StaleSet(W, "r", id), StringComparison.Ordinal);
        Assert.DoesNotContain("::", L2ProjectionKeys.CacheEntry(W, "r", "someKey"));
    }
}
