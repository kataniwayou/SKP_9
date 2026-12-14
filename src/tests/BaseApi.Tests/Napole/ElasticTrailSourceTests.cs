using System.Net;
using System.Text;
using System.Text.Json;
using BaseProcessor.Core.Processing;
using Messaging.Contracts;
using Microsoft.Extensions.Options;
using Processor.Napole;
using Xunit;

namespace BaseApi.Tests.Napole;

public sealed class ElasticTrailSourceTests
{
    private static readonly TimeSpan Trail = TimeSpan.FromMinutes(10);

    private static readonly WatchedSection Section = new(
        NapoleProcessorTests.Watched, NapoleProcessorTests.FromStep, NapoleProcessorTests.ToStep);

    // The answer's shape: one row of totals (the statement counts in Elasticsearch, 2026-12-14, so a busy window has
    // no row limit; checked against the per-execution statement on 225 windows, 64,215 executions, 0 mismatches).
    private const string Columns = """
        [{"name":"selected","type":"long"},{"name":"reimported","type":"long"},{"name":"reachedExec","type":"long"},
         {"name":"onWay","type":"long"},{"name":"anyReached","type":"long"},{"name":"input","type":"long"},
         {"name":"output","type":"long"},{"name":"failed","type":"long"},{"name":"discarded","type":"long"}]
        """;

    private static string Answer(params string[] rows) => $$"""{"columns":{{Columns}},"values":[{{string.Join(",", rows)}}]}""";

    private static string Totals() => Answer("[2,0,1,1,1,2,2,1,0]");

    private static ElasticTrailSource Source(HttpMessageHandler handler, string baseUrl = "http://es.test")
        => new(new HttpClient(handler), Options.Create(new NapoleOptions { ElasticBaseUrl = baseUrl }));

    private static Task<SectionTally> Read(ElasticTrailSource source)
        => source.ReadAsync(Section, ReportBuilderTests.Window, Trail, TestContext.Current.CancellationToken);

    [Fact]
    public async Task ItPostsOneStatementWithTheSectionAsParams()
    {
        var handler = new ScriptedHandler(Totals());

        await Read(Source(handler));

        var request = Assert.Single(handler.Requests);
        Assert.Equal("/_query?allow_partial_results=false", request.Path);

        var body = JsonDocument.Parse(request.Body).RootElement;
        Assert.Equal(
            [$"workflow={NapoleProcessorTests.Watched}", "trailFrom=2026-11-08T10:30:00.000Z", "trailTo=2026-11-08T11:00:00.000Z",
             $"root={OutcomeTemplates.EntryCompleted}", $"advanced={OutcomeTemplates.Advanced}",
             $"branchEnds={OutcomeTemplates.BranchEnds}", $"advancedAnyway={OutcomeTemplates.AdvancedAnyway}",
             $"fromStep={NapoleProcessorTests.FromStep}", $"toStep={NapoleProcessorTests.ToStep}",
             "from=2026-11-08T10:40:00.000Z", "to=2026-11-08T10:50:00.000Z"],
            Params(body));

        var query = body.GetProperty("query").GetString()!;
        Assert.Contains("INLINE STATS", query, StringComparison.Ordinal);
        Assert.Contains("endCompleted", query, StringComparison.Ordinal);
        Assert.Contains("wayFailed", query, StringComparison.Ordinal);
        Assert.DoesNotContain("openBranches", query, StringComparison.Ordinal);
        Assert.DoesNotContain("toT", query, StringComparison.Ordinal);
        Assert.DoesNotContain("kafka-importer", query, StringComparison.Ordinal);
        Assert.DoesNotContain("Record", query, StringComparison.Ordinal);
        // counted in Elasticsearch: the last STATS has no BY, so one row comes back and no LIMIT can cut it
        Assert.DoesNotContain("LIMIT", query, StringComparison.Ordinal);
        Assert.DoesNotContain("BY", query[query.LastIndexOf("| STATS", StringComparison.Ordinal)..], StringComparison.Ordinal);
    }

    [Fact]
    public async Task TheStepOutcomeTemplatesTravelAsParams()
    {
        // The outcome is read by exact equality on the orchestrator's templates, so they come from the
        // contract constants and are never spliced into the statement as text.
        var handler = new ScriptedHandler(Totals());

        await Read(Source(handler));

        var query = JsonDocument.Parse(Assert.Single(handler.Requests).Body).RootElement.GetProperty("query").GetString()!;
        Assert.DoesNotContain("the entry step completed", query, StringComparison.Ordinal);
        Assert.DoesNotContain("advanced {SuccessorCount}", query, StringComparison.Ordinal);
        Assert.DoesNotContain("advancing", query, StringComparison.Ordinal);
        Assert.DoesNotContain("no successor accepts it", query, StringComparison.Ordinal);
    }

    [Fact]
    public async Task ItReadsTheTotalsBack()
    {
        // The good file reaches split-exporter on both branches; the bad extension fails at the fetcher.
        var tally = await Read(Source(new ScriptedHandler(Totals())));

        Assert.Equal(new SectionTally(Selected: 2, ReImported: 0, Reached: 1, EndedOnTheWay: 1, AnyReached: 1,
            Input: 2, Output: 2, Failed: 1, Discarded: 0), tally);
        Assert.Equal(0, tally.NoProvenEnd);
    }

    [Fact]
    public async Task ItReadsTheRowByColumnName()
    {
        const string shuffled = """
            [{"name":"discarded","type":"long"},{"name":"failed","type":"long"},{"name":"output","type":"long"},
             {"name":"input","type":"long"},{"name":"anyReached","type":"long"},{"name":"onWay","type":"long"},
             {"name":"reachedExec","type":"long"},{"name":"reimported","type":"long"},{"name":"selected","type":"long"}]
            """;
        var handler = new ScriptedHandler($$"""{"columns":{{shuffled}},"values":[[9,8,7,6,5,4,3,2,30]]}""");

        Assert.Equal(new SectionTally(Selected: 30, ReImported: 2, Reached: 3, EndedOnTheWay: 4, AnyReached: 5,
            Input: 6, Output: 7, Failed: 8, Discarded: 9), await Read(Source(handler)));
    }

    [Fact]
    public async Task NothingSelectedReadsAsZeros()
    {
        // STATS with no BY over no rows answers one row: COUNT 0 and every SUM null
        var handler = new ScriptedHandler(Answer("[0,null,null,null,null,null,null,null,null]"));

        Assert.Equal(new SectionTally(0, 0, 0, 0, 0, 0, 0, 0, 0), await Read(Source(handler)));
    }

    [Theory]
    [InlineData(0)]
    [InlineData(2)]
    public async Task AnAnswerWithoutExactlyOneRowFails(int rows)
    {
        var body = Answer([.. Enumerable.Repeat("[2,0,1,1,1,2,2,1,0]", rows)]);

        var ex = await Assert.ThrowsAsync<FailedException>(() => Read(Source(new ScriptedHandler(body))));

        Assert.Contains($"{rows} rows", ex.Message, StringComparison.Ordinal);
    }

    [Fact]
    public async Task APartialAnswerFails()
    {
        var body = Totals().Insert(1, "\"is_partial\":true,");

        await Assert.ThrowsAsync<FailedException>(() => Read(Source(new ScriptedHandler(body))));
    }

    [Fact]
    public async Task ANon2xxFails()
    {
        var handler = new ScriptedHandler("""{"error":"boom"}""") { Status = HttpStatusCode.InternalServerError };

        var ex = await Assert.ThrowsAsync<FailedException>(() => Read(Source(handler)));

        Assert.Contains("500", ex.Message, StringComparison.Ordinal);
    }

    [Fact]
    public async Task AnUnreachableClusterFails()
    {
        var handler = new ScriptedHandler { Throw = new HttpRequestException("connection refused") };

        await Assert.ThrowsAsync<FailedException>(() => Read(Source(handler)));
    }

    [Fact]
    public async Task ATimeoutFails()
    {
        var handler = new ScriptedHandler { Throw = new TaskCanceledException("timed out") };

        await Assert.ThrowsAsync<FailedException>(() => Read(Source(handler)));
    }

    [Fact]
    public async Task AMalformedBaseUrlFailsWhenRead()
    {
        var source = Source(new ScriptedHandler(Answer()), baseUrl: "not a url");

        await Assert.ThrowsAsync<FailedException>(() => Read(source));
    }

    private static string[] Params(JsonElement body)
        => [.. body.GetProperty("params").EnumerateArray()
            .SelectMany(p => p.EnumerateObject())
            .Select(p => $"{p.Name}={p.Value.GetString()}")];

    /// <summary>Answers the i-th request with the i-th body, recording every request.</summary>
    private sealed class ScriptedHandler(params string[] bodies) : HttpMessageHandler
    {
        internal List<(string Path, string Body)> Requests { get; } = [];

        internal HttpStatusCode Status { get; init; } = HttpStatusCode.OK;

        internal Exception? Throw { get; init; }

        protected override async Task<HttpResponseMessage> SendAsync(HttpRequestMessage request, CancellationToken ct)
        {
            if (Throw is not null)
            {
                throw Throw;
            }

            var index = Requests.Count;
            Requests.Add((
                request.RequestUri?.PathAndQuery ?? string.Empty,
                request.Content is null ? string.Empty : await request.Content.ReadAsStringAsync(ct)));

            Assert.True(index < bodies.Length, $"unexpected request #{index + 1}: only {bodies.Length} responses were scripted");
            return new HttpResponseMessage(Status) { Content = new StringContent(bodies[index], Encoding.UTF8, "application/json") };
        }
    }
}
