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

    [Fact]
    public void TheOwnBranchIsTheSelfStepAndWhatOnlyItReaches()
    {
        var own = AnalystProcessor.OwnBranch(Graph(SelfExport), Self);

        Assert.Equal(new[] { Self, SelfExport }.Order(), own.Order());
    }

    [Fact]
    public void AStepAnotherEntryAlsoReachesIsNotExcluded()
    {
        var own = AnalystProcessor.OwnBranch(Graph(ChainExport), Self);

        Assert.Equal([Self], own);
    }

    [Fact]
    public void WatchingAnotherWorkflowExcludesNothing()
        => Assert.Empty(AnalystProcessor.OwnBranch(Graph(SelfExport), Guid.NewGuid()));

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
