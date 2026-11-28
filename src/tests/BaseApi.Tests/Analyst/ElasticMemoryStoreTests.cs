using System.Net;
using System.Text;
using System.Text.Json;
using System.Text.Json.Serialization;
using Microsoft.Extensions.Logging.Abstractions;
using Microsoft.Extensions.Time.Testing;
using Processor.Analyst.Memory;
using Xunit;

namespace BaseApi.Tests.Analyst;

public sealed class ElasticMemoryStoreTests
{
    private static readonly Guid Target = Guid.Parse("8cfdbcdb-a7e0-4a7d-9b4d-e4120ccacf02");
    private static readonly DateTimeOffset Now = new(2026, 11, 28, 12, 0, 0, TimeSpan.Zero);

    private static readonly JsonSerializerOptions Json = new()
    {
        PropertyNamingPolicy = JsonNamingPolicy.CamelCase,
        Converters = { new JsonStringEnumConverter() },
    };

    private sealed record Seen(HttpMethod Method, string Url, string Body);

    private sealed class Routed(Func<Seen, (HttpStatusCode, string)> route) : HttpMessageHandler
    {
        internal List<Seen> Requests { get; } = [];

        protected override async Task<HttpResponseMessage> SendAsync(HttpRequestMessage request, CancellationToken ct)
        {
            var body = request.Content is null ? "" : await request.Content.ReadAsStringAsync(ct);
            var seen = new Seen(request.Method, request.RequestUri!.PathAndQuery, body);
            Requests.Add(seen);
            var (code, text) = route(seen);
            return new HttpResponseMessage(code) { Content = new StringContent(text, Encoding.UTF8, "application/json") };
        }
    }

    private sealed class Refusing : HttpMessageHandler
    {
        protected override Task<HttpResponseMessage> SendAsync(HttpRequestMessage request, CancellationToken ct)
            => throw new HttpRequestException("connection refused");
    }

    private static ElasticMemoryStore Store(HttpMessageHandler h)
        => new(new HttpClient(h) { BaseAddress = new Uri("http://elasticsearch:9200") }, NullLogger<ElasticMemoryStore>.Instance,
            new FakeTimeProvider(Now));

    private static MemoryEntry Entry(string subject = "s") => new(
        Guid.NewGuid(), MemoryKind.Suspicion, Target, Guid.NewGuid(), Guid.NewGuid(), Guid.NewGuid(),
        Now, Now, SuspicionState.Open, subject, "summary", "check x", ["r1"], 1, null, null, null);

    private static string Source(string subject) => JsonSerializer.Serialize(Entry(subject), Json);

    private static string GetDoc(long seq, long term, string subject)
        => "{\"_seq_no\":" + seq + ",\"_primary_term\":" + term + ",\"found\":true,\"_source\":" + Source(subject) + "}";

    [Fact]
    public async Task AnUnreachableIndexRecallsNull()
    {
        var recalled = await Store(new Refusing()).RecallAsync(Target, CancellationToken.None);
        Assert.Null(recalled);
    }

    [Fact]
    public async Task RecallReadsSeqNoAndPrimaryTermAndFiltersByTarget()
    {
        var hit = "{\"_seq_no\":5,\"_primary_term\":2,\"_source\":" + Source("a") + "}";
        var h = new Routed(s => s.Url.Contains("_search") && !s.Body.Contains("\"Report\"")
            ? (HttpStatusCode.OK, "{\"hits\":{\"hits\":[" + hit + "]}}")
            : (HttpStatusCode.OK, "{\"hits\":{\"hits\":[]}}"));

        var recalled = await Store(h).RecallAsync(Target, CancellationToken.None);

        var r = Assert.Single(recalled!);
        Assert.Equal(5, r.SeqNo);
        Assert.Equal(2, r.PrimaryTerm);
        Assert.Equal("a", r.Entry.Subject);
        var search = h.Requests.First(x => x.Url.Contains("_search"));
        Assert.Contains("seq_no_primary_term", search.Body);
        Assert.Contains(Target.ToString("D"), search.Body);
    }

    [Fact]
    public async Task ANewEntryUsesOpTypeCreate()
    {
        var h = new Routed(_ => (HttpStatusCode.Created, "{}"));
        var e = Entry();

        var ok = await Store(h).UpsertAsync(e, null, null, CancellationToken.None);

        Assert.True(ok);
        var put = h.Requests.Single(x => x.Url.Contains("_doc"));
        Assert.Contains("?op_type=create", put.Url);
        Assert.Contains(e.Id.ToString("D"), put.Url);
        Assert.Contains("\"kind\":\"Suspicion\"", put.Body);
    }

    [Fact]
    public async Task AnUpdateSendsSeqNoAndPrimaryTerm()
    {
        var h = new Routed(_ => (HttpStatusCode.OK, "{}"));
        var e = Entry();

        var ok = await Store(h).UpsertAsync(e, new Recalled(e, 7, 1), null, CancellationToken.None);

        Assert.True(ok);
        Assert.Contains("if_seq_no=7&if_primary_term=1", h.Requests.Single(x => x.Url.Contains("_doc")).Url);
    }

    [Fact]
    public async Task AConflictReReadsAndReappliesOnce()
    {
        var puts = 0;
        var h = new Routed(s =>
        {
            if (s.Method == HttpMethod.Put && s.Url.Contains("_doc"))
                return ++puts == 1 ? (HttpStatusCode.Conflict, "{}") : (HttpStatusCode.OK, "{}");
            if (s.Method == HttpMethod.Get) return (HttpStatusCode.OK, GetDoc(8, 1, "theirs"));
            return (HttpStatusCode.OK, "{}");
        });
        var e = Entry("mine");
        var calls = 0;
        MemoryEntry? seenByReapply = null;

        var ok = await Store(h).UpsertAsync(e, new Recalled(e, 7, 1), cur =>
        {
            calls++;
            seenByReapply = cur;
            return cur with { RunsOpen = cur.RunsOpen + 1 };
        }, CancellationToken.None);

        Assert.True(ok);
        Assert.Equal(1, calls);
        Assert.Equal("theirs", seenByReapply!.Subject);
        var second = h.Requests.Last(x => x.Method == HttpMethod.Put && x.Url.Contains("_doc"));
        Assert.Contains("if_seq_no=8&if_primary_term=1", second.Url);
    }

    [Fact]
    public async Task ASecondConflictGivesUpWithoutThrowing()
    {
        var h = new Routed(s => s.Method == HttpMethod.Get
            ? (HttpStatusCode.OK, GetDoc(8, 1, "theirs"))
            : s.Url.Contains("_doc") ? (HttpStatusCode.Conflict, "{}") : (HttpStatusCode.OK, "{}"));
        var e = Entry();
        var calls = 0;

        var ok = await Store(h).UpsertAsync(e, new Recalled(e, 7, 1), cur => { calls++; return cur; }, CancellationToken.None);

        Assert.False(ok);
        Assert.Equal(1, calls);
        Assert.Equal(2, h.Requests.Count(x => x.Method == HttpMethod.Put && x.Url.Contains("_doc")));
    }

    [Fact]
    public async Task UpsertOnAnUnreachableIndexReturnsFalse()
    {
        var e = Entry();
        Assert.False(await Store(new Refusing()).UpsertAsync(e, null, null, CancellationToken.None));
    }

    [Fact]
    public async Task PruneDeletesByQueryOlderThan30Days()
    {
        var h = new Routed(_ => (HttpStatusCode.OK, "{}"));
        var cutoff = Now.AddDays(-30);

        await Store(h).PruneAsync(cutoff, CancellationToken.None);

        var del = h.Requests.Single(x => x.Url.Contains("_delete_by_query"));
        Assert.Equal(HttpMethod.Post, del.Method);
        Assert.Contains("\"range\"", del.Body);
        Assert.Contains("lastExamined", del.Body);
        Assert.Contains("2026-10-29", del.Body);
    }

    [Fact]
    public async Task TheIndexIsCreatedOnceAndAnExistingOneIsTolerated()
    {
        var h = new Routed(s => s.Method == HttpMethod.Put && s.Url == "/skp-analyst-memory"
            ? (HttpStatusCode.BadRequest, "{\"error\":{\"type\":\"resource_already_exists_exception\"}}")
            : (HttpStatusCode.OK, "{}"));
        var store = Store(h);
        var e = Entry();

        Assert.True(await store.UpsertAsync(e, new Recalled(e, 1, 1), null, CancellationToken.None));
        Assert.True(await store.UpsertAsync(e, new Recalled(e, 2, 1), null, CancellationToken.None));

        Assert.Single(h.Requests, x => x.Url == "/skp-analyst-memory");
    }

    [Fact]
    public async Task PruneKeepsProvenSuspicions()
    {
        var h = new Routed(_ => (HttpStatusCode.OK, "{}"));

        await Store(h).PruneAsync(Now.AddDays(-30), CancellationToken.None);

        var del = h.Requests.Single(x => x.Url.Contains("_delete_by_query"));
        Assert.Contains("\"must_not\":[{\"term\":{\"state\":\"Proven\"}}]", del.Body);
    }

    [Fact]
    public async Task RecallAsksOnlyForOpenAndProvenSuspicionsUpTo200()
    {
        var h = new Routed(_ => (HttpStatusCode.OK, "{\"hits\":{\"hits\":[]}}"));

        await Store(h).RecallAsync(Target, CancellationToken.None);

        var main = h.Requests.First(x => x.Url.Contains("_search"));
        Assert.Contains("\"size\":200", main.Body);
        Assert.Contains("\"state\":[\"Open\",\"Proven\"]", main.Body);
        Assert.DoesNotContain("Resolved", main.Body);
        Assert.DoesNotContain("Disproved", main.Body);
        Assert.DoesNotContain("Expired", main.Body);
    }

    [Fact]
    public async Task ProvenSuspicionsLeadsAndTheReportAreRecalledSeparatelySoNoneIsCrowdedOut()
    {
        static string Hit(MemoryEntry e) => "{\"_seq_no\":1,\"_primary_term\":1,\"_source\":" + JsonSerializer.Serialize(e, Json) + "}";
        static string Hits(IEnumerable<MemoryEntry> es) => "{\"hits\":{\"hits\":[" + string.Join(",", es.Select(Hit)) + "]}}";

        // 200 Proven suspicions, all OLDER than 50 fresh behaviours: one capped query would drop them.
        var proven = Enumerable.Range(1, 200)
            .Select(i => Entry("p") with { Id = Guid.NewGuid(), State = SuspicionState.Proven, LastExamined = Now.AddDays(-5).AddMinutes(-i) })
            .ToArray();
        var behaviours = Enumerable.Range(1, 50)
            .Select(i => Entry("b") with { Id = Guid.NewGuid(), Kind = MemoryKind.Behaviour, State = null, LastExamined = Now.AddMinutes(-i) })
            .ToArray();
        var report = Entry("report") with { Kind = MemoryKind.Report, State = null, LastExamined = Now.AddDays(-9) };
        var h = new Routed(s =>
            !s.Url.Contains("_search") ? (HttpStatusCode.OK, "{}")
            : s.Body.Contains("\"Report\"") ? (HttpStatusCode.OK, Hits([report]))
            : s.Body.Contains("\"Suspicion\"") ? (HttpStatusCode.OK, Hits(proven))
            : (HttpStatusCode.OK, Hits(behaviours)));

        var recalled = await Store(h).RecallAsync(Target, CancellationToken.None);

        Assert.Equal(251, recalled!.Count);
        Assert.Equal(200, recalled.Count(r => r.Entry.State == SuspicionState.Proven));
        Assert.Contains(recalled, r => r.Entry.Kind == MemoryKind.Report);
        Assert.Equal(3, h.Requests.Count(x => x.Url.Contains("_search")));
    }

    [Fact]
    public async Task LeadsAreLiveBehavioursAndTrendsAndUncheckedProjectionsUpTo50()
    {
        var h = new Routed(_ => (HttpStatusCode.OK, "{\"hits\":{\"hits\":[]}}"));

        await Store(h).RecallAsync(Target, CancellationToken.None);

        var searches = h.Requests.Where(x => x.Url.Contains("_search")).ToList();
        var suspicions = searches.Single(x => x.Body.Contains("\"Suspicion\""));
        Assert.Contains("\"size\":200", suspicions.Body);
        Assert.Contains("{\"state\":\"desc\"}", suspicions.Body);   // Proven sorts before Open
        var leads = searches.Single(x => x.Body.Contains("\"Behaviour\""));
        Assert.Contains("\"size\":50", leads.Body);
        Assert.Contains("\"Trend\"", leads.Body);
        Assert.Contains($"\"gte\":\"{Now.AddHours(-72).UtcDateTime:O}\"", leads.Body);
        Assert.Contains("\"must_not\":[{\"exists\":{\"field\":\"projectionHit\"}}]", leads.Body);
        Assert.DoesNotContain("\"Suspicion\"", leads.Body);
    }

    [Fact]
    public async Task AConflictOnCreateReReadsReappliesAndUpdatesConditionally()
    {
        var puts = 0;
        var h = new Routed(s =>
        {
            if (s.Method == HttpMethod.Put && s.Url.Contains("_doc"))
                return ++puts == 1 ? (HttpStatusCode.Conflict, "{}") : (HttpStatusCode.OK, "{}");
            if (s.Method == HttpMethod.Get) return (HttpStatusCode.OK, GetDoc(3, 1, "theirs"));
            return (HttpStatusCode.OK, "{}");
        });
        var calls = 0;

        var ok = await Store(h).UpsertAsync(Entry("mine"), null, cur => { calls++; return cur; }, CancellationToken.None);

        Assert.True(ok);
        Assert.Equal(1, calls);
        var puts2 = h.Requests.Where(x => x.Method == HttpMethod.Put && x.Url.Contains("_doc")).ToList();
        Assert.Contains("op_type=create", puts2[0].Url);
        Assert.Contains("if_seq_no=3&if_primary_term=1", puts2[1].Url);
    }
}
