using System.Globalization;
using System.Text;
using System.Text.Json;
using System.Text.RegularExpressions;
using Messaging.Contracts;
using Processor.Analyst.Panels;

namespace Processor.Analyst.Lineage;

internal sealed record LineageRequest(Guid WorkflowId, Guid StepId, string Result, TimeRange Range);

internal sealed record ExecutionTrail(Guid ExecutionId, IReadOnlyList<(Guid StepId, string Result, DateTimeOffset At)> Steps);

/// <summary>
/// <c>Executions</c> is every failing execution found; <c>Capped</c> those beyond <see cref="ElasticLineageSource.Cap"/>
/// that were not traced. Share and reasons are computed over the traced ones.
/// </summary>
/// <summary>
/// The failure reasons of a window, most frequent first. <c>Truncated</c>: the query hit its row limit,
/// so the list is not complete (a rare cause may be missing, a "first seen" may be late).
/// </summary>
internal sealed record LineageReasons(IReadOnlyList<(string Reason, DateTimeOffset FirstSeen, int Count)> Reasons, bool Truncated);

internal sealed record LineageSummary(
    int Executions, int Capped, double TopReasonShare, int DistinctReasons,
    IReadOnlyList<(string Reason, int Count)> Reasons, IReadOnlyList<ExecutionTrail> Sample);

/// <summary>
/// The lineage reads: the trace the agent loop calls, and the two the processor's seeding pass makes
/// (rules #4 and #5). Behind a seam so the loop and the processor are testable without Elasticsearch.
/// Each throws <see cref="PanelUnavailableException"/> when Elasticsearch cannot be read.
/// </summary>
internal interface ILineageSource
{
    Task<LineageSummary> TraceAsync(LineageRequest r, CancellationToken ct);

    /// <inheritdoc cref="ElasticLineageSource.UnfinishedAsync"/>
    Task<int> UnfinishedAsync(Guid workflowId, TimeRange range, TimeSpan olderThan, CancellationToken ct, IReadOnlyList<Guid>? excludedSteps = null);

    /// <inheritdoc cref="ElasticLineageSource.ReasonsAsync"/>
    Task<LineageReasons> ReasonsAsync(Guid workflowId, TimeRange range, CancellationToken ct, IReadOnlyList<Guid>? excludedSteps = null);
}

/// <summary>
/// Which executions failed, and whether they failed for one reason or many: the evidence that tells
/// noise from a real failure. ES|QL against <c>/_query</c>, in the style of Napole's trail source.
/// <para>
/// A reason is the processor record's <c>Reason</c> attribute (author-reported failures) or else its
/// <c>exception.message</c>, else the body text (schema failures); ids and numbers are normalized away
/// so "the same reason" survives a different schema id or count. "An input" is one execution.
/// </para>
/// </summary>
internal sealed partial class ElasticLineageSource(HttpClient http, TimeProvider? clock = null) : ILineageSource
{
    internal const int Cap = 200;
    internal const int SampleSize = 10;

    /// <summary>Raw (pre-normalization) reason groups read at most; exactly this many means truncated.</summary>
    internal const int ReasonRowLimit = 1000;
    private const int RowLimit = 10_000;
    private const string Source = "lineage";
    private const string Path = "/_query?allow_partial_results=false";
    private const string Index = PanelRegistry.ElasticIndex;

    private readonly TimeProvider _clock = clock ?? TimeProvider.System;

    // Processor-side records of the workflow carrying a result; the orchestrator writes its own.
    private const string ProcessorScope = """
        | WHERE attributes.WorkflowId == ?workflow AND resource.attributes.service.name != "orchestrator"
          AND attributes.ExecutionId IS NOT NULL AND @timestamp >= ?from AND @timestamp < ?to
        """;

    private const string ReasonOf =
        "| EVAL reason = COALESCE(TO_STRING(attributes.Reason), TO_STRING(`exception.message`), TO_STRING(body.text), \"<none>\")";

    public async Task<LineageSummary> TraceAsync(LineageRequest r, CancellationToken ct)
    {
        ArgumentNullException.ThrowIfNull(r);

        var scope = $"""
            FROM {Index}
            {ProcessorScope} AND attributes.StepId == ?step AND attributes.Result == ?result
            """;
        var args = new (string, string)[]
        {
            ("workflow", r.WorkflowId.ToString("D")), ("step", r.StepId.ToString("D")), ("result", r.Result),
            ("from", Iso(r.Range.From)), ("to", Iso(r.Range.To)),
        };

        var total = (int)Long(Single(await QueryAsync($"{scope}\n| STATS executions = COUNT_DISTINCT(attributes.ExecutionId)", ct, args)), "executions");
        if (total == 0)
        {
            return new LineageSummary(0, 0, 0, 0, [], []);
        }

        var rows = await QueryAsync(
            $"{scope}\n{ReasonOf}\n| STATS reason = MAX(reason), at = MIN(@timestamp) BY attributes.ExecutionId\n| SORT at DESC\n| LIMIT {Cap}",
            ct, args);

        var executions = rows.Select(row => (Id: Guid.Parse(Text(row, "attributes.ExecutionId")), Reason: Normalize(Text(row, "reason")))).ToList();
        var reasons = executions.GroupBy(e => e.Reason, StringComparer.Ordinal)
            .Select(g => (Reason: g.Key, Count: g.Count()))
            .OrderByDescending(g => g.Count).ThenBy(g => g.Reason, StringComparer.Ordinal)
            .ToList();
        var top = reasons.Count == 0 ? 0 : (double)reasons[0].Count / executions.Count;

        var sample = await TrailsAsync(r, [.. executions.Take(SampleSize).Select(e => e.Id)], ct);

        return new LineageSummary(Math.Max(total, executions.Count), Math.Max(0, total - executions.Count), top, reasons.Count, reasons, sample);
    }

    /// <summary>The orchestrator's step records of the given executions, one trail each, steps in time order.</summary>
    private async Task<IReadOnlyList<ExecutionTrail>> TrailsAsync(LineageRequest r, IReadOnlyList<Guid> ids, CancellationToken ct)
    {
        if (ids.Count == 0)
        {
            return [];
        }

        // Guid.ToString("D") is hex and dashes: nothing to escape in an inline list.
        var list = string.Join(", ", ids.Select(i => $"\"{i:D}\""));
        var rows = await QueryAsync($$"""
            FROM {{Index}}
            | WHERE attributes.WorkflowId == ?workflow AND resource.attributes.service.name == "orchestrator"
              AND attributes.ExecutionId IN ({{list}}) AND attributes.StepId IS NOT NULL AND @timestamp >= ?from
            | EVAL fmt = TO_STRING(`attributes.{OriginalFormat}`)
            | WHERE fmt == ?branchEnds OR fmt == ?advanced OR fmt == ?advancedAnyway
            | EVAL res = CASE(fmt == ?branchEnds OR fmt == ?advancedAnyway, attributes.Result, null)
            | STATS res = MAX(res), at = MIN(@timestamp) BY attributes.ExecutionId, attributes.StepId
            | EVAL outcome = COALESCE(res, "Completed")
            | KEEP attributes.ExecutionId, attributes.StepId, outcome, at
            | SORT at ASC
            | LIMIT {{RowLimit - 1}}
            """, ct,
            ("workflow", r.WorkflowId.ToString("D")), ("from", Iso(r.Range.From.AddHours(-24))),
            ("branchEnds", OutcomeTemplates.BranchEnds), ("advanced", OutcomeTemplates.Advanced),
            ("advancedAnyway", OutcomeTemplates.AdvancedAnyway));

        var byExecution = rows
            .Select(row => (Execution: Guid.Parse(Text(row, "attributes.ExecutionId")), Step: Guid.Parse(Text(row, "attributes.StepId")),
                Result: Text(row, "outcome"), At: Date(row, "at")))
            .GroupBy(s => s.Execution)
            .ToDictionary(g => g.Key, g => g.OrderBy(s => s.At).Select(s => (s.Step, s.Result, s.At)).ToList());

        return [.. ids.Where(byExecution.ContainsKey).Select(i => new ExecutionTrail(i, byExecution[i]))];
    }

    /// <summary>
    /// Executions that entered in <paramref name="range"/>, did so more than <paramref name="olderThan"/> ago and
    /// have no end-of-branch record: they are still running or were lost.
    /// </summary>
    public async Task<int> UnfinishedAsync(Guid workflowId, TimeRange range, TimeSpan olderThan, CancellationToken ct, IReadOnlyList<Guid>? excludedSteps = null)
    {
        var rows = await QueryAsync(Exclude(excludedSteps, $$"""
            FROM {{Index}}
            | WHERE attributes.WorkflowId == ?workflow AND resource.attributes.service.name == "orchestrator"
              AND attributes.ExecutionId IS NOT NULL AND @timestamp >= ?from
            | EVAL fmt = TO_STRING(`attributes.{OriginalFormat}`)
            | WHERE fmt == ?root OR fmt == ?branchEnds
            | STATS entered = MIN(CASE(fmt == ?root, @timestamp, null)),
                    ended = SUM(CASE(fmt == ?branchEnds, 1, 0)) BY attributes.ExecutionId
            | WHERE entered IS NOT NULL AND entered >= ?from AND entered < ?to AND entered <= ?cutoff AND ended == 0
            | STATS unfinished = COUNT(*)
            """), ct,
            ("workflow", workflowId.ToString("D")), ("from", Iso(range.From)), ("to", Iso(range.To)),
            ("cutoff", Iso(_clock.GetUtcNow() - olderThan)),
            ("root", OutcomeTemplates.EntryCompleted), ("branchEnds", OutcomeTemplates.BranchEnds));

        return (int)Long(Single(rows), "unfinished");
    }

    /// <summary>
    /// Normalized failure reasons of the workflow in the window, most frequent first, with when each first
    /// appeared. The most frequent <see cref="ReasonRowLimit"/> raw groups are read; hitting the limit marks
    /// the result truncated.
    /// </summary>
    public async Task<LineageReasons> ReasonsAsync(Guid workflowId, TimeRange range, CancellationToken ct, IReadOnlyList<Guid>? excludedSteps = null)
    {
        var rows = await QueryAsync(Exclude(excludedSteps, $"""
            FROM {Index}
            {ProcessorScope} AND attributes.Result IN ("Failed", "Cancelled")
            {ReasonOf}
            | STATS n = COUNT(*), firstAt = MIN(@timestamp) BY reason
            | SORT n DESC
            | LIMIT {ReasonRowLimit}
            """), ct,
            ("workflow", workflowId.ToString("D")), ("from", Iso(range.From)), ("to", Iso(range.To)));

        return new LineageReasons([.. rows
            .Select(row => (Reason: Normalize(Text(row, "reason")), At: Date(row, "firstAt"), N: (int)Long(row, "n")))
            .GroupBy(x => x.Reason, StringComparer.Ordinal)
            .Select(g => (Reason: g.Key, FirstSeen: g.Min(x => x.At), Count: g.Sum(x => x.N)))
            .OrderByDescending(x => x.Count).ThenBy(x => x.Reason, StringComparer.Ordinal)], rows.Count >= ReasonRowLimit);
    }

    /// <summary>Ids first (so a different id is the same reason), then every digit run.</summary>
    internal static string Normalize(string reason)
    {
        ArgumentNullException.ThrowIfNull(reason);
        return DigitRun().Replace(GuidText().Replace(reason, "#"), "#").Trim();
    }

    [GeneratedRegex("[0-9a-fA-F]{8}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{12}")]
    private static partial Regex GuidText();

    [GeneratedRegex("[0-9]+")]
    private static partial Regex DigitRun();

    private static string Iso(DateTimeOffset t)
        => t.UtcDateTime.ToString("yyyy-MM-dd'T'HH:mm:ss.fff'Z'", CultureInfo.InvariantCulture);

    /// <summary>Leaves the excluded steps' records out of a workflow-scoped query (a record with no StepId is kept).</summary>
    internal static string Exclude(IReadOnlyList<Guid>? excludedSteps, string query)
    {
        if (excludedSteps is not { Count: > 0 })
        {
            return query;
        }

        var list = string.Join(", ", excludedSteps.Select(i => $"\"{i:D}\""));
        return query.Replace("attributes.WorkflowId == ?workflow",
            $"attributes.WorkflowId == ?workflow AND (attributes.StepId IS NULL OR NOT attributes.StepId IN ({list}))",
            StringComparison.Ordinal);
    }

    private async Task<IReadOnlyList<IReadOnlyDictionary<string, JsonElement>>> QueryAsync(
        string query, CancellationToken ct, params (string Name, string Value)[] parameters)
    {
        var body = JsonSerializer.Serialize(new
        {
            query,
            @params = parameters.Select(p => new Dictionary<string, string> { [p.Name] = p.Value }),
        });
        using var request = new HttpRequestMessage(HttpMethod.Post, Path)
        {
            Content = new StringContent(body, Encoding.UTF8, "application/json"),
        };

        HttpResponseMessage response;
        try
        {
            response = await http.SendAsync(request, ct).ConfigureAwait(false);
        }
        catch (HttpRequestException ex)
        {
            throw new PanelUnavailableException(Source, $"elasticsearch could not be reached: {ex.Message}");
        }
        catch (TaskCanceledException ex) when (!ct.IsCancellationRequested)
        {
            throw new PanelUnavailableException(Source, $"elasticsearch timed out: {ex.Message}");
        }
        catch (InvalidOperationException ex)
        {
            throw new PanelUnavailableException(Source, $"elasticsearch is not configured: {ex.Message}");
        }

        using (response)
        {
            var text = await response.Content.ReadAsStringAsync(ct).ConfigureAwait(false);
            if (!response.IsSuccessStatusCode)
            {
                throw new PanelUnavailableException(Source, $"elasticsearch returned {(int)response.StatusCode}: {Truncate(text)}");
            }

            return ParseRows(text);
        }
    }

    /// <summary>An ES|QL answer as rows keyed by column name, never by position.</summary>
    private static List<IReadOnlyDictionary<string, JsonElement>> ParseRows(string text)
    {
        JsonDocument doc;
        try
        {
            doc = JsonDocument.Parse(text);
        }
        catch (JsonException ex)
        {
            throw new PanelUnavailableException(Source, $"elasticsearch response could not be parsed: {ex.Message}");
        }

        using (doc)
        {
            var root = doc.RootElement;
            if (root.ValueKind == JsonValueKind.Object && root.TryGetProperty("is_partial", out var partial) && partial.ValueKind == JsonValueKind.True)
            {
                throw new PanelUnavailableException(Source, "elasticsearch returned a partial ES|QL response");
            }

            if (root.ValueKind != JsonValueKind.Object
                || !root.TryGetProperty("columns", out var columns) || columns.ValueKind != JsonValueKind.Array
                || !root.TryGetProperty("values", out var values) || values.ValueKind != JsonValueKind.Array)
            {
                throw new PanelUnavailableException(Source, $"unexpected elasticsearch response shape: {Truncate(text)}");
            }

            var names = columns.EnumerateArray()
                .Select(c => c.TryGetProperty("name", out var n) ? n.GetString() ?? string.Empty : string.Empty)
                .ToArray();
            var rows = new List<IReadOnlyDictionary<string, JsonElement>>();
            foreach (var value in values.EnumerateArray())
            {
                var cells = value.ValueKind == JsonValueKind.Array ? value.EnumerateArray().ToArray() : [];
                if (cells.Length != names.Length)
                {
                    throw new PanelUnavailableException(Source, "unexpected elasticsearch response shape: a row does not match its columns");
                }

                var row = new Dictionary<string, JsonElement>(names.Length, StringComparer.Ordinal);
                for (var i = 0; i < names.Length; i++)
                {
                    row[names[i]] = cells[i].Clone();
                }

                rows.Add(row);
            }

            return rows;
        }
    }

    private static IReadOnlyDictionary<string, JsonElement> Single(IReadOnlyList<IReadOnlyDictionary<string, JsonElement>> rows)
        => rows.Count == 1 ? rows[0] : throw new PanelUnavailableException(Source, $"expected one row, got {rows.Count}");

    private static JsonElement Cell(IReadOnlyDictionary<string, JsonElement> row, string column)
        => row.TryGetValue(column, out var cell) ? cell : throw new PanelUnavailableException(Source, $"no column '{column}'");

    private static long Long(IReadOnlyDictionary<string, JsonElement> row, string column) => Cell(row, column) switch
    {
        { ValueKind: JsonValueKind.Null } => 0,
        { ValueKind: JsonValueKind.Number } n => n.GetInt64(),
        _ => throw new PanelUnavailableException(Source, $"'{column}' is not a number"),
    };

    private static string Text(IReadOnlyDictionary<string, JsonElement> row, string column)
        => Cell(row, column) is { ValueKind: JsonValueKind.String } cell
            ? cell.GetString()!
            : throw new PanelUnavailableException(Source, $"'{column}' is not a string");

    private static DateTimeOffset Date(IReadOnlyDictionary<string, JsonElement> row, string column)
        => Cell(row, column) is { ValueKind: JsonValueKind.String } cell
           && DateTimeOffset.TryParse(cell.GetString(), CultureInfo.InvariantCulture, DateTimeStyles.AssumeUniversal, out var parsed)
            ? parsed
            : throw new PanelUnavailableException(Source, $"'{column}' is not a date");

    private static string Truncate(string text) => text.Length <= 500 ? text : string.Concat(text.AsSpan(0, 500), "...");
}
