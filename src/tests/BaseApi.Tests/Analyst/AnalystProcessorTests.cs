using System.Text.Json;
using BaseApi.Tests.Support;
using BaseProcessor.Core.Processing;
using Messaging.Contracts;
using Messaging.Transport;
using Microsoft.Extensions.Logging.Abstractions;
using Microsoft.Extensions.Time.Testing;
using NSubstitute;
using Processor.Analyst;
using Processor.Analyst.Agent;
using Processor.Analyst.Graph;
using Processor.Analyst.Health;
using Processor.Analyst.Lineage;
using Processor.Analyst.Memory;
using Processor.Analyst.Model;
using Processor.Analyst.Panels;
using Xunit;

namespace BaseApi.Tests.Analyst;

/// <summary>
/// One dispatch end to end (spec §6, §8, §9): graph, health, memory, the 6 h seeding pass, the agent
/// loop, ageing and the report. Every source is a fake; the model is scripted.
/// </summary>
public sealed class AnalystProcessorTests
{
    internal static readonly DateTimeOffset Now = new(2026, 11, 28, 19, 0, 0, TimeSpan.Zero);
    internal static readonly Guid Target = Guid.Parse("11111111-1111-1111-1111-111111111111");
    private static readonly Guid Monitor = Guid.NewGuid();

    private static readonly RunIds Ids = new(Target, Monitor, Guid.NewGuid(), Guid.NewGuid());

    private const string Outcomes = """{"totalOutcomeRecords":12,"bucket":"1h","steps":[]}""";

    internal sealed class FakeHealth(HealthSnapshot? snapshot = null) : IHealthSource
    {
        public Task<HealthSnapshot> ReadAsync(GraphBriefing graph, CancellationToken ct)
            => Task.FromResult(snapshot ?? new HealthSnapshot(Now, true, true, [], null));
    }

    internal sealed class FakeLineage(bool down = false) : ILineageSource
    {
        public Task<LineageSummary> TraceAsync(LineageRequest r, CancellationToken ct)
            => down ? throw new PanelUnavailableException("lineage", "elasticsearch could not be reached")
                    : Task.FromResult(new LineageSummary(0, 0, 0, 0, [], []));

        public Task<int> UnfinishedAsync(Guid workflowId, TimeRange range, TimeSpan olderThan, CancellationToken ct)
            => down ? throw new PanelUnavailableException("lineage", "elasticsearch could not be reached") : Task.FromResult(0);

        public Task<IReadOnlyList<(string Reason, DateTimeOffset FirstSeen, int Count)>> ReasonsAsync(
            Guid workflowId, TimeRange range, CancellationToken ct)
            => down ? throw new PanelUnavailableException("lineage", "elasticsearch could not be reached")
                    : Task.FromResult<IReadOnlyList<(string, DateTimeOffset, int)>>([]);
    }

    internal sealed class FixedGraph(GraphBriefing briefing) : IWorkflowGraphSource
    {
        public Task<GraphBriefing> ReadAsync(Guid workflowId, CancellationToken ct) => Task.FromResult(briefing);
    }

    internal sealed class FakeMemory(IReadOnlyList<Recalled>? recalled) : IMemoryStore
    {
        internal List<(MemoryEntry Entry, Recalled? Previous, bool HasReapply)> Upserts { get; } = [];

        internal List<DateTimeOffset> Prunes { get; } = [];

        public Task<IReadOnlyList<Recalled>?> RecallAsync(Guid target, CancellationToken ct) => Task.FromResult(recalled);

        public Task<bool> UpsertAsync(MemoryEntry entry, Recalled? previous, Func<MemoryEntry, MemoryEntry>? reapply, CancellationToken ct)
        {
            Upserts.Add((entry, previous, reapply is not null));
            return Task.FromResult(recalled is not null);
        }

        public Task PruneAsync(DateTimeOffset olderThan, CancellationToken ct)
        {
            Prunes.Add(olderThan);
            return Task.CompletedTask;
        }
    }

    private sealed class ThrowingReads : IHealthReads
    {
        public Task<string[]> Instances(Guid processorId) => throw new InvalidOperationException("not reached");

        public Task<string?> Entry(Guid processorId, string instanceId) => throw new InvalidOperationException("not reached");
    }

    internal static FixturePanelReader Panels()
        => new FixturePanelReader()
            .Reading("step-outcomes-by-step", "business", Outcomes, 12)
            .Reading("queue-depth", "ops", """{"seriesCount":0,"series":[]}""", 0);

    internal static AnalystProcessor Processor(
        IAnalystModel model,
        IPanelReader? panels = null,
        IHealthSource? health = null,
        IMemoryStore? memory = null,
        GraphBriefing? graph = null,
        ILineageSource? lineage = null)
        => new(
            model,
            panels ?? Panels(),
            lineage ?? new FakeLineage(),
            health ?? new FakeHealth(),
            new FixedGraph(graph ?? GraphBriefing.Missing("no graph in this test")),
            memory ?? new FakeMemory([]),
            NullLogger<AnalystProcessor>.Instance,
            new FakeTimeProvider(Now));

    internal static ModelReply Finish(string narrative = "nothing is wrong with this workflow")
        => ModelReply.Of(ScriptedModel.Call(AgentTools.Finish, new { narrative }));

    private static Recalled Remembered(SuspicionState state, int runsOpen = 0)
        => new(new MemoryEntry(Guid.NewGuid(), MemoryKind.Suspicion, Target, Monitor, Guid.NewGuid(), Guid.NewGuid(),
            Now.AddHours(-20), Now.AddHours(-1), state, "expander failure bursts",
            "bursts of ~140 failures at the expander", "a burst traced to one cause", ["r3: elastic/step-outcomes-by-step"],
            runsOpen, null, null, null), SeqNo: 7, PrimaryTerm: 1);

    [Fact]
    public async Task AllSourcesDownFailsTheStep()
    {
        var model = new ScriptedModel();
        var panels = new FixturePanelReader()
            .Failing("step-outcomes-by-step", "elasticsearch could not be reached", layer: "business")
            .Failing("queue-depth", "prometheus could not be reached");
        var processor = Processor(model, panels,
            new FakeHealth(new HealthSnapshot(Now, false, true, [], "redis")),
            new FakeMemory(null),
            lineage: new FakeLineage(down: true));

        var ex = await Assert.ThrowsAsync<FailedException>(
            () => processor.AnalyseAsync(Ids, TestContext.Current.CancellationToken));

        Assert.Contains("no evidence source reachable", ex.Message, StringComparison.Ordinal);
        Assert.Empty(model.Received);
    }

    [Fact]
    public async Task MemoryDownStillSendsAReport()
    {
        var sender = Substitute.For<IQueueSender>();
        var sends = new List<ProcessedData>();
        await sender.SendAsync(Arg.Any<string>(), Arg.Any<string>(), Arg.Do<ProcessedData>(sends.Add),
                               Arg.Any<CancellationToken>(), Arg.Any<string?>());
        var processor = Processor(new ScriptedModel(Finish()), memory: new FakeMemory(null));
        processor.BeginDispatch(TestDispatch.State(sender, Guid.NewGuid(), Monitor, Guid.NewGuid(), Guid.NewGuid()));

        await processor.ExecuteAsync([], JsonSerializer.Serialize(new { targetWorkflowId = Target }), Guid.Empty,
            TestContext.Current.CancellationToken);

        var sent = Assert.Single(sends);
        using var report = JsonDocument.Parse(sent.Data);
        Assert.Equal("nothing is wrong with this workflow", report.RootElement.GetProperty("narrative").GetString());
        Assert.Contains("elastic", report.RootElement.GetProperty("unavailableSources").EnumerateArray().Select(e => e.GetString()));
        Assert.Equal(sent.ExecutionId, report.RootElement.GetProperty("executionId").GetGuid());
        Assert.Equal(Target, report.RootElement.GetProperty("target").GetProperty("workflowId").GetGuid());
    }

    [Fact]
    public async Task AStillProvenItemIsCarriedWhenNotReexamined()
    {
        var proven = Remembered(SuspicionState.Proven);
        var processor = Processor(new ScriptedModel(Finish()), memory: new FakeMemory([proven]));

        var report = await processor.AnalyseAsync(Ids, TestContext.Current.CancellationToken);

        var item = Assert.Single(report.StillProven);
        Assert.Equal(proven.Entry.Id, item.SuspicionId);
        Assert.False(item.ReexaminedThisRun);
        // Its evidence ids belong to an earlier run's ledger: never resolved against this one.
        Assert.Empty(item.Evidence);
        Assert.Empty(report.Proven);
    }

    [Fact]
    public async Task AReexaminedProvenItemCarriesThisRunsEvidence()
    {
        var proven = Remembered(SuspicionState.Proven);
        var model = new ScriptedModel(
            ModelReply.Of(ScriptedModel.Call(AgentTools.Conclude, new
            {
                suspicionId = proven.Entry.Id,
                subject = "expander failure bursts",
                verdict = "proven",
                reasoning = "the bursts continue",
                citedReadingIds = new[] { "r1" },
            })),
            Finish());
        var memory = new FakeMemory([proven]);

        var report = await Processor(model, memory: memory).AnalyseAsync(Ids, TestContext.Current.CancellationToken);

        var item = Assert.Single(report.StillProven);
        Assert.True(item.ReexaminedThisRun);
        Assert.Equal("r1", Assert.Single(item.Evidence).Id);
        var write = Assert.Single(memory.Upserts, u => u.Entry.Id == proven.Entry.Id);
        Assert.Same(proven, write.Previous);
        Assert.True(write.HasReapply);
    }

    [Fact]
    public async Task AnUnrunningWorkflowIsRuleBreak16()
    {
        var processor = Processor(new ScriptedModel(Finish()),
            health: new RedisHealthSource(new ThrowingReads(), new FakeTimeProvider(Now)),
            graph: GraphBriefing.Missing("the workflow has no projected graph and is not in the live set: it is not started"));

        var report = await processor.AnalyseAsync(Ids, TestContext.Current.CancellationToken);

        Assert.Contains(report.RuleBreaks, r => r.SpecItem == 16);
        Assert.DoesNotContain("redis", report.UnavailableSources);
    }

    [Fact]
    public async Task AnOpenSuspicionAtTwelveRunsExpiresAndIsWrittenBack()
    {
        var open = Remembered(SuspicionState.Open, runsOpen: 11);
        var memory = new FakeMemory([open]);

        var report = await Processor(new ScriptedModel(Finish()), memory: memory).AnalyseAsync(Ids, TestContext.Current.CancellationToken);

        Assert.Equal(open.Entry.Id, Assert.Single(report.Expired).SuspicionId);
        Assert.Empty(report.Open);
        var write = Assert.Single(memory.Upserts, u => u.Entry.Id == open.Entry.Id);
        Assert.Equal(SuspicionState.Expired, write.Entry.State);
        Assert.Same(open, write.Previous);
        Assert.Contains(memory.Upserts, u => u.Entry.Kind == MemoryKind.HealthSnapshot && u.Previous is null);
        Assert.Contains(memory.Upserts, u => u.Entry.Kind == MemoryKind.Report && u.Previous is null);
        Assert.Equal(Now - TimeSpan.FromDays(30), Assert.Single(memory.Prunes));
    }

    [Fact]
    public async Task TheSeedingPassReadsEveryPanelOverSixHoursIntoTheLedger()
    {
        var model = new ScriptedModel(Finish());
        var panels = Panels();

        await Processor(model, panels).AnalyseAsync(Ids, TestContext.Current.CancellationToken);

        Assert.Equal(2, panels.Requests.Count);
        Assert.All(panels.Requests, r => Assert.Equal(new TimeRange(Now.AddHours(-6), Now), r.Range));
        var first = model.Received[0].Transcript[0].Text!;
        Assert.Contains("[reading r", first, StringComparison.Ordinal);
    }
}
