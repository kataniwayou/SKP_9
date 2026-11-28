using System.Net;
using System.Text;
using Processor.Analyst.Lineage;
using Processor.Analyst.Panels;
using Xunit;

namespace BaseApi.Tests.Analyst;

public sealed class ElasticLineageSourceTests
{
    private static readonly Guid W = Guid.Parse("8cfdbcdb-a7e0-4a7d-9b4d-e4120ccacf02");
    private static readonly Guid Step = Guid.Parse("3825ced5-62b7-4eed-b7b8-9551f7e82752");
    private static readonly DateTimeOffset Now = new(2026, 11, 28, 12, 0, 0, TimeSpan.Zero);
    private static readonly TimeRange Range = new(Now.AddHours(-24), Now);

    private sealed class Sequenced(params string[] bodies) : HttpMessageHandler
    {
        internal List<string> Requests { get; } = [];

        protected override async Task<HttpResponseMessage> SendAsync(HttpRequestMessage request, CancellationToken ct)
        {
            var i = Requests.Count;
            Requests.Add(await request.Content!.ReadAsStringAsync(ct));
            Assert.True(i < bodies.Length, $"unexpected request #{i + 1}");
            return new HttpResponseMessage(HttpStatusCode.OK)
            {
                Content = new StringContent(bodies[i], Encoding.UTF8, "application/json"),
            };
        }
    }

    private sealed class Refusing : HttpMessageHandler
    {
        protected override Task<HttpResponseMessage> SendAsync(HttpRequestMessage request, CancellationToken ct)
            => throw new HttpRequestException("connection refused");
    }

    private sealed class Fixed(DateTimeOffset now) : TimeProvider
    {
        public override DateTimeOffset GetUtcNow() => now;
    }

    private static ElasticLineageSource Source(Sequenced h)
        => new(new HttpClient(h) { BaseAddress = new Uri("http://elasticsearch:9200") }, new Fixed(Now));

    private static string Table(string[] columns, params string[] rows)
    {
        var cols = string.Join(",", columns.Select(c => "{\"name\":\"" + c + "\",\"type\":\"keyword\"}"));
        return "{\"columns\":[" + cols + "],\"values\":[" + string.Join(",", rows) + "]}";
    }

    private static string Id(int n) => $"00000000-0000-4000-8000-{n:D12}";

    [Fact]
    public async Task UnfinishedCountsOnlyExecutionsOlderThanTheCutoff()
    {
        var h = new Sequenced(Table(["unfinished"], "[1]"));

        var n = await Source(h).UnfinishedAsync(W, Range, TimeSpan.FromMinutes(30), CancellationToken.None);

        Assert.Equal(1, n);
        // The cutoff is now - 30 min, and the statement keeps only entered <= cutoff with no end record.
        Assert.Contains("2026-11-28T11:30:00.000Z", h.Requests[0]);
        Assert.Contains("?cutoff AND ended == 0", h.Requests[0]);
    }

    [Fact]
    public async Task ReasonsAreNormalizedWithFirstSeen()
    {
        var a = Guid.NewGuid();
        var b = Guid.NewGuid();
        var h = new Sequenced(Table(["n", "firstAt", "reason"],
            $"[3,\"2026-11-28T02:00:00.000Z\",\"input failed its schema {a} — 3 errors\"]",
            $"[2,\"2026-11-28T01:00:00.000Z\",\"input failed its schema {b} — 7 errors\"]",
            "[1,\"2026-11-28T03:00:00.000Z\",\"skp-paths was not ready within 00:00:10\"]"));

        var result = await Source(h).ReasonsAsync(W, Range, CancellationToken.None);
        var rows = result.Reasons;

        Assert.False(result.Truncated);
        Assert.Equal(2, rows.Count);
        Assert.Equal(("input failed its schema # — # errors", DateTimeOffset.Parse("2026-11-28T01:00:00Z"), 5), rows[0]);
        Assert.Equal(("skp-paths was not ready within #:#:#", DateTimeOffset.Parse("2026-11-28T03:00:00Z"), 1), rows[1]);
    }

    [Fact]
    public void NormalizeStripsIdsAndNumbers()
    {
        Assert.Equal("input failed its schema # — # errors",
            ElasticLineageSource.Normalize("input failed its schema 85f9c137-e254-4e3e-acc6-63b7e6f5c3cc — 3 errors"));
    }

    [Fact]
    public async Task ConcentrationIsTheTopReasonsShare()
    {
        var count = Table(["executions"], "[4]");
        var rows = Table(["attributes.ExecutionId", "reason"],
            $"[\"{Id(1)}\",\"input failed its schema {Guid.NewGuid()}\"]",
            $"[\"{Id(2)}\",\"input failed its schema {Guid.NewGuid()}\"]",
            $"[\"{Id(3)}\",\"input failed its schema {Guid.NewGuid()}\"]",
            $"[\"{Id(4)}\",\"out of memory 12\"]");
        var steps = Table(["attributes.ExecutionId", "attributes.StepId", "outcome", "at"],
            $"[\"{Id(1)}\",\"{Step}\",\"Failed\",\"2026-11-28T02:00:00.000Z\"]",
            $"[\"{Id(1)}\",\"{Id(99)}\",\"Completed\",\"2026-11-28T01:59:00.000Z\"]");
        var h = new Sequenced(count, rows, steps);

        var s = await Source(h).TraceAsync(new LineageRequest(W, Step, "Failed", Range), CancellationToken.None);

        Assert.Equal(4, s.Executions);
        Assert.Equal(0, s.Capped);
        Assert.Equal(0.75, s.TopReasonShare);
        Assert.Equal(2, s.DistinctReasons);
        Assert.Equal(("input failed its schema #", 3), s.Reasons[0]);
        Assert.Equal(("out of memory #", 1), s.Reasons[1]);
        var trail = Assert.Single(s.Sample);
        Assert.Equal(Guid.Parse(Id(1)), trail.ExecutionId);
        Assert.Equal(Guid.Parse(Id(99)), trail.Steps[0].StepId); // ordered by time
        Assert.Contains(Id(1), h.Requests[2]);
    }

    [Fact]
    public async Task MoreThan200IsCappedAndCounted()
    {
        var rows = Table(["attributes.ExecutionId", "reason"], [.. Enumerable.Range(1, 200).Select(i => $"[\"{Id(i)}\",\"boom\"]")]);
        var h = new Sequenced(Table(["executions"], "[260]"), rows, Table(["attributes.ExecutionId", "attributes.StepId", "outcome", "at"]));

        var s = await Source(h).TraceAsync(new LineageRequest(W, Step, "Failed", Range), CancellationToken.None);

        Assert.Equal(260, s.Executions);
        Assert.Equal(60, s.Capped);
        Assert.Equal(1.0, s.TopReasonShare);
        Assert.True(s.Sample.Count <= 10);
    }

    [Fact]
    public async Task TransportFailureIsALineageUnavailable()
    {
        var src = new ElasticLineageSource(new HttpClient(new Refusing()) { BaseAddress = new Uri("http://elasticsearch:9200") });
        var ex = await Assert.ThrowsAsync<PanelUnavailableException>(
            () => src.TraceAsync(new LineageRequest(W, Step, "Failed", Range), CancellationToken.None));
        Assert.Equal("lineage", ex.PanelId);
    }

    [Fact]
    public async Task ReasonsReadTheMostFrequentFirstAndAFullPageIsTruncated()
    {
        var full = Table(["n", "firstAt", "reason"],
            [.. Enumerable.Range(1, ElasticLineageSource.ReasonRowLimit).Select(i => $"[{2000 - i},\"2026-11-28T02:00:00.000Z\",\"cause {Id(i)}\"]")]);
        var h = new Sequenced(full);

        var result = await Source(h).ReasonsAsync(W, Range, CancellationToken.None);

        Assert.True(result.Truncated);
        var query = h.Requests[0];
        Assert.True(query.IndexOf("SORT n DESC", StringComparison.Ordinal) is var sort && sort > 0
            && sort < query.IndexOf("LIMIT 1000", StringComparison.Ordinal), query);

        var partial = new Sequenced(Table(["n", "firstAt", "reason"], "[3,\"2026-11-28T02:00:00.000Z\",\"x\"]"));
        Assert.False((await Source(partial).ReasonsAsync(W, Range, CancellationToken.None)).Truncated);
    }
}
