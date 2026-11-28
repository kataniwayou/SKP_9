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
    private const int RecallLimit = 200;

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
          "projectionHit":{"type":"boolean"},"citesLeadId":{"type":"keyword"}}}}
        """;

    private readonly HttpClient _http;
    private readonly ILogger<ElasticMemoryStore> _log;
    private readonly SemaphoreSlim _indexGate = new(1, 1);
    private volatile bool _indexReady;

    public ElasticMemoryStore(HttpClient http, ILogger<ElasticMemoryStore> log)
    {
        ArgumentNullException.ThrowIfNull(http);
        ArgumentNullException.ThrowIfNull(log);
        _http = http;
        _log = log;
    }

    public async Task<IReadOnlyList<Recalled>?> RecallAsync(Guid target, CancellationToken ct)
    {
        try
        {
            await EnsureIndexAsync(ct);
            var t = target.ToString("D");
            var query = """
                {"size":200,"seq_no_primary_term":true,"sort":[{"lastExamined":"desc"}],
                 "query":{"bool":{"filter":[{"term":{"targetWorkflowId":"__T__"}}],
                  "should":[
                   {"bool":{"filter":[{"term":{"kind":"Suspicion"}},{"terms":{"state":["Open","Proven"]}}]}},
                   {"terms":{"kind":["Behaviour","Trend","Projection"]}}],
                  "minimum_should_match":1}}}
                """.Replace("__T__", t);
            var entries = await SearchAsync(query, ct);

            // The single newest report, fetched separately so it is never crowded out by the 200 cap.
            var reportQuery = """
                {"size":1,"seq_no_primary_term":true,"sort":[{"lastExamined":"desc"}],
                 "query":{"bool":{"filter":[{"term":{"targetWorkflowId":"__T__"}},{"term":{"kind":"Report"}}]}}}
                """.Replace("__T__", t);
            var report = await SearchAsync(reportQuery, ct);

            // At most 199 entries, then the report: the cap of 200 never crowds the report out.
            return entries.OrderByDescending(r => r.Entry.LastExamined).Take(RecallLimit - 1).Concat(report)
                .OrderByDescending(r => r.Entry.LastExamined).ToList();
        }
        catch (OperationCanceledException) when (ct.IsCancellationRequested) { throw; }
        catch (Exception ex)
        {
            _log.LogWarning(ex, "Analyst memory is unreachable; running fresh.");
            return null;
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
