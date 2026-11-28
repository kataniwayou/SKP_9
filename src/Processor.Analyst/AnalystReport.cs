using System.Text.Json;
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
/// <see cref="LimitReached"/> true and <see cref="Narrative"/> null: a turn, token or wall-clock limit
/// ended the run before the model finished. Not a failure; open suspicions are reported as open.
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
    ReportUsage Usage)
{
    private static readonly JsonSerializerOptions Options = new()
    {
        PropertyNamingPolicy = JsonNamingPolicy.CamelCase,
    };

    internal static byte[] Serialize(AnalystReport report)
        => JsonSerializer.SerializeToUtf8Bytes(report, Options);
}

/// <summary>
/// One suspicion as the report shows it. <paramref name="Evidence"/> holds only readings minted in THIS
/// run (memory is never evidence), so an item carried from an earlier run without being re-examined has
/// none. <paramref name="State"/> is the suspicion state's name.
/// </summary>
internal sealed record ReportItem(
    Guid SuspicionId,
    string Subject,
    string State,
    string Reasoning,
    DateTimeOffset FirstSeen,
    DateTimeOffset LastExamined,
    IReadOnlyList<Reading> Evidence,
    string? WhatWouldSettleIt,
    bool ReexaminedThisRun);

/// <summary>What the agent loop spent. <paramref name="ElapsedSeconds"/> is the whole run, seeding included.</summary>
internal sealed record ReportUsage(int Turns, long InputTokens, long OutputTokens, int ElapsedSeconds);

/// <summary>The workflow investigated. <paramref name="Name"/> is null when it could not be read; the id is authoritative.</summary>
internal sealed record FindingTarget(Guid WorkflowId, string? Name);
