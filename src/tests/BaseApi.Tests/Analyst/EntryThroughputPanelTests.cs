using System.Net;
using System.Text;
using System.Text.Json;
using Microsoft.Extensions.Options;
using Processor.Analyst.Panels;
using Xunit;

namespace BaseApi.Tests.Analyst;

/// <summary>The entry-throughput panel: outcomes at the workflow's entry steps, bucketed over the range.</summary>
public sealed class EntryThroughputPanelTests
{
    private static readonly TimeRange Range = new(
        new DateTimeOffset(2026, 11, 28, 10, 0, 0, TimeSpan.Zero), new DateTimeOffset(2026, 11, 28, 11, 0, 0, TimeSpan.Zero));

    private static readonly Guid Workflow = Guid.Parse("8cfdbcdb-a7e0-4a7d-9b4d-e4120ccacf02");
    private static readonly Guid Entry1 = Guid.Parse("95225f8c-56b2-494b-a59d-d9b34fbde441");
    private static readonly Guid Entry2 = Guid.Parse("bbbbbbbb-0000-4000-8000-000000000002");

    private static PanelDefinition Def => PanelRegistry.All.Single(p => p.PanelId == "entry-throughput");

    private const string Response = """
        {"timed_out":false,"_shards":{"failed":0},"hits":{"total":{"value":9}},
         "aggregations":{"earliest":{"value":1795860000000.0},
           "entry":{"doc_count":4,"over_time":{"buckets":[
             {"key_as_string":"2026-11-28T10:00:00.000Z","key":1795860000000,"doc_count":3,"by_result":{"buckets":{"Completed":{"doc_count":2},"Failed":{"doc_count":1},"Cancelled":{"doc_count":0}}}},
             {"key_as_string":"2026-11-28T10:02:00.000Z","key":1795860120000,"doc_count":1,"by_result":{"buckets":{"Completed":{"doc_count":1},"Failed":{"doc_count":0},"Cancelled":{"doc_count":0}}}}]}}}}
        """;

    private sealed class Handler(string body) : HttpMessageHandler
    {
        internal int Calls { get; private set; }
        internal string Body { get; private set; } = string.Empty;

        protected override async Task<HttpResponseMessage> SendAsync(HttpRequestMessage request, CancellationToken ct)
        {
            Calls++;
            Body = request.Content is null ? string.Empty : await request.Content.ReadAsStringAsync(ct);
            return new HttpResponseMessage(HttpStatusCode.OK) { Content = new StringContent(body, Encoding.UTF8, "application/json") };
        }
    }

    private static ElasticPanelSource Source(Handler handler) => new(
        new HttpClient(handler, disposeHandler: false),
        Options.Create(new PanelSourceOptions { ElasticBaseUrl = "http://elasticsearch:9200" }));

    [Fact]
    public async Task TheEntryStepsAndTheBucketAreSubstitutedIntoTheQuery()
    {
        var handler = new Handler(Response);

        await Source(handler).ReadAsync(Def, new PanelScope(Workflow, [], [Entry1, Entry2]), Range, CancellationToken.None);

        using var body = JsonDocument.Parse(handler.Body);
        var text = handler.Body;
        Assert.DoesNotContain("{{", text, StringComparison.Ordinal);
        Assert.Contains($"\"{Entry1:D}\"", text, StringComparison.Ordinal);
        Assert.Contains($"\"{Entry2:D}\"", text, StringComparison.Ordinal);
        Assert.Contains(Workflow.ToString("D"), text, StringComparison.Ordinal);
        Assert.Contains("\"fixed_interval\": \"2m\"", text, StringComparison.Ordinal);
    }

    [Fact]
    public async Task NoEntryStepsSkipsWithoutCallingElasticsearch()
    {
        var handler = new Handler(Response);

        var reading = await Source(handler).ReadAsync(Def, new PanelScope(Workflow, [], []), Range, CancellationToken.None);

        Assert.Equal(0, handler.Calls);
        Assert.False(reading.Trust.SeriesPresent);
        Assert.False(reading.Trust.WindowFullyCovered);
        Assert.False(reading.Trust.NoDataDistinguishable);
        Assert.Equal("{\"skipped\":\"no entry steps in scope\"}", reading.ValueJson);
    }

    [Fact]
    public async Task TheReadingCarriesTheBucketsAndTheResultSplit()
    {
        var reading = await Source(new Handler(Response)).ReadAsync(Def, new PanelScope(Workflow, [], [Entry1]), Range, CancellationToken.None);

        using var value = JsonDocument.Parse(reading.ValueJson);
        Assert.Equal(9, value.RootElement.GetProperty("totalOutcomeRecords").GetInt64());
        Assert.Equal(4, value.RootElement.GetProperty("entryRecords").GetInt64());
        Assert.Equal("2 minutes", value.RootElement.GetProperty("bucket").GetString());
        var buckets = value.RootElement.GetProperty("buckets").EnumerateArray().ToList();
        Assert.Equal(2, buckets.Count);
        Assert.Equal(3, buckets[0].GetProperty("count").GetInt64());
        Assert.Equal(1, buckets[0].GetProperty("failed").GetInt64());
        Assert.True(reading.Trust.SeriesPresent);
        Assert.True(reading.Trust.NoDataDistinguishable);
    }

    [Fact]
    public async Task NothingReportedAtAllIsABlindSpot()
    {
        var empty = """{"timed_out":false,"_shards":{"failed":0},"hits":{"total":{"value":0}},"aggregations":{}}""";

        var reading = await Source(new Handler(empty)).ReadAsync(Def, new PanelScope(Workflow, [], [Entry1]), Range, CancellationToken.None);

        Assert.False(reading.Trust.SeriesPresent);
        Assert.Equal("{\"totalOutcomeRecords\":0}", reading.ValueJson);
    }
}
