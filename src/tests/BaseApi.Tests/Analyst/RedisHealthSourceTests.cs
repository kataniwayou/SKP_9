using Messaging.Contracts;
using Messaging.Contracts.Projections;
using Microsoft.Extensions.Time.Testing;
using Processor.Analyst.Graph;
using Processor.Analyst.Health;
using Xunit;

namespace BaseApi.Tests.Analyst;

public sealed class RedisHealthSourceTests
{
    private static readonly Guid Workflow = Guid.NewGuid();
    private static readonly Guid Proc = Guid.NewGuid();
    private static readonly DateTimeOffset Now = new(2026, 11, 28, 19, 0, 0, TimeSpan.Zero);

    private sealed class FakeReads : IHealthReads
    {
        public Dictionary<(Guid, string), string?> Entries { get; } = [];

        public bool Fault { get; set; }

        public Task<string[]> Instances(Guid p)
        {
            if (Fault)
            {
                throw new InvalidOperationException("redis down");
            }

            return Task.FromResult(Entries.Keys.Where(k => k.Item1 == p).Select(k => k.Item2).ToArray());
        }

        public Task<string?> Entry(Guid p, string i) => Task.FromResult(Entries[(p, i)]);
    }

    private static string Entry(DateTimeOffset at, string status = "Healthy", string config = "SUCCESS")
        => $$$"""{"timestamp":"{{{at.UtcDateTime:O}}}","interval":10,"status":"{{{status}}}","summary":{"inputSchema":"SUCCESS","outputSchema":"SUCCESS","configSchema":"{{{config}}}"}}""";

    private static GraphBriefing Graph(bool live = true)
        => GraphBriefing.Of(new RunningGraph(
            Workflow, live, null, [],
            [new StepL1(Guid.NewGuid(), 0, Proc, "{}", [])],
            new Dictionary<Guid, string> { [Proc] = "normalizer" }));

    private static RedisHealthSource Source(FakeReads reads) => new(reads, new FakeTimeProvider(Now));

    [Fact]
    public async Task AHealthyReplicaMakesTheProcessorHealthy()
    {
        var reads = new FakeReads();
        reads.Entries[(Proc, "a")] = Entry(Now.AddSeconds(-3));

        var snap = await Source(reads).ReadAsync(Graph(), TestContext.Current.CancellationToken);

        var p = Assert.Single(snap.Processors);
        Assert.True(p.AnyHealthy);
        Assert.Equal("normalizer", p.Name);
        Assert.Equal(ReplicaLiveness.Healthy, Assert.Single(p.Replicas).Liveness);
        Assert.True(snap.WorkflowLive);
        Assert.True(snap.ProjectionPresent);
        Assert.Null(snap.Unavailable);
    }

    [Fact]
    public async Task AStaleEntryIsNotHealthy()
    {
        var reads = new FakeReads();
        reads.Entries[(Proc, "a")] = Entry(Now.AddSeconds(-25));

        var p = Assert.Single((await Source(reads).ReadAsync(Graph(), TestContext.Current.CancellationToken)).Processors);

        Assert.False(p.AnyHealthy);
        Assert.Equal(ReplicaLiveness.Stale, Assert.Single(p.Replicas).Liveness);
    }

    [Fact]
    public async Task AFailedSchemaCheckIsKeptInTheSummary()
    {
        var reads = new FakeReads();
        reads.Entries[(Proc, "a")] = Entry(Now, "Unhealthy", "FAILURE");

        var r = Assert.Single(Assert.Single((await Source(reads).ReadAsync(Graph(), TestContext.Current.CancellationToken)).Processors).Replicas);

        Assert.Equal(ReplicaLiveness.Unhealthy, r.Liveness);
        Assert.Equal("FAILURE", r.Summary["configSchema"]);
        Assert.Equal("SUCCESS", r.Summary["inputSchema"]);
    }

    [Fact]
    public async Task AMissingProjectionIsReportedNotThrown()
    {
        var snap = await Source(new FakeReads()).ReadAsync(GraphBriefing.Missing("no projection"), TestContext.Current.CancellationToken);

        Assert.False(snap.ProjectionPresent);
        Assert.Empty(snap.Processors);
        Assert.Null(snap.Unavailable);
    }

    [Fact]
    public async Task ARedisFaultSetsUnavailable()
    {
        var snap = await Source(new FakeReads { Fault = true }).ReadAsync(Graph(), TestContext.Current.CancellationToken);

        Assert.Equal("redis", snap.Unavailable);
        Assert.Empty(snap.Processors);
    }
}
