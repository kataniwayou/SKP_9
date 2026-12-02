using System.Text.Json;
using BaseApi.Service.Features.Orchestration.Projection;
using BaseApi.Tests.Support;
using Messaging.Contracts;
using Messaging.Contracts.Projections;
using StackExchange.Redis;
using Xunit;

namespace BaseApi.Tests.Projection;

/// <summary>
/// The writer's two halves: <see cref="L2ProjectionWriter.WriteCachesAsync"/> (the start's HTTP request
/// uploads the caches) and <see cref="L2ProjectionWriter.WriteDefinitionAsync"/> (the queue handler
/// writes only the definition). Each must leave the other half's keys alone, and the cache half reports
/// a server fault per root rather than throwing it.
/// </summary>
public sealed class L2WriterSplitTests
{
    private static readonly Guid W = Guid.Parse("11111111-1111-1111-1111-111111111111");
    private static readonly Guid S = Guid.Parse("22222222-2222-2222-2222-222222222222");
    private static readonly Guid P = Guid.Parse("33333333-3333-3333-3333-333333333333");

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

    [Fact]
    public async Task WriteCachesAsyncWritesOnlyCaches()
    {
        var l2 = new InMemoryL2();

        var result = await Writer(l2).WriteCachesAsync(W,
            [new CacheL1("a", new() { ["k1"] = "v1", ["k2"] = "v2" })], TestContext.Current.CancellationToken);

        Assert.Null(l2.HashValue(L2ProjectionKeys.Workflow(W), L2ProjectionKeys.StoreField));
        Assert.Null(l2.HashValue(L2ProjectionKeys.Workflow(W), L2ProjectionKeys.NameField));
        Assert.False(l2.HasHash(L2ProjectionKeys.StepEntity(S)));

        Assert.Equal("[]", l2.Value(L2ProjectionKeys.Cache(W, "a")));
        Assert.Equal(new[] { "k1", "k2" }, l2.Members(L2ProjectionKeys.CacheKeySet(W, "a")));
        Assert.Equal("v1", l2.Value(L2ProjectionKeys.CacheEntry(W, "a", "k1")));
        Assert.Equal("v2", l2.Value(L2ProjectionKeys.CacheEntry(W, "a", "k2")));
        Assert.Equal(new[] { "a" }, Roots(l2));

        Assert.Equal(new[] { "a" }, result.Keys);
        Assert.All(result.Values, Assert.Null);
    }

    [Fact]
    public async Task WriteDefinitionAsyncLeavesCachesAlone()
    {
        var l2 = new InMemoryL2();
        var ct = TestContext.Current.CancellationToken;
        await Writer(l2).WriteCachesAsync(W, [new CacheL1("a", new() { ["k1"] = "v1" })], ct);
        var rootsBefore = l2.HashValue(L2ProjectionKeys.Workflow(W), L2ProjectionKeys.RootsField);
        var cacheKeysBefore = string.Join("\n", l2.Snapshot().Split('\n').Where(l => l.Contains(":cache:", StringComparison.Ordinal)));

        // A definition naming a different cache must not touch the recorded ones: caches are the HTTP
        // request's half.
        await Writer(l2).WriteDefinitionAsync(Definition(new CacheL1("b", new() { ["x"] = "y" })), ct);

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
        var ct = TestContext.Current.CancellationToken;
        await Writer(l2).WriteCachesAsync(W, [new CacheL1("old", new() { ["k1"] = "v1" })], ct);
        Assert.True(l2.Has(L2ProjectionKeys.CacheEntry(W, "old", "k1")));

        var result = await Writer(l2).WriteCachesAsync(W, [], ct);

        Assert.Empty(result);
        Assert.Empty(Roots(l2));
        Assert.False(l2.Has(L2ProjectionKeys.Cache(W, "old")));
        Assert.False(l2.Has(L2ProjectionKeys.CacheEntry(W, "old", "k1")));
        Assert.Empty(l2.Members(L2ProjectionKeys.CacheKeySet(W, "old")));
    }

    [Fact]
    public async Task AServerFaultIsReportedForItsRootOnly()
    {
        var l2 = new InMemoryL2();
        l2.FailWrites(k => k.Contains(":cache:b", StringComparison.Ordinal),
            new RedisServerException("OOM command not allowed"));

        var result = await Writer(l2).WriteCachesAsync(W,
        [
            new CacheL1("a", new() { ["k1"] = "v1" }),
            new CacheL1("b", new() { ["k2"] = "v2" }),
        ], TestContext.Current.CancellationToken);

        Assert.Null(result["a"]);
        Assert.IsType<RedisServerException>(result["b"]);
        Assert.Equal("v1", l2.Value(L2ProjectionKeys.CacheEntry(W, "a", "k1")));
        Assert.False(l2.Has(L2ProjectionKeys.CacheEntry(W, "b", "k2")));
    }

    [Fact]
    public async Task ARefusedSharedCommandIsReportedForEveryRoot()
    {
        var l2 = new InMemoryL2();
        var oom = new RedisServerException("OOM command not allowed");
        l2.FailWrites(k => k == L2ProjectionKeys.Workflow(W), oom);

        var result = await Writer(l2).WriteCachesAsync(W,
        [
            new CacheL1("a", new() { ["k1"] = "v1" }),
            new CacheL1("b", new() { ["k2"] = "v2" }),
        ], TestContext.Current.CancellationToken);

        Assert.Equal(new[] { "a", "b" }, result.Keys.Order(StringComparer.Ordinal));
        Assert.Same(oom, result["a"]);
        Assert.Same(oom, result["b"]);
    }

    [Fact]
    public async Task ARefusedSharedCommandWithNoRootsIsThrown()
    {
        var l2 = new InMemoryL2();
        var oom = new RedisServerException("OOM command not allowed");
        l2.FailWrites(k => k == L2ProjectionKeys.Workflow(W), oom);

        var thrown = await Assert.ThrowsAsync<RedisServerException>(
            () => Writer(l2).WriteCachesAsync(W, [], TestContext.Current.CancellationToken));

        Assert.Same(oom, thrown);
    }

    [Fact]
    public async Task AConnectionFaultPropagates()
    {
        var l2 = new InMemoryL2();
        l2.FailWrites(_ => true, new RedisConnectionException(ConnectionFailureType.SocketFailure, "x"));

        await Assert.ThrowsAsync<RedisConnectionException>(() => Writer(l2).WriteCachesAsync(W,
            [new CacheL1("a", new() { ["k1"] = "v1" })], TestContext.Current.CancellationToken));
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
