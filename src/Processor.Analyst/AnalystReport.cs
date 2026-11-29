using System.Text.Encodings.Web;
using System.Text.Json;
using System.Text.Json.Serialization;
using Processor.Analyst.Panels;
using Processor.Analyst.Readings;
using Processor.Analyst.Seeds;

namespace Processor.Analyst;

/// <summary>
/// What one run sends (output schema <c>analyst-report</c>, spec §9): what the agent CONCLUDED, for an
/// operator — never what a panel shows. No severity and no recommended actions.
/// <para>
/// Sections: <see cref="Proven"/> newly proven this run; <see cref="StillProven"/> proven in an earlier
/// run and still proven (re-examined this run or carried); <see cref="Open"/> still suspected;
/// <see cref="Resolved"/> and <see cref="Disproved"/> concluded this run; <see cref="Expired"/> open
/// suspicions that aged out this run without being proven. <see cref="RuleBreaks"/> are plain facts.
/// </para>
/// <para>
/// <b>Bounded for Kafka</b> (default <c>message.max.bytes</c> ~1 MB). Each reading appears once, in
/// <see cref="Readings"/>, and items cite it by id. A reading's value is capped at
/// <see cref="ReportReading.MaxValueChars"/>. If the serialized report would still exceed
/// <see cref="MaxBytes"/>, every reading's value is dropped (ids, source, subject and span stay) and
/// <see cref="ReadingValuesDropped"/> is set.
/// </para>
/// <para>
/// <see cref="LimitReached"/> true: a turn, token or wall-clock limit ended the run. The loop then gives
/// the model one last turn offering only <c>finish</c>, so <see cref="Narrative"/> is null only when even
/// that did not fit. Not a failure; open suspicions are reported as open.
/// </para>
/// <para>
/// <see cref="UnverifiedNumbers"/> are numbers in the narrative that no reading of this run supports;
/// each item carries its own for its reasoning. Flags, never rejections. <see cref="MemoryUnavailable"/>
/// says memory could not be read (the run started fresh); memory is never an evidence source, so it is
/// not in <see cref="UnavailableSources"/>.
/// </para>
/// </summary>
internal sealed record AnalystReport(
    FindingTarget Target,
    Guid CorrelationId,
    Guid ExecutionId,
    DateTimeOffset At,
    IReadOnlyList<TimeRange> SpansExamined,
    string? Narrative,
    IReadOnlyList<ReportItem> Proven,
    IReadOnlyList<ReportItem> StillProven,
    IReadOnlyList<ReportItem> Open,
    IReadOnlyList<ReportItem> Resolved,
    IReadOnlyList<ReportItem> Disproved,
    IReadOnlyList<ReportItem> Expired,
    IReadOnlyList<RuleBreak> RuleBreaks,
    IReadOnlyList<string> UnavailableSources,
    bool LimitReached,
    ReportUsage Usage,
    IReadOnlyList<ReportReading> Readings,
    bool ReadingValuesDropped = false,
    bool MemoryUnavailable = false,
    IReadOnlyList<string>? UnverifiedNumbers = null)
{
    // Never null once constructed: the schema requires an array.
    public IReadOnlyList<string>? UnverifiedNumbers { get; init; } = UnverifiedNumbers ?? [];

    /// <summary>
    /// Whether an operator has anything to read: a problem (new or still proven), an open suspicion, a
    /// rule break, or a problem resolved. A disproved or expired suspicion alone is internal.
    /// </summary>
    [JsonIgnore]
    public bool HasSomethingToReport
        => Proven.Count + StillProven.Count + Open.Count + Resolved.Count + RuleBreaks.Count > 0;

    /// <summary>Kept under Kafka's ~1 MB default with room for the envelope.</summary>
    internal const int MaxBytes = 900 * 1024;

    // Relaxed escaping: reading values are JSON text, dense with quotes, and the default encoder writes
    // each '"' as a 6-byte unicode escape rather than the 2-byte backslash one, which pushed realistic reports past MaxBytes.
    private static readonly JsonSerializerOptions Options = new()
    {
        PropertyNamingPolicy = JsonNamingPolicy.CamelCase,
        Encoder = JavaScriptEncoder.UnsafeRelaxedJsonEscaping,
    };

    internal static byte[] Serialize(AnalystReport report)
    {
        ArgumentNullException.ThrowIfNull(report);
        var bytes = JsonSerializer.SerializeToUtf8Bytes(report, Options);
        if (bytes.Length <= MaxBytes)
        {
            return bytes;
        }

        var bare = report with
        {
            Readings = [.. report.Readings.Select(r => r with { ValueJson = null })],
            ReadingValuesDropped = true,
        };
        return JsonSerializer.SerializeToUtf8Bytes(bare, Options);
    }
}

/// <summary>
/// A reading as the report carries it: minted in this run, cited by id from items and rule breaks.
/// <paramref name="ValueJson"/> is the source's value as a JSON string, cut at
/// <see cref="MaxValueChars"/> (then <paramref name="Truncated"/> is true; <paramref name="OriginalLength"/>
/// is always the full length), or null when the report dropped values to stay within size.
/// </summary>
internal sealed record ReportReading(
    string Id, string Source, string Subject, DateTimeOffset From, DateTimeOffset To,
    string? ValueJson, bool Truncated, int OriginalLength)
{
    internal const int MaxValueChars = 8 * 1024;

    internal static ReportReading Of(Reading r)
    {
        ArgumentNullException.ThrowIfNull(r);
        var cut = r.ValueJson.Length > MaxValueChars;
        return new ReportReading(r.Id, r.Source, r.Subject, r.From, r.To,
            cut ? r.ValueJson[..MaxValueChars] : r.ValueJson, cut, r.ValueJson.Length);
    }
}

/// <summary>
/// One suspicion as the report shows it. <paramref name="EvidenceIds"/> are ids of readings minted in
/// THIS run (memory is never evidence), each in <see cref="AnalystReport.Readings"/>; an item carried
/// from an earlier run without being re-examined has none. <paramref name="State"/> is the state's name.
/// <paramref name="UnverifiedNumbers"/> are the numbers in <paramref name="Reasoning"/> that no reading it
/// cited supports, as checked when it was concluded.
/// </summary>
internal sealed record ReportItem(
    Guid SuspicionId,
    string Subject,
    string State,
    string Reasoning,
    DateTimeOffset FirstSeen,
    DateTimeOffset LastExamined,
    IReadOnlyList<string> EvidenceIds,
    string? WhatWouldSettleIt,
    bool ReexaminedThisRun,
    IReadOnlyList<string>? UnverifiedNumbers = null)
{
    // Never null once constructed: the schema requires an array.
    public IReadOnlyList<string>? UnverifiedNumbers { get; init; } = UnverifiedNumbers ?? [];
}

/// <summary>What the agent loop spent. <paramref name="ElapsedSeconds"/> is the whole run, seeding included.</summary>
internal sealed record ReportUsage(int Turns, long InputTokens, long OutputTokens, int ElapsedSeconds);

/// <summary>The workflow investigated. <paramref name="Name"/> is null when it could not be read; the id is authoritative.</summary>
internal sealed record FindingTarget(Guid WorkflowId, string? Name);
