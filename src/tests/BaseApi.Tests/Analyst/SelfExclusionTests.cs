using System.Text.Json;
using Messaging.Contracts;
using Processor.Analyst;
using Processor.Analyst.Graph;
using Processor.Analyst.Lineage;
using Processor.Analyst.Panels;
using Xunit;

namespace BaseApi.Tests.Analyst;

/// <summary>
/// The Analyst inside the workflow it watches (user ruling 2026-11-29): its own branch is left out of
/// every Elasticsearch read and out of the Prometheus processor list, so its quiet-run cancels never read
/// as the workflow's.
/// </summary>
public sealed class SelfExclusionTests
{
    private static readonly Guid W = Guid.Parse("8cfdbcdb-a7e0-4a7d-9b4d-e4120ccacf02");
    private static readonly Guid Importer = Guid.NewGuid(), Exporter = Guid.NewGuid(), Analyst = Guid.NewGuid();
    private static readonly Guid Entry = Guid.NewGuid(), ChainExport = Guid.NewGuid();
    private static readonly Guid Self = Guid.NewGuid(), SelfExport = Guid.NewGuid();

    private static StepL1 Step(Guid id, Guid processor, params Guid[] next) => new(id, 0, processor, "{}", [.. next]);

    private static RunningGraph Graph(Guid selfNext) => new(W, true, null, [Entry, Self],
        [Step(Entry, Importer, ChainExport), Step(ChainExport, Exporter), Step(Self, Analyst, selfNext), Step(SelfExport, Exporter)],
        new Dictionary<Guid, string>());

    private static readonly Guid AnalystV2 = Guid.NewGuid(), AnalystV3 = Guid.NewGuid();
    private static readonly Guid Other = Guid.NewGuid(), OtherExport = Guid.NewGuid();

    /// <summary>The chain, plus two Analyst steps on two versions of the processor, each with its own exporter step.</summary>
    private static RunningGraph TwoAnalysts() => new(W, true, null, [Entry, Self, Other],
        [Step(Entry, Importer, ChainExport), Step(ChainExport, Exporter),
         Step(Self, AnalystV2, SelfExport), Step(SelfExport, Exporter),
         Step(Other, AnalystV3, OtherExport), Step(OtherExport, Exporter)],
        new Dictionary<Guid, string>
        {
            [Importer] = "kafka-importer", [Exporter] = "kafka-exporter",
            [AnalystV2] = "analyst_2.0.0-8599-051933c1ae4b", [AnalystV3] = "analyst_3.0.0-1111-222233334444",
        });

    [Fact]
    public void EveryStepOfAnyAnalystVersionIsExcludedAndTheStepsAfterThemAreNot()
    {
        var own = AnalystProcessor.AnalystSteps(TwoAnalysts(), AnalystV2, Self);

        Assert.Equal(new[] { Self, Other }.Order(), own.Order());
    }

    [Fact]
    public void WithoutAProcessorIdTheSelfStepNamesTheProcessor()
        => Assert.Equal(new[] { Self, Other }.Order(), AnalystProcessor.AnalystSteps(TwoAnalysts(), Guid.Empty, Self).Order());

    [Fact]
    public void WatchingAnotherWorkflowExcludesNothing()
        => Assert.Empty(AnalystProcessor.AnalystSteps(Graph(SelfExport) with { Steps = [Step(Entry, Importer, ChainExport)] }, Guid.NewGuid(), Guid.NewGuid()));

    [Fact]
    public void TheGraphTheAnalystIsShownHasNoAnalystStep()
    {
        var graph = TwoAnalysts();
        var shown = AnalystProcessor.Visible(GraphBriefing.Of(graph), AnalystProcessor.AnalystSteps(graph, AnalystV2, Self)).Graph!;

        Assert.Equal([Entry], shown.EntryStepIds);
        Assert.DoesNotContain(shown.Steps, s => s.StepId == Self || s.StepId == Other);
        Assert.Contains(shown.Steps, s => s.StepId == SelfExport);
        Assert.All(shown.Steps, s => Assert.DoesNotContain(s.NextStepIds, n => n == Self || n == Other));
    }

    [Fact]
    public void EveryElasticPanelLeavesTheExcludedStepsOut()
    {
        var scope = new PanelScope(W, [], [], [Self, SelfExport]);
        foreach (var panel in PanelRegistry.All.Where(p => p.Query.Contains("{{WORKFLOW}}", StringComparison.Ordinal)))
        {
            var narrowed = ElasticPanelSource.ExcludeSteps(panel.Query, scope);

            Assert.Contains($"\"{Self:D}\", \"{SelfExport:D}\"", narrowed, StringComparison.Ordinal);
            if (panel.Kind == PanelKind.Elastic)
            {
                // Still JSON once the placeholders are filled.
                using var parsed = JsonDocument.Parse(Fill(narrowed));
            }
        }
    }

    private static string Fill(string q) => System.Text.RegularExpressions.Regex.Replace(q, @"{{[A-Z_]+}}", "1");

    [Fact]
    public void NoExclusionLeavesTheQueryAlone()
    {
        var panel = PanelRegistry.All.First(p => p.Query.Contains("{{WORKFLOW}}", StringComparison.Ordinal));

        Assert.Equal(panel.Query, ElasticPanelSource.ExcludeSteps(panel.Query, new PanelScope(W, [], [])));
    }

    [Fact]
    public void LineageQueriesKeepRecordsWithNoStepAndDropTheExcluded()
    {
        var q = ElasticLineageSource.Exclude([Self], "| WHERE attributes.WorkflowId == ?workflow AND x");

        Assert.Equal($"| WHERE attributes.WorkflowId == ?workflow AND (attributes.StepId IS NULL OR NOT attributes.StepId IN (\"{Self:D}\")) AND x", q);
    }
}
