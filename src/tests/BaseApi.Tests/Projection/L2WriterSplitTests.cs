using System.Text.Json;
using BaseApi.Service.Features.Orchestration.Projection;
using BaseApi.Tests.Support;
using Messaging.Contracts;
using Messaging.Contracts.Projections;
using StackExchange.Redis;
using Xunit;

namespace BaseApi.Tests.Projection;

/// <summary>
/// The writer's two halves: the cache half the start's HTTP request runs
/// (<see cref="L2ProjectionWriter.BeginCachesAsync"/> → <see cref="L2ProjectionWriter.WriteCachePagedAsync"/>
/// per root → <see cref="L2ProjectionWriter.FinishCachesAsync"/>) and
/// <see cref="L2ProjectionWriter.WriteDefinitionAsync"/> (the queue handler writes only the definition). Each
/// must leave the other half's keys alone; a server fault on one root's write is thrown for that root only.
/// </summary>
public sealed class L2WriterSplitTests
{
    private static readonly Guid W = Guid.Parse("11111111-1111-1111-1111-111111111111");
    private static readonly Guid S = Guid.Parse("22222222-2222-2222-2222-222222222222");
    private static readonly Guid P = Guid.Parse("33333333-3333-3333-3333-333333333333");

    private static CancellationToken Ct => TestContext.Current.CancellationToken;

    private static WorkflowL1 Definition(params CacheL1[] caches) => new(
        WorkflowId: W,
        EntryStepIds: [S],
        Steps: [new StepL1(S, EntryCondition: 0, ProcessorId: P, Payload: "{}", NextStepIds: [])],
        Caches: caches.ToList(),
        Names: new() { [W] = "chain", [S] = "step-a" });

    private static L2ProjectionWriter Writer(InMemoryL2 l2) => new(l2.Multiplexer, FakeStepRows.Everything());

    private static List<string> Roots(InMemoryL2 l2)
        => JsonSerializer.Deserialize<List<string>>(
            l2.HashValue(L2ProjectionKeys.Workflow(W), L2ProjectionKeys.RootsField)!, MessagingJson.Options)!;

    /// <summary>A cache's items as one page.</summary>
    private static async IAsyncEnumerable<IReadOnlyList<KeyValuePair<string, string>>> Page(CacheL1 cache)
    {
        await Task.CompletedTask;
        yield return cache.Items.ToList();
    }

    /// <summary>The start's cache half: Begin, one paged write per cache, Finish. Returns each root's count.</summary>
    private static async Task<Dictionary<string, long>> UploadAsync(InMemoryL2 l2, params CacheL1[] caches)
    {
        var writer = Writer(l2);
        var roots = caches.Select(c => c.Root).ToList();
        var dropped = await writer.BeginCachesAsync(W, roots, Ct);
        var written = new Dictionary<string, long>(StringComparer.Ordinal);
        foreach (var cache in caches)
        {
            written[cache.Root] = await writer.WriteCachePagedAsync(W, cache.Root, Page(cache), Ct);
        }

        await writer.FinishCachesAsync(W, roots, dropped, Ct);
        return written;
    }

    [Fact]
    public async Task TheCacheHalfWritesOnlyCaches()
    {
        var l2 = new InMemoryL2();

        var written = await UploadAsync(l2, new CacheL1("a", new() { ["k1"] = "v1", ["k2"] = "v2" }));

        Assert.Null(l2.HashValue(L2ProjectionKeys.Workflow(W), L2ProjectionKeys.StoreField));
        Assert.Null(l2.HashValue(L2ProjectionKeys.Workflow(W), L2ProjectionKeys.NameField));
        Assert.False(l2.HasHash(L2ProjectionKeys.StepEntity(S)));

        Assert.Equal("[]", l2.Value(L2ProjectionKeys.Cache(W, "a")));
        Assert.Equal(new[] { "k1", "k2" }, l2.Members(L2ProjectionKeys.CacheKeySet(W, "a")));
        Assert.Equal("v1", l2.Value(L2ProjectionKeys.CacheEntry(W, "a", "k1")));
        Assert.Equal("v2", l2.Value(L2ProjectionKeys.CacheEntry(W, "a", "k2")));
        Assert.Equal(new[] { "a" }, Roots(l2));

        Assert.Equal(2, written["a"]);
    }

    [Fact]
    public async Task WriteDefinitionAsyncLeavesCachesAlone()
    {
        var l2 = new InMemoryL2();
        await UploadAsync(l2, new CacheL1("a", new() { ["k1"] = "v1" }));
        var rootsBefore = l2.HashValue(L2ProjectionKeys.Workflow(W), L2ProjectionKeys.RootsField);
        var cacheKeysBefore = string.Join("\n", l2.Snapshot().Split('\n').Where(l => l.Contains(":cache:", StringComparison.Ordinal)));

        // A definition naming a different cache must not touch the recorded ones: caches are the HTTP
        // request's half.
        await Writer(l2).WriteDefinitionAsync(Definition(new CacheL1("b", new() { ["x"] = "y" })), Ct);

        Assert.Equal(rootsBefore, l2.HashValue(L2ProjectionKeys.Workflow(W), L2ProjectionKeys.RootsField));
        Assert.Equal(cacheKeysBefore,
            string.Join("\n", l2.Snapshot().Split('\n').Where(l => l.Contains(":cache:", StringComparison.Ordinal))));
        Assert.NotNull(l2.HashValue(L2ProjectionKeys.Workflow(W), L2ProjectionKeys.StoreField));
        Assert.Equal("chain", l2.HashValue(L2ProjectionKeys.Workflow(W), L2ProjectionKeys.NameField));
        Assert.Equal("step-a", l2.HashValue(L2ProjectionKeys.StepEntity(S), L2ProjectionKeys.NameField));
        Assert.False(l2.Has(L2ProjectionKeys.Cache(W, "b")));
    }

    [Fact]
    public async Task NoCachesStillDeletesAnUnboundRoot()
    {
        var l2 = new InMemoryL2();
        await UploadAsync(l2, new CacheL1("old", new() { ["k1"] = "v1" }));
        Assert.True(l2.Has(L2ProjectionKeys.CacheEntry(W, "old", "k1")));

        var written = await UploadAsync(l2);

        Assert.Empty(written);
        Assert.Empty(Roots(l2));
        Assert.False(l2.Has(L2ProjectionKeys.Cache(W, "old")));
        Assert.False(l2.Has(L2ProjectionKeys.CacheEntry(W, "old", "k1")));
        Assert.Empty(l2.Members(L2ProjectionKeys.CacheKeySet(W, "old")));
    }

    [Fact]
    public async Task BeginRecordsTheUnionAndReturnsTheDroppedRoots()
    {
        var l2 = new InMemoryL2();
        await UploadAsync(l2, new CacheL1("old", new() { ["k1"] = "v1" }), new CacheL1("kept", new() { ["k2"] = "v2" }));

        var dropped = await Writer(l2).BeginCachesAsync(W, ["new", "kept", " ", "new"], Ct);

        Assert.Equal(new[] { "old" }, dropped);
        Assert.Equal(new[] { "new", "kept", "old" }, Roots(l2));
        Assert.True(l2.Has(L2ProjectionKeys.CacheEntry(W, "old", "k1"))); // Finish deletes it, not Begin
    }

    [Fact]
    public async Task AServerFaultIsThrownForItsRootOnly()
    {
        var l2 = new InMemoryL2();
        l2.FailWrites(k => k.Contains(":cache:b", StringComparison.Ordinal),
            new RedisServerException("OOM command not allowed"));
        var writer = Writer(l2);

        await writer.BeginCachesAsync(W, ["a", "b"], Ct);
        var a = await writer.WriteCachePagedAsync(W, "a", Page(new CacheL1("a", new() { ["k1"] = "v1" })), Ct);
        await Assert.ThrowsAsync<RedisServerException>(
            () => writer.WriteCachePagedAsync(W, "b", Page(new CacheL1("b", new() { ["k2"] = "v2" })), Ct));

        Assert.Equal(1, a);
        Assert.Equal("v1", l2.Value(L2ProjectionKeys.CacheEntry(W, "a", "k1")));
        Assert.False(l2.Has(L2ProjectionKeys.CacheEntry(W, "b", "k2")));
    }

    [Fact]
    public async Task ARefusedRootsRecordIsThrownByBegin()
    {
        var l2 = new InMemoryL2();
        var oom = new RedisServerException("OOM command not allowed");
        l2.FailWrites(k => k == L2ProjectionKeys.Workflow(W), oom);

        var thrown = await Assert.ThrowsAsync<RedisServerException>(() => Writer(l2).BeginCachesAsync(W, ["a"], Ct));

        Assert.Same(oom, thrown);
    }

    [Fact]
    public async Task ARefusedRootsRecordIsThrownByFinish()
    {
        var l2 = new InMemoryL2();
        var writer = Writer(l2);
        var dropped = await writer.BeginCachesAsync(W, [], Ct);
        var oom = new RedisServerException("OOM command not allowed");
        l2.FailWrites(k => k == L2ProjectionKeys.Workflow(W), oom);

        var thrown = await Assert.ThrowsAsync<RedisServerException>(() => writer.FinishCachesAsync(W, [], dropped, Ct));

        Assert.Same(oom, thrown);
    }

    [Fact]
    public async Task AConnectionFaultPropagates()
    {
        var l2 = new InMemoryL2();
        l2.FailWrites(_ => true, new RedisConnectionException(ConnectionFailureType.SocketFailure, "x"));

        await Assert.ThrowsAsync<RedisConnectionException>(
            () => UploadAsync(l2, new CacheL1("a", new() { ["k1"] = "v1" })));
    }

    [Fact]
    public async Task WriteAsyncStillWritesBoth()
    {
        var l2 = new InMemoryL2();

        await Writer(l2).WriteAsync(Definition(new CacheL1("a", new() { ["k1"] = "v1" })),
            TestContext.Current.CancellationToken);

        Assert.Equal("v1", l2.Value(L2ProjectionKeys.CacheEntry(W, "a", "k1")));
        Assert.NotNull(l2.HashValue(L2ProjectionKeys.Workflow(W), L2ProjectionKeys.StoreField));
    }
}
