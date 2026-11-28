using System.Collections;
using System.Reflection;
using BaseApi.Tests.Support;
using BaseProcessor.Core.Processing;
using Json.Schema;
using Microsoft.Extensions.Time.Testing;
using Processor.Analyst;
using Processor.Analyst.Agent;
using Processor.Analyst.Graph;
using Processor.Analyst.Health;
using Processor.Analyst.Lineage;
using Processor.Analyst.Memory;
using Processor.Analyst.Model;
using Processor.Analyst.Panels;
using Processor.Analyst.Readings;
using Xunit;

namespace BaseApi.Tests.Analyst;

/// <summary>
/// The light agent loop (spec §6): the model suspects, investigates over spans it picks and concludes;
/// code does every read and accepts only citations of reading ids it minted this run.
/// <para>
/// <b>In the serialised collection</b> because <see cref="ToolSchemasAreParsedOnce"/> counts
/// <c>SchemaRegistry.Global</c>, which is process-wide (as <c>ProcessorJsonSchemaValidatorMemoryTests</c>).
/// </para>
/// </summary>
[Collection(EnvironmentCollection.Name)]
public sealed class AgentLoopTests
{
    private static readonly DateTimeOffset Now = new(2026, 11, 28, 19, 0, 0, TimeSpan.Zero);
    private static readonly RunIds Ids = new(Guid.NewGuid(), Guid.NewGuid(), Guid.NewGuid(), Guid.NewGuid());

    private const string Outcomes = """{"totalOutcomeRecords":12,"bucket":"1h","steps":[]}""";

    private sealed class FakeHealth : IHealthSource
    {
        public Task<HealthSnapshot> ReadAsync(GraphBriefing graph, CancellationToken ct)
            => Task.FromResult(new HealthSnapshot(Now, true, true, [], null));
    }

    private sealed class FakeLineage : ILineageSource
    {
        public Task<LineageSummary> TraceAsync(LineageRequest r, CancellationToken ct)
            => Task.FromResult(new LineageSummary(3, 0, 1.0, 1, [("disk full", 3)], []));

        public Task<int> UnfinishedAsync(Guid workflowId, TimeRange range, TimeSpan olderThan, CancellationToken ct)
            => Task.FromResult(0);

        public Task<IReadOnlyList<(string Reason, DateTimeOffset FirstSeen, int Count)>> ReasonsAsync(
            Guid workflowId, TimeRange range, CancellationToken ct)
            => Task.FromResult<IReadOnlyList<(string, DateTimeOffset, int)>>([]);
    }

    private sealed class FailingModel : IAnalystModel
    {
        public Task<ModelReply> SendAsync(string system, IReadOnlyList<ModelTurn> transcript, IReadOnlyList<ToolSpec> tools, CancellationToken ct)
            => throw new ModelUnreachable();
    }

    private sealed class ModelUnreachable() : Exception("the model backend could not be reached");

    private static AgentInput Input(IReadOnlyList<Recalled>? memory = null, ReadingLedger? ledger = null)
        => new(
            Ids,
            new PanelScope(Ids.Target, [], []),
            GraphBriefing.Missing("no graph in this test"),
            new HealthSnapshot(Now, true, true, [], null),
            [],
            [],
            memory ?? [],
            ledger ?? new ReadingLedger());

    private static AgentLoop Loop(IAnalystModel model, IPanelReader? panels = null)
        => new(model, panels ?? new FixturePanelReader().Reading("step-outcomes-by-step", "business", Outcomes, 12),
            new FakeLineage(), new FakeHealth(), new FakeTimeProvider(Now));

    private static Recalled OpenSuspicion(Guid id)
        => new(new MemoryEntry(id, MemoryKind.Suspicion, Ids.Target, Ids.Monitor, Guid.NewGuid(), Guid.NewGuid(),
            Now.AddHours(-3), Now.AddHours(-1), SuspicionState.Open, "expander failure bursts",
            "bursts of ~140 failures at the expander", "a burst traced to one cause", [], 2, null, null, null), 4, 1);

    private static string Iso(DateTimeOffset t) => t.ToString("O");

    private static ModelReply Read(string panelId, DateTimeOffset from, DateTimeOffset to)
        => ModelReply.Of(ScriptedModel.Call(AgentTools.ReadPanel, new { panelId, from = Iso(from), to = Iso(to) }));

    private static ModelReply Finish(string narrative = "expander failures are proven to come from one input")
        => ModelReply.Of(ScriptedModel.Call(AgentTools.Finish, new { narrative }));

    /// <summary>The results the loop sent back for the model's previous reply, as received on call <paramref name="i"/>.</summary>
    private static IReadOnlyList<ModelToolResult> ResultsSeenOn(ScriptedModel model, int i)
        => model.Received[i].Transcript[^1].ToolResults;

    [Fact]
    public async Task AReadReturnsAReadingIdTheModelCanCite()
    {
        var model = new ScriptedModel(
            Read("step-outcomes-by-step", Now.AddHours(-6), Now),
            ModelReply.Of(ScriptedModel.Call(AgentTools.Conclude, new
            {
                subject = "expander failure bursts",
                verdict = "proven",
                reasoning = "the bucket at 08:00 holds 146 failures",
                citedReadingIds = new[] { "r1" },
            })),
            Finish());
        var input = Input();

        var outcome = await Loop(model).RunAsync(input, TestContext.Current.CancellationToken);

        var read = Assert.Single(ResultsSeenOn(model, 1));
        Assert.False(read.IsError);
        Assert.Contains("\"readingId\":\"r1\"", read.Content, StringComparison.Ordinal);
        Assert.Equal("step-outcomes-by-step", input.Ledger.Find("r1")!.Subject);
        Assert.Equal("elastic", input.Ledger.Find("r1")!.Source);

        Assert.False(Assert.Single(ResultsSeenOn(model, 2)).IsError);
        var proven = Assert.Single(outcome.Updated);
        Assert.Equal(SuspicionState.Proven, proven.State);
        Assert.Contains(proven.EvidenceSummaries, e => e.StartsWith("r1:", StringComparison.Ordinal));
        Assert.Empty(outcome.Rejections);
        Assert.False(outcome.LimitReached);
        Assert.Equal("expander failures are proven to come from one input", outcome.Narrative);
        Assert.Equal(3, outcome.Turns);
    }

    [Fact]
    public async Task CitingAMemoryIdIsRejectedAndTheSuspicionStaysOpen()
    {
        var id = Guid.NewGuid();
        var model = new ScriptedModel(
            ModelReply.Of(ScriptedModel.Call(AgentTools.Conclude, new
            {
                suspicionId = id.ToString("D"),
                subject = "expander failure bursts",
                verdict = "proven",
                reasoning = "memory says so",
                citedReadingIds = new[] { $"mem-{id:D}" },
            })),
            Finish());

        var outcome = await Loop(model).RunAsync(Input([OpenSuspicion(id)]), TestContext.Current.CancellationToken);

        var rejected = Assert.Single(ResultsSeenOn(model, 1));
        Assert.True(rejected.IsError);
        Assert.Contains($"mem-{id:D}", rejected.Content, StringComparison.Ordinal);
        Assert.DoesNotContain(outcome.Updated, e => e.State == SuspicionState.Proven);
        Assert.Single(outcome.Rejections);
    }

    [Fact]
    public async Task ATimeSpanIsTheModelsChoice()
    {
        var panels = new FixturePanelReader().Reading("step-outcomes-by-step", "business", Outcomes, 12);
        var from = new DateTimeOffset(2026, 11, 28, 7, 55, 0, TimeSpan.Zero);
        var to = from.AddMinutes(5);
        var model = new ScriptedModel(Read("step-outcomes-by-step", from, to), Finish());
        var input = Input();

        await Loop(model, panels).RunAsync(input, TestContext.Current.CancellationToken);

        var (range, scope) = Assert.Single(panels.Requests);
        Assert.Equal(new TimeRange(from, to), range);
        Assert.Same(input.Scope, scope);
        Assert.Equal(from, input.Ledger.Find("r1")!.From);
        Assert.Equal(to, input.Ledger.Find("r1")!.To);
    }

    [Fact]
    public async Task AnInvertedSpanIsAToolErrorAndAFutureOneIsClamped()
    {
        var panels = new FixturePanelReader().Reading("step-outcomes-by-step", "business", Outcomes, 12);
        var model = new ScriptedModel(
            ModelReply.Of(
                ScriptedModel.Call(AgentTools.ReadPanel, new { panelId = "step-outcomes-by-step", from = Iso(Now), to = Iso(Now.AddHours(-1)) }),
                ScriptedModel.Call(AgentTools.ReadPanel, new { panelId = "step-outcomes-by-step", from = Iso(Now.AddDays(-40)), to = Iso(Now.AddHours(5)) })),
            Finish());

        await Loop(model, panels).RunAsync(Input(), TestContext.Current.CancellationToken);

        var results = ResultsSeenOn(model, 1);
        Assert.Equal(2, results.Count);
        Assert.True(results[0].IsError);
        Assert.False(results[1].IsError);
        Assert.Equal(new TimeRange(Now.AddDays(-30), Now), Assert.Single(panels.Requests).Range);
    }

    [Fact]
    public async Task OneSourceDownContinues()
    {
        var panels = new FixturePanelReader()
            .Reading("step-outcomes-by-step", "business", Outcomes, 12)
            .Failing("queue-depth", "connection refused");
        var model = new ScriptedModel(
            Read("queue-depth", Now.AddHours(-1), Now),
            Read("step-outcomes-by-step", Now.AddHours(-1), Now),
            Finish());

        var outcome = await Loop(model, panels).RunAsync(Input(), TestContext.Current.CancellationToken);

        var down = Assert.Single(ResultsSeenOn(model, 1));
        Assert.True(down.IsError);
        Assert.Contains("connection refused", down.Content, StringComparison.Ordinal);
        Assert.False(Assert.Single(ResultsSeenOn(model, 2)).IsError);
        Assert.Equal(["prometheus"], outcome.UnavailableSources);
        Assert.False(outcome.LimitReached);
        Assert.NotNull(outcome.Narrative);
    }

    [Fact]
    public async Task HittingMaxTurnsIsNotAFailure()
    {
        var reads = Enumerable.Range(0, AgentLimits.MaxTurns + 1)
            .Select(_ => Read("step-outcomes-by-step", Now.AddHours(-1), Now)).ToArray();
        var model = new ScriptedModel(reads);
        var input = Input();

        var outcome = await Loop(model).RunAsync(input, TestContext.Current.CancellationToken);

        Assert.True(outcome.LimitReached);
        Assert.Null(outcome.Narrative);
        Assert.Equal(AgentLimits.MaxTurns, outcome.Turns);
        Assert.Equal(AgentLimits.MaxTurns, model.Received.Count);
        Assert.Equal(AgentLimits.MaxTurns, input.Ledger.All.Count);
    }

    [Fact]
    public async Task TheFirstTurnMarksMemoryAsLeads()
    {
        var id = Guid.NewGuid();
        var model = new ScriptedModel(Finish());

        await Loop(model).RunAsync(Input([OpenSuspicion(id)]), TestContext.Current.CancellationToken);

        var first = Assert.Single(model.Received[0].Transcript);
        Assert.Equal(ModelRole.User, first.Role);
        Assert.Contains("leads, not evidence", first.Text, StringComparison.Ordinal);
        Assert.Contains($"mem-{id:D}", first.Text, StringComparison.Ordinal);
        Assert.Equal(AgentPrompt.System, model.Received[0].System);
    }

    [Fact]
    public async Task ASecondConclusionInOneRunBuildsOnTheFirst()
    {
        var proven = OpenSuspicion(Guid.NewGuid()).Entry with { State = SuspicionState.Proven };
        var ledger = new ReadingLedger();
        var second = new ScriptedModel(
            Read("step-outcomes-by-step", Now.AddHours(-1), Now),
            ModelReply.Of(ScriptedModel.Call(AgentTools.Conclude, new
            {
                suspicionId = proven.Id.ToString("D"), subject = "expander failure bursts", verdict = "resolved",
                reasoning = "the last hour is clean", citedReadingIds = new[] { "r1" },
            })),
            ModelReply.Of(ScriptedModel.Call(AgentTools.Conclude, new
            {
                suspicionId = proven.Id.ToString("D"), subject = "expander failure bursts", verdict = "disproved",
                reasoning = "a final entry cannot move again", citedReadingIds = new[] { "r1" },
            })),
            Finish());
        var recalled = new Recalled(proven, 1, 1);

        // Against the recalled Proven entry a Disproved would be refused for a different reason; "final"
        // shows the second conclude was applied to the Resolved version this run made.
        var again = await Loop(second).RunAsync(Input([recalled], ledger), TestContext.Current.CancellationToken);

        Assert.False(Assert.Single(ResultsSeenOn(second, 2)).IsError);
        var refused = Assert.Single(ResultsSeenOn(second, 3));
        Assert.True(refused.IsError);
        Assert.Contains("final", refused.Content, StringComparison.Ordinal);
        var resolved = Assert.Single(again.Updated);
        Assert.Equal(SuspicionState.Resolved, resolved.State);
    }

    [Fact]
    public async Task AReplyWithoutAToolCallIsNudgedAndCounted()
    {
        var model = new ScriptedModel(new ModelReply([], "I think it is fine.", 10, 5), Finish());

        var outcome = await Loop(model).RunAsync(Input(), TestContext.Current.CancellationToken);

        var nudge = model.Received[1].Transcript[^1];
        Assert.Equal(ModelRole.User, nudge.Role);
        Assert.Contains(AgentTools.Finish, nudge.Text, StringComparison.Ordinal);
        Assert.Equal(2, outcome.Turns);
        Assert.Equal(10, outcome.InputTokens);
        Assert.Equal(5, outcome.OutputTokens);
        Assert.NotNull(outcome.Narrative);
    }

    [Fact]
    public async Task AModelThatCannotBeReachedFailsTheStep()
    {
        var loop = new AgentLoop(new FailingModel(), new FixturePanelReader(), new FakeLineage(), new FakeHealth(), new FakeTimeProvider(Now));

        await Assert.ThrowsAsync<FailedException>(() => loop.RunAsync(Input(), TestContext.Current.CancellationToken));
    }

    [Fact]
    public async Task LineageAndHealthReadsAreCitable()
    {
        var step = Guid.NewGuid();
        var model = new ScriptedModel(
            ModelReply.Of(
                ScriptedModel.Call(AgentTools.TraceLineage, new { stepId = step.ToString("D"), result = "Failed", from = Iso(Now.AddHours(-2)), to = Iso(Now) }),
                ScriptedModel.Call(AgentTools.ReadHealth, new { }),
                ScriptedModel.Call(AgentTools.ReadGraph, new { }),
                ScriptedModel.Call(AgentTools.Recall, new { })),
            Finish());
        var input = Input();

        await Loop(model).RunAsync(input, TestContext.Current.CancellationToken);

        var results = ResultsSeenOn(model, 1);
        Assert.Equal(4, results.Count);
        Assert.All(results, r => Assert.False(r.IsError, r.Content));
        Assert.Contains("disk full", results[0].Content, StringComparison.Ordinal);
        Assert.Equal($"lineage:{step:D}", input.Ledger.Find("r1")!.Subject);
        Assert.Equal("health", input.Ledger.Find("r2")!.Subject);
        Assert.Equal("graph", input.Ledger.Find("r3")!.Subject);
        Assert.Equal(3, input.Ledger.All.Count);
        Assert.Contains("leads, not evidence", results[3].Content, StringComparison.Ordinal);
    }

    [Fact]
    public async Task ARememberedBehaviourRestsOnFreshReadingsOnly()
    {
        var recalled = new Recalled(new MemoryEntry(Guid.NewGuid(), MemoryKind.Behaviour, Ids.Target, Ids.Monitor, Guid.NewGuid(),
            Guid.NewGuid(), Now.AddHours(-30), Now.AddHours(-20), null, "expander bursts", "bursts every few hours", null, [],
            0, null, null, null), 3, 1);
        var model = new ScriptedModel(
            Read("step-outcomes-by-step", Now.AddHours(-6), Now),
            ModelReply.Of(
                ScriptedModel.Call(AgentTools.Remember, new
                {
                    kind = "behaviour", subject = "expander bursts", summary = "as remembered",
                    citedReadingIds = new[] { $"mem-{recalled.Entry.Id:D}" },
                }),
                ScriptedModel.Call(AgentTools.Remember, new
                {
                    entryId = $"mem-{recalled.Entry.Id:D}", kind = "behaviour", subject = "expander bursts",
                    summary = "bursts of 100-150 every few hours, still", citedReadingIds = new[] { "r1" },
                }),
                ScriptedModel.Call(AgentTools.Remember, new
                {
                    entryId = $"mem-{recalled.Entry.Id:D}", kind = "trend", subject = "x", summary = "y", citedReadingIds = new[] { "r1" },
                })),
            Finish());

        var outcome = await Loop(model).RunAsync(Input(memory: [recalled]), TestContext.Current.CancellationToken);

        var results = ResultsSeenOn(model, 2);
        Assert.True(results[0].IsError);
        Assert.Contains("mem-", results[0].Content, StringComparison.Ordinal);
        Assert.False(results[1].IsError, results[1].Content);
        Assert.True(results[2].IsError);
        var kept = Assert.Single(outcome.Updated);
        Assert.Equal(recalled.Entry.Id, kept.Id);
        Assert.Equal(MemoryKind.Behaviour, kept.Kind);
        Assert.Equal(Now, kept.LastExamined);
        Assert.Equal("bursts of 100-150 every few hours, still", kept.Summary);
        Assert.Contains(AgentTools.Remember, AgentTools.Specs([]).Select(t => t.Name));
    }

    private static int GlobalRegistrations()
    {
        var field = typeof(SchemaRegistry).GetField("_registered", BindingFlags.NonPublic | BindingFlags.Instance);
        Assert.True(field is not null,
            "SchemaRegistry._registered is gone (a JsonSchema.Net upgrade?): find what now holds the global registrations");
        return Assert.IsAssignableFrom<ICollection>(field!.GetValue(SchemaRegistry.Global)).Count;
    }

    [Fact]
    public void ToolSchemasAreParsedOnce()
    {
        var good = ScriptedModel.Call(AgentTools.ReadPanel, new { panelId = "queue-depth", from = Iso(Now.AddHours(-1)), to = Iso(Now) });
        var bad = ScriptedModel.Call(AgentTools.Conclude, new { subject = "x", verdict = "maybe" });
        Assert.NotEmpty(AgentTools.Specs([]));   // warm: any one-time parse happens here
        _ = AgentTools.Bind(good);
        var before = GlobalRegistrations();

        for (var i = 0; i < 500; i++)
        {
            Assert.Null(AgentTools.Bind(good).Error);
            Assert.NotNull(AgentTools.Bind(bad).Error);
        }

        Assert.Equal(before, GlobalRegistrations());
    }
}
