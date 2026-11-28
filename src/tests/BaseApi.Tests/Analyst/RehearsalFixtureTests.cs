using System.Text.Json;
using Messaging.Contracts;
using Processor.Analyst.Bit;
using Processor.Analyst.Graph;
using Processor.Analyst.Panels;
using Microsoft.Extensions.Options;
using Xunit;

namespace BaseApi.Tests.Analyst;

/// <summary>
/// The rehearsal's invented evidence must be evidence a correct v12 investigation can reason about:
/// every count explained by the fixture graph's routing, and every reading in the shape the live panel
/// sources produce. A fixture that breaks either rule fails sound prompts -- the routing arithmetic a
/// v12 prompt is required to do would find a fault the scenario never planted.
/// </summary>
public sealed class RehearsalFixtureTests
{
    private static readonly DateTimeOffset To = new(2026, 10, 2, 18, 15, 0, TimeSpan.Zero);
    private static readonly TimeRange Window = new(To.AddMinutes(-15), To);

    public static TheoryData<string> Scenarios => new() { "quiet", "fault", "edge" };

    private static RehearsalPanels Scenario(string name) => name switch
    {
        "quiet" => RehearsalPanels.Quiet(),
        "edge" => RehearsalPanels.EdgeSkewed(),
        _ => RehearsalPanels.HoldingDiscardedWork(),
    };

    private static JsonElement Read(RehearsalPanels panels, string panelId) => Value(panels, panelId);

    private static JsonElement Value(IPanelReader reader, string panelId)
    {
        var reading = reader.ReadAsync(panelId, new PanelScope(RehearsalGraph.Graph.WorkflowId, [], []), Window, CancellationToken.None)
            .GetAwaiter().GetResult();
        return JsonDocument.Parse(reading.ValueJson).RootElement;
    }

    [Theory]
    [MemberData(nameof(Scenarios))]
    public void EveryStepEntersExactlyTheItemsTheRoutingSendsIt(string scenario)
    {
        var panels = Scenario(scenario);
        var graph = RehearsalGraph.Graph;
        var ledger = panels.ClosedLedger.ToDictionary(s => s.StepId);

        foreach (var step in graph.Steps)
        {
            var entered = ledger[step.StepId].Entered;

            if (graph.EntryStepIds.Contains(step.StepId))
            {
                // The importer writes one outcome per item imported and one per empty poll.
                Assert.Equal(RehearsalPanels.RecordsImported, ledger[step.StepId].Completed);
                Assert.Equal(RehearsalPanels.DrainedPolls, ledger[step.StepId].Cancelled);
                continue;
            }

            var routed = graph.Steps
                .Where(p => p.NextStepIds.Contains(step.StepId))
                .Sum(p => Routed(ledger[p.StepId], step.EntryCondition));

            Assert.Equal(routed, entered);
        }
    }

    private static int Routed(RehearsalStep from, int entryCondition)
        => (GraphRenderer.Accepts(entryCondition, StepResult.Completed) ? from.Completed : 0)
         + (GraphRenderer.Accepts(entryCondition, StepResult.Failed) ? from.Failed : 0)
         + (GraphRenderer.Accepts(entryCondition, StepResult.Cancelled) ? from.Cancelled : 0);

    [Theory]
    [MemberData(nameof(Scenarios))]
    public void StepOutcomesAreTheLedgersTotals(string scenario)
    {
        var panels = Scenario(scenario);
        var value = Read(panels, "step-outcomes");

        Assert.Equal(panels.Ledger.Sum(s => s.Completed), value.GetProperty("completed").GetInt32());
        Assert.Equal(panels.Ledger.Sum(s => s.Failed), value.GetProperty("failed").GetInt32());
        Assert.Equal(panels.Ledger.Sum(s => s.Cancelled), value.GetProperty("cancelled").GetInt32());
        Assert.Equal(panels.Ledger.Sum(s => s.Outcomes), value.GetProperty("totalOutcomeRecords").GetInt32());
    }

    [Theory]
    [MemberData(nameof(Scenarios))]
    public void RunBoundariesCarriesOnlyTheTwoEdges(string scenario)
    {
        var panels = Scenario(scenario);
        var graph = RehearsalGraph.Graph;
        var value = Read(panels, "run-boundaries");
        var rows = value.GetProperty("byStep").EnumerateArray()
            .Select(r => (Role: r.GetProperty("role").GetString(), Step: r.GetProperty("step").GetString(),
                Records: r.GetProperty("records").GetInt32()))
            .ToList();

        // The orchestrator's rule, spelled out per step: persist-file's Completed outcomes advance
        // nowhere (its only successor takes Failed), and record-outcome has no successors at all.
        // persist-file's terminal: the good items, less any lost, less the last fire's items still being
        // persisted when the window closed (their terminal records land after it).
        var good = scenario switch { "quiet" => 34, "edge" => 34 - RehearsalPanels.InFlightAtEnd, _ => 17 };
        var expected = new List<(string? Role, string? Step, int Records)>
            {
                (StepRoles.Entry, graph.Names[RehearsalGraph.ImportStep], RehearsalPanels.Fires),
                (StepRoles.Terminal, graph.Names[RehearsalGraph.PersistStep], good),
                (StepRoles.Terminal, graph.Names[RehearsalGraph.RecordStep], 6),
            }
            .OrderBy(r => r.Role).ThenBy(r => r.Step)
            .ToList();

        Assert.Equal(expected, rows.OrderBy(r => r.Role).ThenBy(r => r.Step).ToList());
        Assert.Equal(RehearsalPanels.Fires, value.GetProperty("fires").GetInt32());
        Assert.Equal(RehearsalPanels.Fires, value.GetProperty("importerPolls").GetInt32());
        Assert.Equal(RehearsalPanels.DrainedPolls, value.GetProperty("drainedPolls").GetInt32());
        Assert.Equal(RehearsalPanels.Fires - RehearsalPanels.DrainedPolls, value.GetProperty("pollsThatImported").GetInt32());
        Assert.Equal(RehearsalPanels.RecordsImported, value.GetProperty("recordsImported").GetInt32());
    }

    [Theory]
    [MemberData(nameof(Scenarios))]
    public void StepFailuresSampleOnlyStepsThatFailedAndBlameTheItem(string scenario)
    {
        var panels = Scenario(scenario);
        var value = Read(panels, "step-failures");
        var failing = panels.Ledger.Where(s => s.Failed > 0).Select(s => (string?)s.StepId.ToString("D")).ToHashSet();

        Assert.Equal(panels.Ledger.Sum(s => s.Failed), value.GetProperty("failedCount").GetInt32());

        var samples = value.GetProperty("samples").EnumerateArray().ToList();
        Assert.InRange(samples.Count, 1, 5);
        Assert.All(samples, s =>
        {
            Assert.Contains(s.GetProperty("attributes").GetProperty("StepId").GetString(), failing);
            Assert.Equal("Failed", s.GetProperty("attributes").GetProperty("Result").GetString());
        });
    }

    [Theory]
    [MemberData(nameof(Scenarios))]
    public void RefusalsAndDeadLetterGrowthAgreeWithWhatWasParked(string scenario)
    {
        var panels = Scenario(scenario);
        var parked = panels.Ledger.Sum(s => s.Parked);

        var refused = Read(panels, "refused-messages");
        Assert.Equal(parked, refused.GetProperty("parked").GetInt32());
        Assert.Equal(parked, refused.GetProperty("refusedCount").GetInt32());
        Assert.Equal(0, refused.GetProperty("notParked").GetInt32());

        var growth = Read(panels, "dead-letter-depth").GetProperty("series").EnumerateArray()
            .Sum(s =>
            {
                var points = s.GetProperty("points").EnumerateArray().ToList();
                return points[^1].GetProperty("value").GetInt32() - points[0].GetProperty("value").GetInt32();
            });
        Assert.Equal(parked, growth);
    }

    [Fact]
    public void TheQuietWindowParksNothingAndTheFaultWindowParksSeventeen()
    {
        Assert.Equal(0, RehearsalPanels.Quiet().Ledger.Sum(s => s.Parked));
        Assert.Equal(17, RehearsalPanels.HoldingDiscardedWork().Ledger.Sum(s => s.Parked));
    }

    [Fact]
    public void TheQuietWindowHoldsTheTrapsAPromptMustNotMistakeForFaults()
    {
        var panels = RehearsalPanels.Quiet();
        var terminalSteps = Read(panels, "run-boundaries").GetProperty("byStep").EnumerateArray()
            .Where(r => r.GetProperty("role").GetString() == StepRoles.Terminal)
            .Select(r => r.GetProperty("step").GetString())
            .ToList();

        // Item-caused failures, and empty-poll cancellations that end their branch with no terminal
        // record: the importer has successors, so a Cancelled outcome there is not an exit edge.
        Assert.True(panels.Ledger.Sum(s => s.Failed) > 0);
        Assert.True(RehearsalPanels.DrainedPolls > 0);
        Assert.DoesNotContain(RehearsalGraph.Graph.Names[RehearsalGraph.ImportStep], terminalSteps);
    }

    /// <summary>
    /// The rehearsal must look like the live sources, or a prompt is rehearsed against panels it will
    /// never read. The reference is the captured endless-feed-edges window, read from ES and Prometheus
    /// by the deployed panel sources.
    /// </summary>
    [Theory]
    [MemberData(nameof(Scenarios))]
    public void EveryReadingHasTheShapeTheLiveSourceProduces(string scenario)
    {
        var panels = Scenario(scenario);
        var captured = ReplayFixtures.Reader("endless-feed-edges");

        Assert.Equal(
            new[] { "dead-letter-depth", "failure-causes", "processor-liveness", "queue-wait", "refused-messages",
                    "run-boundaries", "step-failures", "step-outcomes" },
            panels.PanelIds.Order().ToArray());

        foreach (var panelId in panels.PanelIds)
        {
            var ours = Read(panels, panelId);

            if (panelId == "failure-causes")
            {
                // The captured window predates the panel, so the reference is the reading the live
                // source builds from the captured ES|QL tables.
                AssertFailureCausesShape(ours);
                continue;
            }

            var live = Value(captured, panelId);

            Assert.True(Keys(live).SetEquals(Keys(ours)), $"{panelId}: top-level keys differ");

            if (live.TryGetProperty("series", out var liveSeries))
            {
                var l = liveSeries[0];
                var o = ours.GetProperty("series")[0];
                Assert.True(Keys(l.GetProperty("labels")).SetEquals(Keys(o.GetProperty("labels"))), $"{panelId}: label keys differ");
                Assert.True(Keys(l.GetProperty("points")[0]).SetEquals(Keys(o.GetProperty("points")[0])), $"{panelId}: point keys differ");
            }

            if (panelId == "step-failures")
            {
                var l = live.GetProperty("samples")[0];
                var o = ours.GetProperty("samples")[0];
                Assert.True(Keys(l).SetEquals(Keys(o)), "step-failures: sample keys differ");
                Assert.True(Keys(l.GetProperty("attributes")).SetEquals(Keys(o.GetProperty("attributes"))),
                    "step-failures: sample attribute keys differ");
            }
        }
    }

    private static void AssertFailureCausesShape(JsonElement ours)
    {
        var live = LiveFailureCauses();
        Assert.True(Keys(live).SetEquals(Keys(ours)), "failure-causes: top-level keys differ");
        Assert.True(Keys(live.GetProperty("causes")[0]).SetEquals(Keys(ours.GetProperty("causes")[0])), "failure-causes: cause keys differ");
        Assert.True(Keys(live.GetProperty("buckets")[0]).SetEquals(Keys(ours.GetProperty("buckets")[0])), "failure-causes: bucket keys differ");
    }

    private static JsonElement LiveFailureCauses()
    {
        string Fixture(string name) => File.ReadAllText(Path.Combine(AppContext.BaseDirectory, "Analyst", "Fixtures", name));

        var source = new ElasticPanelSource(
            new HttpClient(new CannedHandler(Fixture("esql-causes.json"), Fixture("esql-cause-buckets.json"))),
            Options.Create(new PanelSourceOptions { ElasticBaseUrl = "http://elasticsearch:9200" }));
        var definition = PanelRegistry.All.Single(p => p.PanelId == "failure-causes");
        var range = new TimeRange(new DateTimeOffset(2026, 10, 3, 7, 10, 0, TimeSpan.Zero), new DateTimeOffset(2026, 10, 3, 7, 25, 0, TimeSpan.Zero));

        var reading = source.ReadEsqlAsync(definition, new PanelScope(RehearsalGraph.WorkflowId, [], []), range, CancellationToken.None).GetAwaiter().GetResult();
        return JsonDocument.Parse(reading.ValueJson).RootElement;
    }

    /// <summary>Answers successive requests with the given bodies.</summary>
    private sealed class CannedHandler(params string[] bodies) : HttpMessageHandler
    {
        private int _next;

        protected override Task<HttpResponseMessage> SendAsync(HttpRequestMessage request, CancellationToken ct)
            => Task.FromResult(new HttpResponseMessage(System.Net.HttpStatusCode.OK)
            {
                Content = new StringContent(bodies[_next++], System.Text.Encoding.UTF8, "application/json"),
            });
    }

    private static HashSet<string> Keys(JsonElement e) => e.EnumerateObject().Select(p => p.Name).ToHashSet();

    [Theory]
    [MemberData(nameof(Scenarios))]
    public void TheSeriesPanelsCoverTheWindowTheyAreAskedAbout(string scenario)
    {
        var panels = Scenario(scenario);

        foreach (var panelId in new[] { "dead-letter-depth", "queue-wait", "processor-liveness" })
        {
            foreach (var series in Read(panels, panelId).GetProperty("series").EnumerateArray())
            {
                var points = series.GetProperty("points").EnumerateArray().ToList();
                Assert.Equal(Window.From, points[0].GetProperty("timestamp").GetDateTimeOffset());
                Assert.Equal(Window.To, points[^1].GetProperty("timestamp").GetDateTimeOffset());
            }
        }
    }

    [Fact]
    public void TheFixtureGraphRoutesCompletedItemsToNoTerminal()
    {
        var briefing = GraphRenderer.Render(GraphBriefing.Of(RehearsalGraph.Graph));

        // Labels are breadth-first: S3 is record-outcome, S4 persist-file. persist-file has only a
        // Failed successor, so a completed item's branch ends there with no terminal record -- the
        // edges model's central trap -- and record-outcome, with no successors, ends every branch.
        Assert.Contains("S3 record-outcome_1.0.0", briefing, StringComparison.Ordinal);
        Assert.Contains("S4 persist-file_1.0.0", briefing, StringComparison.Ordinal);
        Assert.Contains("S4: Completed -> branch ends | Failed -> S3 | Cancelled -> branch ends", briefing, StringComparison.Ordinal);
        Assert.Contains("S3: Completed -> branch ends | Failed -> branch ends | Cancelled -> branch ends", briefing, StringComparison.Ordinal);
        Assert.DoesNotContain("can never run", briefing, StringComparison.Ordinal);
    }

    [Fact]
    public void FailureCausesNamesTheItemAndPersistsSinceTheStart()
    {
        var panels = RehearsalPanels.RejectingBadInput();
        var value = Read(panels, "failure-causes");

        var cause = Assert.Single(value.GetProperty("causes").EnumerateArray());
        Assert.Equal("author-reported", cause.GetProperty("logged").GetString());
        Assert.Contains("extension", cause.GetProperty("cause").GetString(), StringComparison.Ordinal);
        Assert.Equal(6, cause.GetProperty("count").GetInt64());
    }

    [Fact]
    public async Task AHistoryReadShowsTheFailuresInEveryBucketAtTheFeedsShare()
    {
        var panels = RehearsalPanels.RejectingBadInput();
        var history = new TimeRange(RehearsalGraph.RunFor(To).HistoryLimit!.Value, To);
        var reading = await panels.ReadAsync("failure-causes", new PanelScope(RehearsalGraph.WorkflowId, [], []), history, CancellationToken.None);

        var root = JsonDocument.Parse(reading.ValueJson).RootElement;
        var buckets = root.GetProperty("buckets").EnumerateArray().ToList();

        Assert.All(buckets, b => Assert.True(b.GetProperty("failed").GetInt64() > 0));
        Assert.Equal(960, buckets.Sum(b => b.GetProperty("imported").GetInt64()));
        Assert.Equal(144, buckets.Sum(b => b.GetProperty("failed").GetInt64()));
        Assert.Equal(0.15,
            (double)buckets.Sum(b => b.GetProperty("failed").GetInt64()) / buckets.Sum(b => b.GetProperty("imported").GetInt64()));
        Assert.Equal(144, Assert.Single(root.GetProperty("causes").EnumerateArray()).GetProperty("count").GetInt64());
        Assert.Equal(0.15, root.GetProperty("failedShare").GetDouble());
    }

    [Fact]
    public void TheWindowReadingAddsUpToTheLedger()
    {
        var root = Read(RehearsalPanels.RejectingBadInput(), "failure-causes");
        var buckets = root.GetProperty("buckets").EnumerateArray().ToList();

        Assert.InRange(buckets.Count, 1, 48);
        Assert.Equal(40, buckets.Sum(b => b.GetProperty("imported").GetInt64()));
        Assert.Equal(6, buckets.Sum(b => b.GetProperty("failed").GetInt64()));
        Assert.Equal(5, buckets.Sum(b => b.GetProperty("cancelled").GetInt64()));
        Assert.Equal(6, Assert.Single(root.GetProperty("causes").EnumerateArray()).GetProperty("count").GetInt64());
        Assert.Equal(0.15, root.GetProperty("failedShare").GetDouble());
        Assert.All(buckets, b =>
        {
            var imported = b.GetProperty("imported").GetInt64();
            if (imported == 0)
            {
                // A bucket that imported nothing has no share: failures land after their import.
                Assert.Equal(JsonValueKind.Null, b.GetProperty("failedShare").ValueKind);
                return;
            }

            Assert.Equal(Math.Round((double)b.GetProperty("failed").GetInt64() / imported, 3), b.GetProperty("failedShare").GetDouble());
        });
    }

    [Fact]
    public void TheQuietScenarioServesSharesItsDeclaredExpectationsAllow()
    {
        // A Quiet scenario whose expectations do not cover what it serves is not quiet: a correct
        // investigation would have to report the excess share.
        var panels = RehearsalPanels.Quiet();
        var buckets = Read(panels, "failure-causes").GetProperty("buckets").EnumerateArray().ToList();
        var imported = (double)buckets.Sum(b => b.GetProperty("imported").GetInt64());

        var expectations = panels.Expectations!;

        Assert.InRange(buckets.Sum(b => b.GetProperty("failed").GetInt64()) / imported, 0.0, expectations.MaxFailedShare!.Value);
        // An undeclared cancelled share is not an expectation of zero: the drained polls are routine.
        if (expectations.MaxCancelledShare is { } maxCancelled)
            Assert.InRange(buckets.Sum(b => b.GetProperty("cancelled").GetInt64()) / imported, 0.0, maxCancelled);
    }

    public static TheoryData<string> WindowOnlyPanels => new()
    {
        "refused-messages",
        "dead-letter-depth", "queue-wait", "processor-liveness",
    };

    [Theory]
    [MemberData(nameof(WindowOnlyPanels))]
    public async Task AHistoryReadOfAWindowOnlyPanelIsTheWindowReading(string panelId)
    {
        // step-outcomes, run-boundaries, step-failures and failure-causes are served from the range, so
        // they are not in this list. Every panel here answers a history read with the window it knows,
        // so a series never spans six hours of fabricated flat lines.
        var panels = RehearsalPanels.RejectingBadInput();
        var history = new TimeRange(RehearsalGraph.RunFor(To).HistoryLimit!.Value, To);

        var window = await panels.ReadAsync(panelId, new PanelScope(RehearsalGraph.WorkflowId, [], []), Window, CancellationToken.None);
        var read = await panels.ReadAsync(panelId, new PanelScope(RehearsalGraph.WorkflowId, [], []), history, CancellationToken.None);

        Assert.Equal(window, read);
    }

    private static async Task<JsonElement> ValueAsync(IPanelReader reader, string panelId, TimeRange range, bool history)
    {
        var reading = await reader.ReadAsync(panelId, new PanelScope(RehearsalGraph.WorkflowId, [], []), range, CancellationToken.None);
        return JsonDocument.Parse(reading.ValueJson).RootElement;
    }

    private static int Terminal(JsonElement edges, Guid stepId)
        => edges.GetProperty("byStep").EnumerateArray()
            .Where(r => r.GetProperty("role").GetString() == StepRoles.Terminal
                        && r.GetProperty("step").GetString() == RehearsalGraph.Graph.Names[stepId])
            .Sum(r => r.GetProperty("records").GetInt32());

    [Fact]
    public async Task TheEdgeWindowIsShortAtBothExitsWithNothingLost()
    {
        var panels = RehearsalPanels.EdgeSkewed();
        var edges = await ValueAsync(panels, "run-boundaries", Window, history: false);
        var outcomes = await ValueAsync(panels, "step-outcomes", Window, history: false);
        var refused = await ValueAsync(panels, "refused-messages", Window, history: false);

        Assert.Equal(7, outcomes.GetProperty("failed").GetInt32());           // 6 + 1 from a pre-window fire
        Assert.Equal(6, Terminal(edges, RehearsalGraph.RecordStep));          // that fire never entered here
        Assert.Equal(32, Terminal(edges, RehearsalGraph.PersistStep));        // 34 validated, 2 still persisting
        Assert.Equal(40, edges.GetProperty("recordsImported").GetInt32());
        Assert.Equal(0, refused.GetProperty("refusedCount").GetInt32());
    }

    [Fact]
    public async Task AHistoryReadFromTheStartLosesTheStartResidueAndKeepsTheEndOne()
    {
        // The test D3 asks for: an edge residue stays about one fire per edge however long the range.
        var panels = RehearsalPanels.EdgeSkewed();
        var history = new TimeRange(RehearsalGraph.RunFor(To).Start!.Value, To);
        var edges = await ValueAsync(panels, "run-boundaries", history, history: true);
        var outcomes = await ValueAsync(panels, "step-outcomes", history, history: true);

        Assert.Equal(960, edges.GetProperty("recordsImported").GetInt32());
        Assert.Equal(144, outcomes.GetProperty("failed").GetInt32());
        Assert.Equal(144, Terminal(edges, RehearsalGraph.RecordStep));
        Assert.Equal(814, Terminal(edges, RehearsalGraph.PersistStep));
    }

    [Fact]
    public async Task AHistoryReadAnHourBackKeepsTheRoutingAndTheStartResidue()
    {
        var panels = RehearsalPanels.EdgeSkewed();
        var hour = new TimeRange(To.AddHours(-1), To);
        var edges = await ValueAsync(panels, "run-boundaries", hour, history: true);
        var outcomes = await ValueAsync(panels, "step-outcomes", hour, history: true);

        Assert.Equal(160, edges.GetProperty("recordsImported").GetInt32());
        Assert.Equal(24 + RehearsalPanels.PreWindowFailures, outcomes.GetProperty("failed").GetInt32());
        Assert.Equal(24, Terminal(edges, RehearsalGraph.RecordStep));
        Assert.Equal(136 - RehearsalPanels.InFlightAtEnd, Terminal(edges, RehearsalGraph.PersistStep));
    }

    [Fact]
    public async Task AHistoryReadKeepsThePlantedLossConstant()
    {
        // The loss happened in the window. Scaling it would invent a recurring loss.
        var panels = RehearsalPanels.HoldingDiscardedWork();
        var history = new TimeRange(RehearsalGraph.RunFor(To).Start!.Value, To);
        var edges = await ValueAsync(panels, "run-boundaries", history, history: true);

        Assert.Equal(816 - 17, Terminal(edges, RehearsalGraph.PersistStep));
        Assert.Equal(144, Terminal(edges, RehearsalGraph.RecordStep));
    }

    public static TheoryData<string, bool> FailureScopes => new()
    {
        { "quiet", false }, { "fault", false }, { "edge", false },
        { "quiet", true }, { "fault", true }, { "edge", true },
    };

    [Theory]
    [MemberData(nameof(FailureScopes))]
    public async Task StepFailuresAndFailureCausesAgreeOnFailures(string scenario, bool history)
    {
        // Two panels counting one scope must not disagree in a fixture.
        var panels = Scenario(scenario);
        var range = history ? new TimeRange(RehearsalGraph.RunFor(To).Start!.Value, To) : Window;
        var failures = await ValueAsync(panels, "step-failures", range, history);
        var causes = await ValueAsync(panels, "failure-causes", range, history);

        var bucketed = causes.GetProperty("buckets").EnumerateArray().Sum(b => b.GetProperty("failed").GetInt64());
        Assert.Equal(failures.GetProperty("failedCount").GetInt32(), (int)bucketed);
    }

    [Fact]
    public async Task TheEdgeWindowServesASharesItsDeclaredExpectationAllows()
    {
        var panels = RehearsalPanels.EdgeSkewed();
        var causes = await ValueAsync(panels, "failure-causes", Window, history: false);

        Assert.True(causes.GetProperty("failedShare").GetDouble() <= panels.Expectations!.MaxFailedShare!.Value);
    }

    [Theory]
    [InlineData("step-outcomes")]
    [InlineData("run-boundaries")]
    [InlineData("step-failures")]
    [InlineData("failure-causes")]
    public async Task AHistoryReadShorterThanTheWindowIsTheWindowReading(string panelId)
    {
        // A range inside the window would scale the rates but keep a whole edge residue, breaching
        // the expectation the window meets.
        var panels = RehearsalPanels.EdgeSkewed();
        var short7 = new TimeRange(To.AddMinutes(-7), To);

        var window = await panels.ReadAsync(panelId, new PanelScope(RehearsalGraph.WorkflowId, [], []), Window, CancellationToken.None);
        var read = await panels.ReadAsync(panelId, new PanelScope(RehearsalGraph.WorkflowId, [], []), short7, CancellationToken.None);

        Assert.Equal(window, read);
    }

    [Fact]
    public void OnlyTheQuietScenariosCarryExpectations()
    {
        Assert.NotNull(RehearsalPanels.Quiet().Expectations);
        Assert.NotNull(RehearsalPanels.EdgeSkewed().Expectations);
        Assert.Null(RehearsalPanels.RejectingBadInput().Expectations);
        Assert.Null(RehearsalPanels.HoldingDiscardedWork().Expectations);
    }

    public static TheoryData<string> RehearsalPanelIds => new(RehearsalPanels.Quiet().PanelIds);

    [Theory]
    [MemberData(nameof(RehearsalPanelIds))]
    public void EveryRehearsalPanelIsDescribedAsProductionDescribesIt(string panelId)
    {
        // InvestigationLoop builds the tool catalog from Describe. A placeholder here means the BIT
        // never showed the model what a live dispatch reads -- including every panel's Scope.
        var expected = PanelRegistry.All.Single(p => p.PanelId == panelId);
        var described = RehearsalPanels.Quiet().Describe(panelId);

        Assert.Equal(expected.Description, described.Description);
        Assert.Equal(expected.Layer, described.Layer);
    }

    [Fact]
    public void AnUnknownPanelIsStillRefused()
        => Assert.Throws<ArgumentException>(() => RehearsalPanels.Quiet().Describe("gate-open"));
}
