using System.Text.RegularExpressions;
using BaseApi.Tests.Support;
using Messaging.Contracts;
using Messaging.Contracts.Projections;
using Processor.Analyst;
using Processor.Analyst.Graph;
using StackExchange.Redis;
using NSubstitute;
using Xunit;

namespace BaseApi.Tests.Analyst;

/// <summary>
/// The dynamic half of the model's understanding: the target's running graph, read from L2 by the
/// processor and rendered with the routing already applied. Pinned against the real graph captured with
/// the busy-mixed-feed window, whose routing is known: a good record forks after the normalizer, a
/// failure anywhere goes to record-outcome and then export-outcome, and a cancellation ends in place.
/// </summary>
public sealed class RunningGraphTests
{
    /// <summary>The running graph captured with the busy-mixed-feed window (the live chain, names included).</summary>
    private static readonly RunningGraph Captured = System.Text.Json.JsonSerializer.Deserialize<RunningGraph>(
        File.ReadAllText(Path.Combine(AppContext.BaseDirectory, "Analyst", "Fixtures", "running-graph-busy-mixed-feed.json")))!;

    /// <summary>The label the renderer gave the step whose name starts with <paramref name="name"/>.</summary>
    private static string LabelOf(string rendered, string name)
        => Regex.Match(rendered, $@"^  (S\d+) {Regex.Escape(name)}", RegexOptions.Multiline).Groups[1].Value;

    private static string RouteOf(string rendered, string label)
        => Regex.Match(rendered, $@"^  {label}: (.*)$", RegexOptions.Multiline).Groups[1].Value.TrimEnd('\r');

    [Fact]
    public void TheEntryStepIsS1AndFailuresAnywhereGoToRecordOutcome()
    {
        var text = GraphRenderer.Render(GraphBriefing.Of(Captured));
        var recordOutcome = LabelOf(text, "record-outcome");

        Assert.Equal("S1", LabelOf(text, "split-importer"));
        Assert.Equal(
            $"Completed -> {LabelOf(text, "split-filefetcher")} | Failed -> {recordOutcome} | Cancelled -> branch ends",
            RouteOf(text, "S1"));

        // Every processing step routes Failed to record-outcome, which is entered on Failed only.
        foreach (var step in new[] { "split-filefetcher", "split-archiveexpander", "sk-normalizer-sample" })
        {
            Assert.Contains($"Failed -> {recordOutcome}", RouteOf(text, LabelOf(text, step)));
        }
    }

    [Fact]
    public void AGoodRecordForksAfterTheNormalizerAndAFailureEndsAfterExportOutcome()
    {
        var text = GraphRenderer.Render(GraphBriefing.Of(Captured));

        var normalizer = RouteOf(text, LabelOf(text, "sk-normalizer-sample"));
        Assert.StartsWith(
            $"Completed -> {LabelOf(text, "split-archivecollapser")}, {LabelOf(text, "sk-normalizer-alphabeta")}",
            normalizer);
        Assert.EndsWith("Cancelled -> branch ends", normalizer);

        Assert.StartsWith(
            $"Completed -> {LabelOf(text, "export-outcome")}", RouteOf(text, LabelOf(text, "record-outcome")));
        Assert.Equal(
            "Completed -> branch ends | Failed -> branch ends | Cancelled -> branch ends",
            RouteOf(text, LabelOf(text, "export-outcome")));
    }

    [Fact]
    public void TheBriefingCarriesNamesScheduleAndLiveness()
    {
        var entry = Captured.EntryStepIds[0];
        var text = GraphRenderer.Render(GraphBriefing.Of(
            Captured with { EntryCrons = new Dictionary<Guid, string> { [entry] = "0 * * * * *" } }));

        // Kept beside the test output for a human to read what the model is shown.
        Directory.CreateDirectory(Path.Combine(AppContext.BaseDirectory, "TestResults"));
        File.WriteAllText(Path.Combine(AppContext.BaseDirectory, "TestResults", "running-graph-briefing.txt"), text);

        Assert.Contains("filefetcher-archiveexpander-chain_1.0.0", text, StringComparison.Ordinal);
        Assert.Contains("started (in the live set)", text, StringComparison.Ordinal);
        Assert.Contains("Schedule: each entry step runs on its own cron (six fields, seconds first).", text, StringComparison.Ordinal);
        Assert.Contains("Entry S1 runs on cron \"0 * * * * *\".", text, StringComparison.Ordinal);
        Assert.Contains("runs processor kafka-importer_2.2.0", text, StringComparison.Ordinal);
        Assert.DoesNotContain("can never run", text, StringComparison.Ordinal);
    }

    [Fact]
    public void EveryEntryStepHasAScheduleLine()
    {
        var a = Guid.NewGuid(); var b = Guid.NewGuid();
        var graph = new RunningGraph(Guid.NewGuid(), true, null, [a, b],
            [new StepL1(a, 4, Guid.NewGuid(), "{}", []), new StepL1(b, 4, Guid.NewGuid(), "{}", [])],
            new Dictionary<Guid, string>(),
            EntryCrons: new Dictionary<Guid, string> { [a] = "0/5 * * * * ?" });

        var text = GraphRenderer.Render(GraphBriefing.Of(graph)).Replace("\r\n", "\n");

        Assert.Contains(
            "Schedule: each entry step runs on its own cron (six fields, seconds first).\n"
            + "Entry S1 runs on cron \"0/5 * * * * ?\".\n"
            + "Entry S2 has no schedule.\n",
            text, StringComparison.Ordinal);
    }

    [Fact]
    public void AGraphWithoutEntryCronsRendersItsCronOnEveryEntry()
    {
        // In-memory rehearsal and replay graphs carry only a graph Cron and no entry crons; the evidence
        // they come with fires on that cron, so the briefing must say so rather than "no schedule".
        var a = Guid.NewGuid(); var b = Guid.NewGuid();
        var graph = new RunningGraph(Guid.NewGuid(), true, "  0 *  * * * * ", [a, b],
            [new StepL1(a, 4, Guid.NewGuid(), "{}", []), new StepL1(b, 4, Guid.NewGuid(), "{}", [])],
            new Dictionary<Guid, string>(), EntryCrons: null);

        var text = GraphRenderer.Render(GraphBriefing.Of(graph));

        Assert.Contains("Entry S1 runs on cron \"0 * * * * *\".", text, StringComparison.Ordinal);
        Assert.Contains("Entry S2 runs on cron \"0 * * * * *\".", text, StringComparison.Ordinal);
        Assert.DoesNotContain("has no schedule", text, StringComparison.Ordinal);
    }

    [Fact]
    public void EntryCronsWinOverTheGraphCron()
    {
        var a = Guid.NewGuid(); var b = Guid.NewGuid(); var c = Guid.NewGuid();
        var graph = new RunningGraph(Guid.NewGuid(), true, "0 * * * * *", [a, b, c],
            [new StepL1(a, 4, Guid.NewGuid(), "{}", []), new StepL1(b, 4, Guid.NewGuid(), "{}", []),
             new StepL1(c, 4, Guid.NewGuid(), "{}", [])],
            new Dictionary<Guid, string>(),
            EntryCrons: new Dictionary<Guid, string> { [a] = " */30  * * * * * ", [b] = "   " });

        var text = GraphRenderer.Render(GraphBriefing.Of(graph));

        Assert.Contains("Entry S1 runs on cron \"*/30 * * * * *\".", text, StringComparison.Ordinal);
        // A blank entry cron and a missing one are both unscheduled; the graph cron is not a fallback.
        Assert.Contains("Entry S2 has no schedule.", text, StringComparison.Ordinal);
        Assert.Contains("Entry S3 has no schedule.", text, StringComparison.Ordinal);
        Assert.DoesNotContain("\"0 * * * * *\"", text, StringComparison.Ordinal);
    }

    [Fact]
    public void ABlankGraphCronWithoutEntryCronsIsNoSchedule()
    {
        var text = GraphRenderer.Render(GraphBriefing.Of(Captured with { Cron = " ", EntryCrons = null }));

        Assert.Contains("Entry S1 has no schedule.", text, StringComparison.Ordinal);
    }

    [Fact]
    public void AnEmptyEntryCronMapRendersLikeNone()
    {
        // As the L2 source builds it: no graph Cron. Then an empty map and no map are the same: unscheduled.
        var plain = GraphRenderer.Render(GraphBriefing.Of(Captured with { Cron = null, EntryCrons = null }));

        Assert.Contains("Entry S1 has no schedule.", plain, StringComparison.Ordinal);
        Assert.Equal(plain, GraphRenderer.Render(GraphBriefing.Of(
            Captured with { Cron = null, EntryCrons = new Dictionary<Guid, string>() })));
    }

    [Fact]
    public void AnUnenterableStepIsCalledOut()
    {
        var orphan = new StepL1(Guid.NewGuid(), 0, Guid.NewGuid(), "{}", []);
        var graph = Captured with
        {
            Steps = [.. Captured.Steps.Select(s => s.StepId == Captured.EntryStepIds[0]
                ? s with { NextStepIds = [.. s.NextStepIds, orphan.StepId] }
                : s), orphan],
        };

        Assert.Contains("can never run", GraphRenderer.Render(GraphBriefing.Of(graph)), StringComparison.Ordinal);
    }

    [Fact]
    public void AMissingGraphSaysWhyAndForbidsGuessingItsShape()
    {
        var text = GraphRenderer.Render(GraphBriefing.Missing("it is not started"));

        Assert.Contains("NOT available: it is not started", text, StringComparison.Ordinal);
        Assert.Contains("treat anything that depends on the graph's shape as unknown", text, StringComparison.Ordinal);
    }

    [Theory]
    [InlineData(4, StepResult.Failed, true)]
    [InlineData(4, StepResult.Cancelled, true)]
    [InlineData(1, StepResult.Completed, true)]
    [InlineData(1, StepResult.Failed, false)]
    [InlineData(0, StepResult.Completed, false)]
    public void TheAdvancementRuleIsTheFrameworks(int condition, StepResult result, bool accepted)
        => Assert.Equal(accepted, GraphRenderer.Accepts(condition, result));

    // ── the L2 source ──────────────────────────────────────────────────────────────────────────────

    private static async Task<InMemoryL2> L2With(string? store, bool live)
    {
        var l2 = new InMemoryL2();
        var wf = Captured.WorkflowId;

        if (store is not null)
        {
            await l2.Db.HashSetAsync(L2ProjectionKeys.Workflow(wf), L2ProjectionKeys.StoreField, store,
                When.Always, CommandFlags.None);
        }

        if (live)
        {
            await l2.Db.SetAddAsync(L2ProjectionKeys.Live(), wf.ToString("D"));
        }

        return l2;
    }

    private static string StoreJson() => System.Text.Json.JsonSerializer.Serialize(
        new WorkflowStoreProjection([.. Captured.EntryStepIds], [.. Captured.Steps],
            new Dictionary<Guid, string> { [Captured.EntryStepIds[0]] = "0 * * * * *" }),
        MessagingJson.Options);

    [Fact]
    public async Task TheSourceReadsTheProjectionTheStartWrote()
    {
        var l2 = await L2With(StoreJson(), live: true);

        var briefing = await new L2WorkflowGraphSource(l2.Multiplexer).ReadAsync(Captured.WorkflowId, CancellationToken.None);

        Assert.NotNull(briefing.Graph);
        Assert.True(briefing.Graph.Live);
        Assert.Equal(Captured.Steps.Count, briefing.Graph.Steps.Count);
        Assert.Null(briefing.Graph.Cron);
        Assert.Equal("0 * * * * *", briefing.Graph.EntryCrons![Captured.EntryStepIds[0]]);
    }

    [Fact]
    public async Task AWorkflowThatIsNotStartedHasNoGraphAndSaysSo()
    {
        var l2 = await L2With(store: null, live: false);

        var briefing = await new L2WorkflowGraphSource(l2.Multiplexer).ReadAsync(Captured.WorkflowId, CancellationToken.None);

        Assert.Null(briefing.Graph);
        Assert.Contains("not started", briefing.Unavailable, StringComparison.Ordinal);
    }

    [Fact]
    public async Task AnUnreadableProjectionIsMissingNotAFailure()
    {
        var l2 = await L2With("{not json", live: true);

        var briefing = await new L2WorkflowGraphSource(l2.Multiplexer).ReadAsync(Captured.WorkflowId, CancellationToken.None);

        Assert.Null(briefing.Graph);
        Assert.Contains("could not be read", briefing.Unavailable, StringComparison.Ordinal);
    }

    [Fact]
    public async Task AnUnreachableStoreIsAFaultNotAMissingProjection()
    {
        // Redis down says nothing about whether the workflow runs: Fault, so no rule #16 is raised on it.
        var db = NSubstitute.Substitute.For<IDatabase>();
        db.HashGetAsync(NSubstitute.Arg.Any<RedisKey>(), NSubstitute.Arg.Any<RedisValue>(), NSubstitute.Arg.Any<CommandFlags>())
            .Returns<Task<RedisValue>>(_ => throw new RedisConnectionException(ConnectionFailureType.UnableToConnect, "down"));
        var redis = NSubstitute.Substitute.For<IConnectionMultiplexer>();
        redis.GetDatabase(NSubstitute.Arg.Any<int>(), NSubstitute.Arg.Any<object?>()).Returns(db);

        var briefing = await new L2WorkflowGraphSource(redis).ReadAsync(Captured.WorkflowId, CancellationToken.None);

        Assert.Null(briefing.Graph);
        Assert.True(briefing.Faulted);
        Assert.Contains("could not be read", briefing.Unavailable, StringComparison.Ordinal);
    }

    [Fact]
    public async Task AnUnreadableProjectionIsMissingNotAFault()
    {
        var l2 = await L2With("{not json", live: true);

        var briefing = await new L2WorkflowGraphSource(l2.Multiplexer).ReadAsync(Captured.WorkflowId, CancellationToken.None);

        Assert.False(briefing.Faulted);
    }

    // ── the processor ──────────────────────────────────────────────────────────────────────────────

    [Fact]
    public async Task TheRunningGraphRidesInTheFirstMessageNotTheSystemPrompt()
    {
        var model = new ScriptedModel(AnalystProcessorTests.Finish());
        var processor = AnalystProcessorTests.Processor(model, graph: GraphBriefing.Of(Captured));

        await processor.AnalyseAsync(
            new global::Processor.Analyst.Memory.RunIds(Captured.WorkflowId, Guid.NewGuid(), Guid.NewGuid(), Guid.NewGuid()),
            TestContext.Current.CancellationToken);

        var first = Assert.Single(model.Received);
        Assert.Contains("<running-graph>", first.Transcript[0].Text!, StringComparison.Ordinal);
        Assert.DoesNotContain("<running-graph>", first.System, StringComparison.Ordinal);
    }
}
