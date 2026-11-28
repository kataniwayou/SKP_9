using System.Text.Json;
using Processor.Analyst.Panels;
using Xunit;

namespace BaseApi.Tests.Analyst;

public sealed class StepOutcomesByStepPanelTests
{
    private static readonly PanelDefinition Def = PanelRegistry.All.Single(p => p.PanelId == "step-outcomes-by-step");
    private static readonly TimeRange Range = new(new DateTimeOffset(2026, 11, 28, 0, 0, 0, TimeSpan.Zero), new DateTimeOffset(2026, 11, 28, 2, 0, 0, TimeSpan.Zero));

    private static string Step(string id, int f) =>
        "{\"key\":\"" + id + "\",\"doc_count\":" + f + ",\"by_result\":{\"buckets\":{\"Completed\":{\"doc_count\":0},\"Failed\":{\"doc_count\":" + f + "},\"Cancelled\":{\"doc_count\":0}}}}";

    private static string Bucket(string start, params string[] steps) =>
        "{\"key_as_string\":\"" + start + "\",\"doc_count\":1,\"by_step\":{\"buckets\":[" + string.Join(",", steps) + "]}}";

    [Fact]
    public void ParsesPerStepBucketsAndFillsGapsWithZeros()
    {
        var json = "{\"timed_out\":false,\"_shards\":{\"failed\":0},\"hits\":{\"total\":{\"value\":7}},\"aggregations\":{\"earliest\":{\"value\":" +
            Range.From.ToUnixTimeMilliseconds() + "},\"over_time\":{\"buckets\":[" +
            Bucket("2026-11-28T00:00:00.000Z", Step("a", 4)) + "," +
            Bucket("2026-11-28T01:00:00.000Z", Step("b", 3)) + "]}}}";
        var reading = ElasticPanelSource.Parse(Def, Range, json);
        Assert.True(reading.Trust.SeriesPresent);
        using var doc = JsonDocument.Parse(reading.ValueJson);
        var steps = doc.RootElement.GetProperty("steps");
        Assert.Equal(2, steps.GetArrayLength());
        var a = steps[0];
        Assert.Equal("a", a.GetProperty("stepId").GetString());
        Assert.Equal(4, a.GetProperty("buckets")[0].GetProperty("failed").GetInt64());
        Assert.Equal(0, a.GetProperty("buckets")[1].GetProperty("failed").GetInt64());
        Assert.Equal(3, steps[1].GetProperty("buckets")[1].GetProperty("failed").GetInt64());
    }

    [Fact]
    public void AnEmptyWorkflowIsNotTrusted()
    {
        var json = "{\"timed_out\":false,\"_shards\":{\"failed\":0},\"hits\":{\"total\":{\"value\":0}}}";
        Assert.False(ElasticPanelSource.Parse(Def, Range, json).Trust.SeriesPresent);
    }
}
