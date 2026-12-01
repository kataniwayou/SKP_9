using System.Globalization;
using System.Net;
using System.Text;
using System.Text.Json;
using System.Text.Json.Serialization;
using Microsoft.Extensions.Logging;

namespace Processor.Analyst.Memory;

/// <summary>
/// The analyst's own memory in Elasticsearch, written directly (not via logs). Every failure other
/// than cancellation is caught and logged: memory must never fail a run.
/// <para>
/// Writes do not use <c>refresh=wait_for</c>: the next run starts minutes later, long past the 1 s
/// refresh interval, and the 409 re-read goes through the real-time GET API anyway.
/// </para>
/// </summary>
internal sealed class ElasticMemoryStore : IMemoryStore
{
    internal const string Index = "skp-analyst-memory";

    /// <summary>Open and Proven suspicions recalled: all of them, up to this many (Proven first).</summary>
    internal const int SuspicionLimit = 200;

    /// <summary>Leads recalled: live behaviours and trends, and projections not yet checked.</summary>
    internal const int LeadLimit = 50;

    private static readonly JsonSerializerOptions Json = new()
    {
        PropertyNamingPolicy = JsonNamingPolicy.CamelCase,
        PropertyNameCaseInsensitive = true,
        Converters = { new JsonStringEnumConverter() },
    };

    private const string Mapping = """
        {"mappings":{"properties":{
          "id":{"type":"keyword"},"kind":{"type":"keyword"},
          "targetWorkflowId":{"type":"keyword"},"monitorWorkflowId":{"type":"keyword"},
          "correlationId":{"type":"keyword"},"executionId":{"type":"keyword"},
          "firstSeen":{"type":"date"},"lastExamined":{"type":"date"},"dueAt":{"type":"date"},
          "state":{"type":"keyword"},"subject":{"type":"keyword","ignore_above":512},
          "summary":{"type":"text"},"whatWouldSettleIt":{"type":"text"},
          "evidenceSummaries":{"type":"text"},"runsOpen":{"type":"integer"},
          "projectionHit":{"type":"boolean"},"citesLeadId":{"type":"keyword"},
          "unverifiedNumbers":{"type":"keyword"}}}}
        """;

    private readonly HttpClient _http;
    private readonly ILogger<ElasticMemoryStore> _log;
    private readonly TimeProvider _clock;
    private readonly SemaphoreSlim _indexGate = new(1, 1);
    private volatile bool _indexReady;

    public ElasticMemoryStore(HttpClient http, ILogger<ElasticMemoryStore> log, TimeProvider? clock = null)
    {
        ArgumentNullException.ThrowIfNull(http);
        ArgumentNullException.ThrowIfNull(log);
        _http = http;
        _log = log;
        _clock = clock ?? TimeProvider.System;
    }

    public async Task<IReadOnlyList<Recalled>?> RecallAsync(Guid target, CancellationToken ct)
    {
        try
        {
            await EnsureIndexAsync(ct);
            var t = target.ToString("D");

            // Three queries, so no kind crowds another out: every Open/Proven suspicion (Proven first: a
            // Proven one never expires and must never be dropped), the leads, and the newest report.
            var suspicionQuery = """
                {"size":__N__,"seq_no_primary_term":true,"sort":[{"state":"desc"},{"lastExamined":"desc"}],
                 "query":{"bool":{"filter":[{"term":{"targetWorkflowId":"__T__"}},{"term":{"kind":"Suspicion"}},
                  {"terms":{"state":["Open","Proven"]}}]}}}
                """.Replace("__T__", t).Replace("__N__", SuspicionLimit.ToString(CultureInfo.InvariantCulture));
            var suspicions = await SearchAsync(suspicionQuery, ct);

            // Leads: behaviours and trends confirmed within their 72 h life, projections not yet checked.
            // Stale ones may stay in the index until retention prunes them; they are just not recalled.
            var since = (_clock.GetUtcNow() - MemoryLifecycle.BehaviourLife).UtcDateTime.ToString("O");
            var leadQuery = """
                {"size":__N__,"seq_no_primary_term":true,"sort":[{"lastExamined":"desc"}],
                 "query":{"bool":{"filter":[{"term":{"targetWorkflowId":"__T__"}}],
                  "should":[
                   {"bool":{"filter":[{"terms":{"kind":["Behaviour","Trend"]}},{"range":{"lastExamined":{"gte":"__S__"}}}]}},
                   {"bool":{"filter":[{"term":{"kind":"Projection"}}],"must_not":[{"exists":{"field":"projectionHit"}}]}}],
                  "minimum_should_match":1}}}
                """.Replace("__T__", t).Replace("__S__", since)
                .Replace("__N__", LeadLimit.ToString(CultureInfo.InvariantCulture));
            var leads = await SearchAsync(leadQuery, ct);

            var reportQuery = """
                {"size":1,"seq_no_primary_term":true,"sort":[{"lastExamined":"desc"}],
                 "query":{"bool":{"filter":[{"term":{"targetWorkflowId":"__T__"}},{"term":{"kind":"Report"}}]}}}
                """.Replace("__T__", t);
            var report = await SearchAsync(reportQuery, ct);

            return suspicions.Concat(leads).Concat(report).DistinctBy(r => r.Entry.Id)
                .OrderByDescending(r => r.Entry.LastExamined).ToList();
        }
        catch (OperationCanceledException) when (ct.IsCancellationRequested) { throw; }
        catch (Exception ex)
        {
            _log.LogWarning(ex, "Analyst memory is unreachable; running fresh.");
            return null;
        }
    }

    public async Task<IReadOnlyList<MemoryEntry>> RecentlyClosedAsync(Guid target, DateTimeOffset since, CancellationToken ct)
    {
        try
        {
            var query = """
                {"size":__N__,"seq_no_primary_term":true,"sort":[{"lastExamined":"desc"}],
                 "query":{"bool":{"filter":[{"term":{"targetWorkflowId":"__T__"}},{"term":{"kind":"Suspicion"}},
                  {"terms":{"state":["Expired","Disproved"]}},{"range":{"lastExamined":{"gte":"__S__"}}}]}}}
                """.Replace("__T__", target.ToString("D")).Replace("__S__", since.UtcDateTime.ToString("O"))
                .Replace("__N__", SuspicionLimit.ToString(CultureInfo.InvariantCulture));
            return [.. (await SearchAsync(query, ct)).Select(r => r.Entry)];
        }
        catch (OperationCanceledException) when (ct.IsCancellationRequested) { throw; }
        catch (Exception ex)
        {
            _log.LogWarning(ex, "recently closed suspicions could not be read; the reopen cooldown is skipped this run.");
            return [];
        }
    }

    private async Task<List<Recalled>> SearchAsync(string query, CancellationToken ct)
    {
        using var content = new StringContent(query, Encoding.UTF8, "application/json");
        using var resp = await _http.PostAsync($"/{Index}/_search", content, ct);
        var body = await resp.Content.ReadAsStringAsync(ct);
        resp.EnsureSuccessStatusCode();

        var result = new List<Recalled>();
        using var doc = JsonDocument.Parse(body);
        foreach (var hit in doc.RootElement.GetProperty("hits").GetProperty("hits").EnumerateArray())
        {
            var entry = hit.GetProperty("_source").Deserialize<MemoryEntry>(Json);
            if (entry is null) continue;
            result.Add(new Recalled(entry, hit.GetProperty("_seq_no").GetInt64(), hit.GetProperty("_primary_term").GetInt64()));
        }
        return result;
    }

    public async Task<bool> UpsertAsync(
        MemoryEntry entry, Recalled? previous, Func<MemoryEntry, MemoryEntry>? reapply, CancellationToken ct)
    {
        ArgumentNullException.ThrowIfNull(entry);
        try
        {
            await EnsureIndexAsync(ct);
            var first = await PutAsync(entry, previous?.SeqNo, previous?.PrimaryTerm, ct);
            if (first != HttpStatusCode.Conflict) return Succeeded(first, entry);

            // Another run changed it. Re-read, re-apply our intent to what is there now, once.
            var current = reapply is null ? null : await ReadAsync(entry.Id, ct);
            if (current is null || reapply is null)
            {
                _log.LogWarning("Analyst memory entry {Id} changed under us and cannot be re-applied; skipped.", entry.Id);
                return false;
            }

            var merged = reapply(current.Entry);
            var second = await PutAsync(merged, current.SeqNo, current.PrimaryTerm, ct);
            if (second == HttpStatusCode.Conflict)
            {
                _log.LogWarning("Analyst memory entry {Id} conflicted twice; skipped.", entry.Id);
                return false;
            }
            return Succeeded(second, merged);
        }
        catch (OperationCanceledException) when (ct.IsCancellationRequested) { throw; }
        catch (Exception ex)
        {
            _log.LogWarning(ex, "Analyst memory write for {Id} failed; skipped.", entry.Id);
            return false;
        }
    }

    private bool Succeeded(HttpStatusCode code, MemoryEntry entry)
    {
        if ((int)code is >= 200 and < 300) return true;
        // A create that finds the id already there is a conflict too, but without a re-apply it is just skipped.
        _log.LogWarning("Analyst memory write for {Id} returned {Status}; skipped.", entry.Id, (int)code);
        return false;
    }

    private async Task<HttpStatusCode> PutAsync(MemoryEntry entry, long? seqNo, long? primaryTerm, CancellationToken ct)
    {
        var id = entry.Id.ToString("D");
        var url = seqNo is { } s && primaryTerm is { } p
            ? $"/{Index}/_doc/{id}?if_seq_no={s}&if_primary_term={p}"
            : $"/{Index}/_doc/{id}?op_type=create";
        using var content = new StringContent(JsonSerializer.Serialize(entry, Json), Encoding.UTF8, "application/json");
        using var resp = await _http.PutAsync(url, content, ct);
        return resp.StatusCode;
    }

    private async Task<Recalled?> ReadAsync(Guid id, CancellationToken ct)
    {
        using var resp = await _http.GetAsync($"/{Index}/_doc/{id:D}", ct);
        if (!resp.IsSuccessStatusCode) return null;
        using var doc = JsonDocument.Parse(await resp.Content.ReadAsStringAsync(ct));
        var root = doc.RootElement;
        var entry = root.GetProperty("_source").Deserialize<MemoryEntry>(Json);
        return entry is null
            ? null
            : new Recalled(entry, root.GetProperty("_seq_no").GetInt64(), root.GetProperty("_primary_term").GetInt64());
    }

    /// <summary>Retention delete. Proven suspicions are kept until they are resolved: they never expire.</summary>
    public async Task PruneAsync(DateTimeOffset olderThan, CancellationToken ct)
    {
        try
        {
            await EnsureIndexAsync(ct);
            var cutoff = olderThan.UtcDateTime.ToString("O");
            var body = """{"query":{"bool":{"filter":[{"range":{"lastExamined":{"lt":"__C__"}}}],"must_not":[{"term":{"state":"Proven"}}]}}}""".Replace("__C__", cutoff);
            using var content = new StringContent(body, Encoding.UTF8, "application/json");
            using var resp = await _http.PostAsync($"/{Index}/_delete_by_query?conflicts=proceed", content, ct);
            if (!resp.IsSuccessStatusCode)
                _log.LogWarning("Analyst memory prune returned {Status}.", (int)resp.StatusCode);
        }
        catch (OperationCanceledException) when (ct.IsCancellationRequested) { throw; }
        catch (Exception ex)
        {
            _log.LogWarning(ex, "Analyst memory prune failed.");
        }
    }

    private async Task EnsureIndexAsync(CancellationToken ct)
    {
        if (_indexReady) return;
        await _indexGate.WaitAsync(ct);
        try
        {
            if (_indexReady) return;
            using var content = new StringContent(Mapping, Encoding.UTF8, "application/json");
            using var resp = await _http.PutAsync($"/{Index}", content, ct);
            if (!resp.IsSuccessStatusCode)
            {
                var body = await resp.Content.ReadAsStringAsync(ct);
                // Another replica won the race: fine.
                if (!body.Contains("resource_already_exists_exception", StringComparison.Ordinal))
                    throw new HttpRequestException($"creating {Index} returned {(int)resp.StatusCode}: {body}");
            }
            _indexReady = true;
        }
        finally
        {
            _indexGate.Release();
        }
    }
}
