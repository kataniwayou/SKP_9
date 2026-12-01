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

        public Task<int> UnfinishedAsync(Guid workflowId, TimeRange range, TimeSpan olderThan, CancellationToken ct, IReadOnlyList<Guid>? excludedSteps = null)
            => down ? throw new PanelUnavailableException("lineage", "elasticsearch could not be reached") : Task.FromResult(0);

        public Task<LineageReasons> ReasonsAsync(Guid workflowId, TimeRange range, CancellationToken ct, IReadOnlyList<Guid>? excludedSteps = null)
            => down ? throw new PanelUnavailableException("lineage", "elasticsearch could not be reached")
                    : Task.FromResult(new LineageReasons([], false));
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

        Assert.StartsWith(AnalystProcessor.SourceDown, ex.Message, StringComparison.Ordinal);
        Assert.Empty(model.Received);
    }

    [Fact]
    public async Task OneSourceDownFailsTheStepBeforeTheModelIsAsked()
    {
        var model = new ScriptedModel(Finish());
        var panels = Panels().Failing("step-outcomes-by-step", "elasticsearch could not be reached", layer: "business");
        var processor = Processor(model, panels, lineage: new FakeLineage(down: true));

        var ex = await Assert.ThrowsAsync<FailedException>(
            () => processor.AnalyseAsync(Ids, TestContext.Current.CancellationToken));

        Assert.Equal($"{AnalystProcessor.SourceDown}: elastic", ex.Message);
        Assert.Empty(model.Received);
    }

    [Fact]
    public async Task AnUnreachableModelFailsTheStepAndWritesNoMemory()
    {
        var memory = new FakeMemory([]);
        var processor = Processor(new ThrowingModel(), memory: memory);

        await Assert.ThrowsAsync<FailedException>(
            () => processor.AnalyseAsync(Ids, TestContext.Current.CancellationToken));

        Assert.Empty(memory.Upserts);
    }

    private sealed class ThrowingModel : IAnalystModel
    {
        public Task<ModelReply> SendAsync(string system, IReadOnlyList<ModelTurn> transcript, IReadOnlyList<ToolSpec> tools, CancellationToken ct)
            => throw new HttpRequestException("kimi could not be reached");
    }

    private static async Task<List<ProcessedData>> DispatchAsync(AnalystProcessor processor)
    {
        var sender = Substitute.For<IQueueSender>();
        var sends = new List<ProcessedData>();
        await sender.SendAsync(Arg.Any<string>(), Arg.Any<string>(), Arg.Do<ProcessedData>(sends.Add),
                               Arg.Any<CancellationToken>(), Arg.Any<string?>());
        processor.BeginDispatch(TestDispatch.State(sender, Guid.NewGuid(), Monitor, Guid.NewGuid(), Guid.NewGuid()));
        await processor.ExecuteAsync([], "", Guid.Empty, TestContext.Current.CancellationToken);
        return sends;
    }

    [Fact]
    public async Task NothingToReportCancelsTheStepSendsNothingAndStillWritesMemory()
    {
        var memory = new FakeMemory([]);
        var processor = Processor(new ScriptedModel(Finish()), memory: memory);

        var ex = await Assert.ThrowsAsync<CancelledException>(() => DispatchAsync(processor));

        Assert.Equal(AnalystProcessor.NothingToReport, ex.Message);
        Assert.Contains(memory.Upserts, u => u.Entry.Kind == MemoryKind.Report);
    }

    [Fact]
    public async Task AnOpenSuspicionIsSomethingToReportAndCompletesTheStep()
    {
        var processor = Processor(new ScriptedModel(Finish(), Finish()), memory: new FakeMemory([Remembered(SuspicionState.Open)]));

        var sends = await DispatchAsync(processor);

        Assert.Single(sends);
    }

    [Fact]
    public async Task OnlyDisprovedOrExpiredIsNothingToReport()
    {
        var processor = Processor(new ScriptedModel(Finish(), Finish()), memory: new FakeMemory([Remembered(SuspicionState.Open, runsOpen: 11)]));

        var report = await processor.AnalyseAsync(Ids, TestContext.Current.CancellationToken);

        Assert.Single(report.Expired);
        Assert.False(report.HasSomethingToReport);
    }

    [Fact]
    public async Task MemoryDownStillSendsAReport()
    {
        var sender = Substitute.For<IQueueSender>();
        var sends = new List<ProcessedData>();
        await sender.SendAsync(Arg.Any<string>(), Arg.Any<string>(), Arg.Do<ProcessedData>(sends.Add),
                               Arg.Any<CancellationToken>(), Arg.Any<string?>());
        // A workflow out of the live set is rule break #16: something to report, so the report is sent.
        var processor = Processor(new ScriptedModel(Finish()),
            health: new FakeHealth(new HealthSnapshot(Now, false, true, [], null)), memory: new FakeMemory(null));
        processor.BeginDispatch(TestDispatch.State(sender, Guid.NewGuid(), Monitor, Guid.NewGuid(), Guid.NewGuid()));

        await processor.ExecuteAsync([], "", Guid.Empty, TestContext.Current.CancellationToken);

        var sent = Assert.Single(sends);
        using var report = JsonDocument.Parse(sent.Data);
        Assert.Equal("nothing is wrong with this workflow", report.RootElement.GetProperty("narrative").GetString());
        // Memory is not an evidence source: its being down is its own flag, never "elastic".
        Assert.True(report.RootElement.GetProperty("memoryUnavailable").GetBoolean());
        Assert.Empty(report.RootElement.GetProperty("unavailableSources").EnumerateArray());
        Assert.Equal(sent.ExecutionId, report.RootElement.GetProperty("executionId").GetGuid());
        // No payload: the watched workflow is the one the step was dispatched in.
        Assert.Equal(Monitor, report.RootElement.GetProperty("target").GetProperty("workflowId").GetGuid());
    }

    [Fact]
    public async Task AStillProvenItemIsCarriedWhenNotReexamined()
    {
        var proven = Remembered(SuspicionState.Proven);
        var processor = Processor(new ScriptedModel(Finish(), Finish()), memory: new FakeMemory([proven]));

        var report = await processor.AnalyseAsync(Ids, TestContext.Current.CancellationToken);

        var item = Assert.Single(report.StillProven);
        Assert.Equal(proven.Entry.Id, item.SuspicionId);
        Assert.False(item.ReexaminedThisRun);
        // Its evidence ids belong to an earlier run's ledger: never resolved against this one.
        Assert.Empty(item.EvidenceIds);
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
        Assert.Equal("r1", Assert.Single(item.EvidenceIds));
        Assert.Contains(report.Readings, r => r.Id == "r1");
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

        var report = await Processor(new ScriptedModel(Finish(), Finish()), memory: memory).AnalyseAsync(Ids, TestContext.Current.CancellationToken);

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

    // ── fix round 1 ───────────────────────────────────────────────────────────────────────────────

    private const double Mi = 1024 * 1024;

    private const string ChargeSubject = "memory-vs-limit kind=charge,service_instance_id=a";

    /// <summary>A memory-vs-limit reading: a charge and a limit series for replica "a", 12 five-minute points ending now.</summary>
    private static string MemoryVsLimit(Func<int, double> charge, double limit)
    {
        static string Points(Func<int, double> v) => string.Join(",", Enumerable.Range(0, 12).Select(i =>
            $"{{\"timestamp\":\"{Now.AddMinutes(5 * (i - 11)):O}\",\"value\":{v(i).ToString(System.Globalization.CultureInfo.InvariantCulture)}}}"));
        return $$"""
            {"seriesCount":2,"series":[
             {"labels":{"kind":"charge","service_instance_id":"a"},"points":[{{Points(charge)}}]},
             {"labels":{"kind":"limit","service_instance_id":"a"},"points":[{{Points(_ => limit)}}]}]}
            """;
    }

    private static MemoryEntry Entry(MemoryKind kind, SuspicionState? state, string subject, DateTimeOffset lastExamined,
        int runsOpen = 0, DateTimeOffset? dueAt = null, IReadOnlyList<string>? evidence = null)
        => new(Guid.NewGuid(), kind, Target, Monitor, Guid.NewGuid(), Guid.NewGuid(), lastExamined.AddHours(-1), lastExamined,
            state, subject, "summary", null, evidence ?? [], runsOpen, dueAt, null, null);

    [Fact]
    public void ReapplyKeepsTheStateAnOverlappingRunWrote()
    {
        var original = Entry(MemoryKind.Suspicion, SuspicionState.Open, "s", Now.AddHours(-1), runsOpen: 11);
        var ours = original with { State = SuspicionState.Expired, RunsOpen = 12 };
        var current = original with { State = SuspicionState.Proven, Summary = "proven by the other run", LastExamined = Now };

        var merged = AnalystProcessor.Reapply(original, ours, current);

        Assert.Equal(SuspicionState.Proven, merged.State);
        Assert.Equal("proven by the other run", merged.Summary);
        Assert.Equal(12, merged.RunsOpen);
    }

    [Fact]
    public void ReapplyTakesTheLargerRunsOpen()
    {
        var original = Entry(MemoryKind.Suspicion, SuspicionState.Open, "s", Now.AddHours(-1), runsOpen: 3);
        var ours = original with { State = SuspicionState.Proven, RunsOpen = 4, Summary = "proven here" };
        var current = original with { RunsOpen = 6 };

        var merged = AnalystProcessor.Reapply(original, ours, current);

        Assert.Equal(SuspicionState.Proven, merged.State);
        Assert.Equal(6, merged.RunsOpen);
        Assert.Equal("proven here", merged.Summary);
    }

    [Fact]
    public async Task AProjectionSeedIsWrittenAsAProjectionEntry()
    {
        // Charge 200..310 Mi climbing 10 Mi per 5 min, limit 384 Mi: about 37 min to the limit.
        var panels = Panels().Reading("memory-vs-limit", "ops", MemoryVsLimit(i => (200 + 10 * i) * Mi, 384 * Mi), 24);
        var memory = new FakeMemory([]);

        await Processor(new ScriptedModel(Finish()), panels, memory: memory).AnalyseAsync(Ids, TestContext.Current.CancellationToken);

        var projection = Assert.Single(memory.Upserts, u => u.Entry.Kind == MemoryKind.Projection).Entry;
        Assert.Equal(ChargeSubject, projection.Subject);
        Assert.Contains($"limit={(384 * Mi).ToString("R", System.Globalization.CultureInfo.InvariantCulture)}", projection.EvidenceSummaries);
        Assert.Contains(projection.EvidenceSummaries, e => e.EndsWith(": prometheus/memory-vs-limit", StringComparison.Ordinal));
        Assert.InRange(projection.DueAt!.Value, Now.AddMinutes(30), Now.AddMinutes(45));
        Assert.Null(projection.ProjectionHit);
    }

    [Fact]
    public async Task ADueProjectionIsCheckedAgainstItsOwnSeries()
    {
        // Charge flat at 300 Mi: below 90 % of the predicted 384 Mi, so a miss -- even though the limit
        // series' own last point (384 Mi) would read as a hit if the whole reading were checked.
        var due = new Recalled(Entry(MemoryKind.Projection, null, ChargeSubject, Now.AddHours(-2),
            dueAt: Now.AddMinutes(-1), evidence: [$"limit={(384 * Mi).ToString("R", System.Globalization.CultureInfo.InvariantCulture)}"]), 3, 1);
        var panels = Panels().Reading("memory-vs-limit", "ops", MemoryVsLimit(_ => 300 * Mi, 384 * Mi), 24);
        var memory = new FakeMemory([due]);

        await Processor(new ScriptedModel(Finish()), panels, memory: memory).AnalyseAsync(Ids, TestContext.Current.CancellationToken);

        var write = Assert.Single(memory.Upserts, u => u.Entry.Id == due.Entry.Id);
        Assert.False(write.Entry.ProjectionHit);
        Assert.Same(due, write.Previous);
    }

    [Fact]
    public async Task AStaleBehaviourIsNotOfferedToTheModel()
    {
        var stale = new Recalled(Entry(MemoryKind.Behaviour, null, "stale expander bursts", Now.AddHours(-73)), 1, 1);
        var fresh = new Recalled(Entry(MemoryKind.Behaviour, null, "fresh expander bursts", Now.AddHours(-2)), 2, 1);
        var model = new ScriptedModel(Finish());
        var memory = new FakeMemory([stale, fresh]);

        await Processor(model, memory: memory).AnalyseAsync(Ids, TestContext.Current.CancellationToken);

        var first = model.Received[0].Transcript[0].Text!;
        Assert.DoesNotContain("stale expander bursts", first, StringComparison.Ordinal);
        Assert.Contains("fresh expander bursts", first, StringComparison.Ordinal);
        Assert.DoesNotContain(memory.Upserts, u => u.Entry.Id == stale.Entry.Id);
    }

    [Fact]
    public async Task AFaultedGraphReadIsRedisDownAndFailsTheStep()
    {
        var processor = Processor(new ScriptedModel(Finish()),
            health: new RedisHealthSource(new ThrowingReads(), new FakeTimeProvider(Now)),
            graph: GraphBriefing.Fault("the running graph could not be read: RedisConnectionException: down"));

        // Redis is down, not "the workflow is not running": the step fails, it does not report rule #16.
        var ex = await Assert.ThrowsAsync<FailedException>(
            () => processor.AnalyseAsync(Ids, TestContext.Current.CancellationToken));

        Assert.Equal($"{AnalystProcessor.SourceDown}: redis", ex.Message);
    }

    [Fact]
    public async Task AnEntirelyUnreadHealthSnapshotIsRedisDownAndFailsTheStep()
    {
        var unhealthy = new ProcessorHealth(Guid.NewGuid(), "expander", [], AnyHealthy: false, Read: false);
        var model = new ScriptedModel(Finish());
        var processor = Processor(model, health: new FakeHealth(new HealthSnapshot(Now, true, true, [unhealthy], "redis")));

        var ex = await Assert.ThrowsAsync<FailedException>(
            () => processor.AnalyseAsync(Ids, TestContext.Current.CancellationToken));

        // An unread processor is unknown, never "unhealthy": the step fails rather than report rule #15.
        Assert.Equal($"{AnalystProcessor.SourceDown}: redis", ex.Message);
        Assert.Empty(model.Received);
    }

    [Fact]
    public async Task TheReportListsEachCitedReadingOnce()
    {
        var model = new ScriptedModel(
            ModelReply.Of(ScriptedModel.Call(AgentTools.Conclude, new
            {
                subject = "expander failure bursts", verdict = "proven", reasoning = "seen twice",
                citedReadingIds = new[] { "r1", "r1" },
            })),
            ModelReply.Of(ScriptedModel.Call(AgentTools.Conclude, new
            {
                subject = "fetcher failures", verdict = "proven", reasoning = "same panel",
                citedReadingIds = new[] { "r1" },
            })),
            Finish());

        var report = await Processor(model).AnalyseAsync(Ids, TestContext.Current.CancellationToken);

        Assert.All(report.Proven, i => Assert.Equal(["r1"], i.EvidenceIds));
        Assert.Equal("r1", Assert.Single(report.Readings, r => r.Id == "r1").Id);
        Assert.Equal(report.Readings.Count, report.Readings.Select(r => r.Id).Distinct().Count());
    }

    private sealed class HangingMemory(FakeTimeProvider clock) : IMemoryStore
    {
        private int _advanced;

        internal int Attempts;

        public Task<IReadOnlyList<Recalled>?> RecallAsync(Guid target, CancellationToken ct)
            => Task.FromResult<IReadOnlyList<Recalled>?>([]);

        public async Task<bool> UpsertAsync(MemoryEntry entry, Recalled? previous, Func<MemoryEntry, MemoryEntry>? reapply, CancellationToken ct)
        {
            Interlocked.Increment(ref Attempts);
            if (Interlocked.Exchange(ref _advanced, 1) == 0)
            {
                // Elasticsearch is degraded: past the whole write budget on the first write.
                clock.Advance(AnalystProcessor.MemoryCallBudget + TimeSpan.FromSeconds(1));
            }

            await Task.Delay(Timeout.Infinite, ct);
            return true;
        }

        public Task PruneAsync(DateTimeOffset olderThan, CancellationToken ct) => Task.CompletedTask;
    }

    [Fact]
    public async Task TheEndOfRunWritesShareOneBudget()
    {
        // One budget for every write: once it is spent, no write can start a fresh one and hang.
        var clock = new FakeTimeProvider(Now);
        var memory = new HangingMemory(clock);
        var processor = new AnalystProcessor(new ScriptedModel(Finish()), Panels(), new FakeLineage(), new FakeHealth(),
            new FixedGraph(GraphBriefing.Missing("no graph")), memory, NullLogger<AnalystProcessor>.Instance, clock);

        var report = await processor.AnalyseAsync(Ids, TestContext.Current.CancellationToken)
            .WaitAsync(TimeSpan.FromSeconds(10), TestContext.Current.CancellationToken);

        Assert.NotNull(report);
        Assert.Equal(2, memory.Attempts);   // the health snapshot and the report
    }

    // ── final review fixes ────────────────────────────────────────────────────────────────────────

    [Fact]
    public async Task OneFailedReadPerSourceIsNotThatSourceDownAndTheReportIsSent()
    {
        // One Elasticsearch panel 400s, one Prometheus panel errors, Redis faults on one processor; every
        // source still answered other reads.
        var read = new ProcessorHealth(Guid.NewGuid(), "expander", [], AnyHealthy: false, Read: true);
        var unread = new ProcessorHealth(Guid.NewGuid(), "fetcher", [], AnyHealthy: false, Read: false);
        var panels = Panels()
            .Failing("entry-throughput", "elasticsearch returned 400", layer: "business")
            .Failing("restarts", "prometheus returned an error");
        var processor = Processor(new ScriptedModel(Finish()), panels,
            new FakeHealth(new HealthSnapshot(Now, true, true, [read, unread], "redis")));

        var report = await processor.AnalyseAsync(Ids, TestContext.Current.CancellationToken);

        Assert.Empty(report.UnavailableSources);
        Assert.False(report.MemoryUnavailable);
        // The partial Redis read is citable: rule #15 holds for the processor that WAS read, not the other.
        var rule = Assert.Single(report.RuleBreaks, r => r.SpecItem == 15);
        Assert.Contains("expander", rule.What, StringComparison.Ordinal);
        Assert.Contains(report.Readings, r => r.Id == rule.ReadingId && r.Subject == "health");
    }

    [Fact]
    public async Task ASourceEveryReadOfWhichFailedFailsTheStepAndMemoryDownIsNotElastic()
    {
        var panels = new FixturePanelReader()
            .Reading("step-outcomes-by-step", "business", Outcomes, 12)
            .Failing("queue-depth", "prometheus could not be reached")
            .Failing("restarts", "prometheus could not be reached");
        var model = new ScriptedModel(Finish());
        var processor = Processor(model, panels, memory: new FakeMemory(null));

        var ex = await Assert.ThrowsAsync<FailedException>(
            () => processor.AnalyseAsync(Ids, TestContext.Current.CancellationToken));

        // Prometheus is down; memory being down too is not "elastic".
        Assert.Equal($"{AnalystProcessor.SourceDown}: prometheus", ex.Message);
        Assert.Empty(model.Received);
    }

    /// <summary>Lineage whose answers had a shape its parser did not expect.</summary>
    private sealed class MalformedLineage : ILineageSource
    {
        public Task<LineageSummary> TraceAsync(LineageRequest r, CancellationToken ct) => throw new FormatException("Unrecognized Guid format.");

        public Task<int> UnfinishedAsync(Guid workflowId, TimeRange range, TimeSpan olderThan, CancellationToken ct, IReadOnlyList<Guid>? excludedSteps = null)
            => throw new KeyNotFoundException("The given key was not present in the dictionary.");

        public Task<LineageReasons> ReasonsAsync(Guid workflowId, TimeRange range, CancellationToken ct, IReadOnlyList<Guid>? excludedSteps = null)
            => throw new InvalidOperationException("The requested operation requires an element of type 'Array'.");
    }

    [Fact]
    public async Task AMalformedLineageAnswerInTheSeedingPassIsAnUnreadSourceNotAFailedRun()
    {
        var processor = Processor(new ScriptedModel(Finish()), lineage: new MalformedLineage());

        var report = await processor.AnalyseAsync(Ids, TestContext.Current.CancellationToken);

        Assert.Equal("nothing is wrong with this workflow", report.Narrative);
        // The business panel still read: Elasticsearch is not down for one bad answer.
        Assert.Empty(report.UnavailableSources);
    }

    [Fact]
    public async Task NumbersInTheNarrativeThatNoReadingHoldsAreFlagged()
    {
        var processor = Processor(new ScriptedModel(Finish("12 outcome records in 6 h; 999 of them failed")));

        var report = await processor.AnalyseAsync(Ids, TestContext.Current.CancellationToken);

        Assert.Equal(["999"], report.UnverifiedNumbers);
    }

    [Fact]
    public async Task AStaleTrendIsNotOfferedToTheModel()
    {
        var stale = new Recalled(Entry(MemoryKind.Trend, null, "stale collapser trend", Now.AddHours(-73)), 1, 1);
        var model = new ScriptedModel(Finish());

        await Processor(model, memory: new FakeMemory([stale])).AnalyseAsync(Ids, TestContext.Current.CancellationToken);

        Assert.DoesNotContain("stale collapser trend", model.Received[0].Transcript[0].Text!, StringComparison.Ordinal);
    }

    [Fact]
    public void ReapplyLetsAModelProvenBeatASystemExpiredWhicheverRunWroteFirst()
    {
        var original = Entry(MemoryKind.Suspicion, SuspicionState.Open, "s", Now.AddHours(-1), runsOpen: 11);
        var expired = original with { State = SuspicionState.Expired, RunsOpen = 12 };
        var proven = original with { State = SuspicionState.Proven, Summary = "proven with fresh readings", LastExamined = Now };

        // The expiring run wrote first; the proving run re-applies onto it.
        var provingSecond = AnalystProcessor.Reapply(original, proven, expired);
        // The proving run wrote first; the expiring run re-applies onto it.
        var expiringSecond = AnalystProcessor.Reapply(original, expired, proven);

        Assert.Equal(SuspicionState.Proven, provingSecond.State);
        Assert.Equal("proven with fresh readings", provingSecond.Summary);
        Assert.Equal(SuspicionState.Proven, expiringSecond.State);
        Assert.Equal("proven with fresh readings", expiringSecond.Summary);
    }

    [Fact]
    public void ReapplyOfEqualRankKeepsTheCurrentState()
    {
        var original = Entry(MemoryKind.Suspicion, SuspicionState.Proven, "s", Now.AddHours(-1));
        var ours = original with { State = SuspicionState.Resolved, Summary = "stopped" };
        var current = original with { State = SuspicionState.Resolved, Summary = "stopped, said the other run" };

        Assert.Equal("stopped, said the other run", AnalystProcessor.Reapply(original, ours, current).Summary);
    }

    [Fact]
    public async Task ARePendingProjectionIsNeverMovedOnlyItsEvidenceGrows()
    {
        var limit = (384 * Mi).ToString("R", System.Globalization.CultureInfo.InvariantCulture);
        var due = Now.AddHours(2);
        var pending = new Recalled(Entry(MemoryKind.Projection, null, ChargeSubject, Now.AddHours(-1),
            dueAt: due, evidence: [$"limit={limit}", "r4: prometheus/memory-vs-limit"]) with { Summary = "first prediction" }, 3, 1);
        // Climbing faster now: the fresh seed alone would predict ~37 minutes.
        var panels = Panels().Reading("memory-vs-limit", "ops", MemoryVsLimit(i => (200 + 10 * i) * Mi, 384 * Mi), 24);
        var memory = new FakeMemory([pending]);

        await Processor(new ScriptedModel(Finish()), panels, memory: memory).AnalyseAsync(Ids, TestContext.Current.CancellationToken);

        var write = Assert.Single(memory.Upserts, u => u.Entry.Kind == MemoryKind.Projection);
        Assert.Equal(pending.Entry.Id, write.Entry.Id);
        Assert.Equal(due, write.Entry.DueAt);
        Assert.Equal("first prediction", write.Entry.Summary);
        Assert.Equal($"limit={limit}", write.Entry.EvidenceSummaries[0]);
        Assert.Contains("r4: prometheus/memory-vs-limit", write.Entry.EvidenceSummaries);
        Assert.Equal(3, write.Entry.EvidenceSummaries.Count);
    }

    /// <summary>Serves <paramref name="later"/> for a panel after its first read (the seeding pass's).</summary>
    private sealed class LaterValue(FixturePanelReader inner, string panelId, string later) : IPanelReader
    {
        private int _reads;

        public PanelDescriptor Describe(string id) => inner.Describe(id);

        public IReadOnlyList<PanelDescriptor> All => inner.All;

        public async Task<PanelReading> ReadAsync(string id, PanelScope scope, TimeRange range, CancellationToken ct)
        {
            var reading = await inner.ReadAsync(id, scope, range, ct);
            return id == panelId && Interlocked.Increment(ref _reads) > 1 ? reading with { ValueJson = later } : reading;
        }
    }

    [Fact]
    public async Task ADueProjectionIsCheckedAgainstTheSeedingPassNotALaterNarrowRead()
    {
        var limit = (384 * Mi).ToString("R", System.Globalization.CultureInfo.InvariantCulture);
        var due = new Recalled(Entry(MemoryKind.Projection, null, ChargeSubject, Now.AddHours(-2),
            dueAt: Now.AddMinutes(-1), evidence: [$"limit={limit}"]), 3, 1);
        // The 6 h seeding read: flat 300 Mi, a miss. The model's later 5-minute read: at the limit.
        var panels = new LaterValue(
            Panels().Reading("memory-vs-limit", "ops", MemoryVsLimit(_ => 300 * Mi, 384 * Mi), 24),
            "memory-vs-limit", MemoryVsLimit(_ => 384 * Mi, 384 * Mi));
        var model = new ScriptedModel(
            ModelReply.Of(ScriptedModel.Call(AgentTools.ReadPanel, new
            {
                panelId = "memory-vs-limit", from = Now.AddMinutes(-5).ToString("O"), to = Now.ToString("O"),
            })),
            Finish());
        var memory = new FakeMemory([due]);

        await Processor(model, panels, memory: memory).AnalyseAsync(Ids, TestContext.Current.CancellationToken);

        Assert.False(Assert.Single(memory.Upserts, u => u.Entry.Id == due.Entry.Id).Entry.ProjectionHit);
    }

    /// <summary>A model call that is in flight when the deadline fires: it moves the clock and waits.</summary>
    private sealed class HangingModel(FakeTimeProvider clock, TimeSpan advance) : IAnalystModel
    {
        public async Task<ModelReply> SendAsync(string system, IReadOnlyList<ModelTurn> transcript, IReadOnlyList<ToolSpec> tools, CancellationToken ct)
        {
            clock.Advance(advance);
            await Task.Delay(Timeout.Infinite, ct);
            throw new InvalidOperationException("not reached");
        }
    }

    /// <summary>A seeding pass that takes <paramref name="slow"/> of fake time on its first read.</summary>
    private sealed class SlowPanels(FixturePanelReader inner, FakeTimeProvider clock, TimeSpan slow) : IPanelReader
    {
        private int _reads;

        public PanelDescriptor Describe(string id) => inner.Describe(id);

        public IReadOnlyList<PanelDescriptor> All => inner.All;

        public Task<PanelReading> ReadAsync(string id, PanelScope scope, TimeRange range, CancellationToken ct)
        {
            if (Interlocked.Increment(ref _reads) == 1)
            {
                clock.Advance(slow);
            }

            return inner.ReadAsync(id, scope, range, ct);
        }
    }

    [Fact]
    public async Task TheLoopGetsWhatIsLeftOfTheRunDeadlineAndADeadlineMidCallIsALimitNotAFailure()
    {
        // Seeding takes 100 s, so the loop has 270 - 25 - 100 = 145 s, not 240: a call that runs 146 s
        // is cut by the run deadline, and the run still reports.
        var clock = new FakeTimeProvider(Now);
        var panels = new SlowPanels(Panels(), clock, TimeSpan.FromSeconds(100));
        var memory = new FakeMemory([]);
        var processor = new AnalystProcessor(new HangingModel(clock, TimeSpan.FromSeconds(146)), panels, new FakeLineage(),
            new FakeHealth(), new FixedGraph(GraphBriefing.Missing("no graph")), memory, NullLogger<AnalystProcessor>.Instance, clock);

        var report = await processor.AnalyseAsync(Ids, TestContext.Current.CancellationToken)
            .WaitAsync(TimeSpan.FromSeconds(10), TestContext.Current.CancellationToken);

        Assert.True(report.LimitReached);
        Assert.Null(report.Narrative);
        Assert.True(report.Usage.ElapsedSeconds < (int)AnalystProcessor.RunDeadline.TotalSeconds);
        Assert.Contains(memory.Upserts, u => u.Entry.Kind == MemoryKind.Report);
    }

    private sealed class ExpiringMemory(MemoryEntry expired) : IMemoryStore
    {
        internal DateTimeOffset? AskedSince;

        public Task<IReadOnlyList<Recalled>?> RecallAsync(Guid target, CancellationToken ct) => Task.FromResult<IReadOnlyList<Recalled>?>([]);

        public Task<bool> UpsertAsync(MemoryEntry entry, Recalled? previous, Func<MemoryEntry, MemoryEntry>? reapply, CancellationToken ct)
            => Task.FromResult(true);

        public Task PruneAsync(DateTimeOffset olderThan, CancellationToken ct) => Task.CompletedTask;

        public Task<IReadOnlyList<MemoryEntry>> RecentlyClosedAsync(Guid target, DateTimeOffset since, CancellationToken ct)
        {
            AskedSince = since;
            return Task.FromResult<IReadOnlyList<MemoryEntry>>([expired]);
        }
    }

    [Fact]
    public async Task RecentlyExpiredSuspicionsReachTheModelWithTheirCooldown()
    {
        var expired = Remembered(SuspicionState.Expired, runsOpen: 12).Entry;
        var memory = new ExpiringMemory(expired);
        var model = new ScriptedModel(Finish());

        await Processor(model, memory: memory).AnalyseAsync(Ids, TestContext.Current.CancellationToken);

        Assert.Equal(Now - MemoryLifecycle.ReopenCooldown, memory.AskedSince);
        Assert.Contains(expired.Id.ToString("D"), model.Received[0].Transcript[0].Text!, StringComparison.Ordinal);
    }

    [Fact]
    public async Task ALeftoverPayloadIsIgnoredAndTheDispatchWorkflowIsWatched()
    {
        var sender = Substitute.For<IQueueSender>();
        var sends = new List<ProcessedData>();
        await sender.SendAsync(Arg.Any<string>(), Arg.Any<string>(), Arg.Do<ProcessedData>(sends.Add),
                               Arg.Any<CancellationToken>(), Arg.Any<string?>());
        var processor = Processor(new ScriptedModel(Finish()),
            health: new FakeHealth(new HealthSnapshot(Now, false, true, [], null)));
        processor.BeginDispatch(TestDispatch.State(sender, Guid.NewGuid(), Monitor, Guid.NewGuid(), Guid.NewGuid()));

        // A step that still carries the old v3 payload: it no longer names the target.
        await processor.ExecuteAsync([], JsonSerializer.Serialize(new { targetWorkflowId = Guid.NewGuid() }), Guid.Empty,
            TestContext.Current.CancellationToken);

        using var report = JsonDocument.Parse(Assert.Single(sends).Data);
        Assert.Equal(Monitor, report.RootElement.GetProperty("target").GetProperty("workflowId").GetGuid());
    }

    [Fact]
    public async Task TheAnalystDoesNotReadOrSuspectItsOwnHealth()
    {
        var entry = Guid.NewGuid();
        var self = Guid.NewGuid();
        var importer = Guid.NewGuid();
        var analyst = Guid.NewGuid();
        var graph = GraphBriefing.Of(new RunningGraph(Target, true, null, [entry, self],
            [new StepL1(entry, 0, importer, "{}", []), new StepL1(self, 4, analyst, "{}", [])],
            new Dictionary<Guid, string>()));
        var snapshot = new HealthSnapshot(Now, true, true,
            [new ProcessorHealth(importer, "kafka-importer", [], AnyHealthy: true),
             new ProcessorHealth(analyst, "analyst-self-proc", [], AnyHealthy: false)], null);
        var model = new ScriptedModel(Finish());

        var report = await Processor(model, health: new FakeHealth(snapshot), graph: graph)
            .AnalyseAsync(Ids with { StepId = self }, TestContext.Current.CancellationToken);

        Assert.DoesNotContain(report.RuleBreaks, r => r.SpecItem == 15);
        var first = model.Received[0].Transcript[0].Text!;
        Assert.DoesNotContain("analyst-self-proc", first, StringComparison.Ordinal);
        Assert.Contains("kafka-importer", first, StringComparison.Ordinal);
    }
}
