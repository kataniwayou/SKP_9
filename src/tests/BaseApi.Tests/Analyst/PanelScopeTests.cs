using System.Net;
using Microsoft.Extensions.Options;
using Processor.Analyst.Panels;
using Xunit;

namespace BaseApi.Tests.Analyst;

/// <summary>
/// A panel read is scoped to the target workflow's processors: the Prometheus source narrows an ops
/// query to them through the <c>processorId</c> label, and reads nothing when there are none.
/// </summary>
public sealed class PanelScopeTests
{
    private static readonly TimeRange Range = new(
        DateTimeOffset.FromUnixTimeSeconds(1790208000), DateTimeOffset.FromUnixTimeSeconds(1790211600));

    private static readonly Guid Workflow = Guid.Parse("1a56b3ca-2222-4f0a-9c2a-000000000002");

    private static PanelDefinition Def(string panelId) => PanelRegistry.All.Single(p => p.PanelId == panelId);

    [Fact]
    public async Task ProcessorsAreJoinedIntoTheRegex()
    {
        var first = Guid.Parse("aaaaaaaa-0000-4000-8000-000000000001");
        var second = Guid.Parse("bbbbbbbb-0000-4000-8000-000000000002");
        var handler = new CountingHandler();
        var source = Source(handler);

        await source.ReadAsync(Def("queue-wait"), new PanelScope(Workflow, [first, second], []), Range, CancellationToken.None);

        var query = Uri.UnescapeDataString(handler.LastUrl);
        Assert.Contains($"processorId=~\"{first:D}|{second:D}\"", query, StringComparison.Ordinal);
        Assert.DoesNotContain("{{PROCESSORS}}", query, StringComparison.Ordinal);
    }

    [Fact]
    public async Task TheStepIsSubstitutedWhereACounterPanelNeedsItsBucketWidth()
    {
        var handler = new CountingHandler();
        var source = Source(handler);
        var scope = new PanelScope(Workflow, [Guid.Parse("aaaaaaaa-0000-4000-8000-000000000001")], []);
        var step = PrometheusPanelSource.ComputeStep(Range).TotalSeconds;

        await source.ReadAsync(Def("not-acked"), scope, Range, CancellationToken.None);
        var notAcked = Uri.UnescapeDataString(handler.LastUrl);
        await source.ReadAsync(Def("restarts"), scope, Range, CancellationToken.None);
        var restarts = Uri.UnescapeDataString(handler.LastUrl);

        Assert.Contains($"increase(pipeline_messages_consumed_total", notAcked, StringComparison.Ordinal);
        Assert.Contains($"[{step}s])", notAcked, StringComparison.Ordinal);
        Assert.Contains($">= time() - {step})", restarts, StringComparison.Ordinal);
        Assert.DoesNotContain("{{STEP", notAcked + restarts, StringComparison.Ordinal);
    }

    [Fact]
    public async Task NoProcessorsSkipsWithoutCallingPrometheus()
    {
        var handler = new CountingHandler();
        var source = Source(handler);

        var reading = await source.ReadAsync(Def("queue-wait"), new PanelScope(Workflow, [], []), Range, CancellationToken.None);

        Assert.Equal(0, handler.Calls);
        Assert.False(reading.Trust.SeriesPresent);
        Assert.False(reading.Trust.WindowFullyCovered);
        Assert.False(reading.Trust.NoDataDistinguishable);
        Assert.Equal("{\"skipped\":\"no processors in scope\"}", reading.ValueJson);
    }

    [Fact]
    public async Task APanelWithoutThePlaceholderIsReadEvenWithNoProcessors()
    {
        var handler = new CountingHandler();
        var framework = new PanelDefinition("framework", "ops", "a framework-wide panel", PanelKind.Prometheus, "up");

        await Source(handler).ReadAsync(framework, new PanelScope(Workflow, [], []), Range, CancellationToken.None);

        Assert.Equal(1, handler.Calls);
    }

    [Fact]
    public void TheStepKeepsAnyRangeWithinFortyEightPoints()
    {
        foreach (var minutes in new[] { 1, 15, 60, 360, 43200 })
        {
            var range = new TimeRange(Range.To.AddMinutes(-minutes), Range.To);
            var points = (long)(range.To - range.From).TotalSeconds / (long)PrometheusPanelSource.ComputeStep(range).TotalSeconds + 1;
            Assert.True(points <= 48, $"{minutes} min -> {points} points");
        }
    }

    private static PrometheusPanelSource Source(CountingHandler handler) => new(
        new HttpClient(handler, disposeHandler: false),
        Options.Create(new PanelSourceOptions { PrometheusBaseUrl = "http://prometheus:9090" }));

    private sealed class CountingHandler : HttpMessageHandler
    {
        internal int Calls { get; private set; }

        internal string LastUrl { get; private set; } = string.Empty;

        protected override Task<HttpResponseMessage> SendAsync(HttpRequestMessage request, CancellationToken ct)
        {
            Calls++;
            LastUrl = request.RequestUri?.PathAndQuery ?? string.Empty;
            return Task.FromResult(new HttpResponseMessage(HttpStatusCode.OK)
            {
                Content = new StringContent("""{"status":"success","data":{"resultType":"matrix","result":[]}}"""),
            });
        }
    }
}
