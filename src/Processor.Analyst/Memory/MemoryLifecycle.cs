using System.Globalization;
using System.Text.Json;
using Processor.Analyst.Readings;

namespace Processor.Analyst.Memory;

/// <summary>What the model submits about one suspicion. <c>SuspicionId</c> null opens a new one.</summary>
internal sealed record Conclusion(
    Guid? SuspicionId, string Subject, SuspicionState Verdict, string Reasoning,
    IReadOnlyList<string> CitedReadingIds, string? WhatWouldSettleIt, string? CitesLeadId);

internal sealed record RunIds(Guid Target, Guid Monitor, Guid CorrelationId, Guid ExecutionId);

/// <summary>
/// Deterministic rules for how a suspicion may change, when memory expires, and whether a projection
/// came true. Enforces that a conclusion cites only reading ids the ledger minted this run.
/// </summary>
internal static class MemoryLifecycle
{
    internal const int MaxRunsOpen = 12;
    internal static readonly TimeSpan MaxOpenAge = TimeSpan.FromHours(24);
    internal static readonly TimeSpan BehaviourLife = TimeSpan.FromHours(72);
    internal const double ProjectionTolerance = 0.10;

    /// <summary>Prefix of the EvidenceSummaries element on a Projection entry that carries the predicted limit.</summary>
    internal const string LimitPrefix = "limit=";

    public static (MemoryEntry? Updated, string? Rejected) Apply(
        MemoryEntry? existing, Conclusion c, ReadingLedger ledger, RunIds ids, DateTimeOffset now)
    {
        if (existing is null && c.SuspicionId is not null)
            return (null, $"unknown suspicion id {c.SuspicionId}; open a new one without an id");
        if (existing is not null && c.SuspicionId != existing.Id)
            return (null, $"suspicion {existing.Id} already exists; conclude it by its id, do not open a second");

        if (existing is not null && existing.Kind != MemoryKind.Suspicion)
            return (null, $"entry {existing.Id} is a {existing.Kind}, not a suspicion");
        if (existing?.State is SuspicionState.Resolved or SuspicionState.Disproved or SuspicionState.Expired)
            return (null, $"suspicion {existing.Id} is {existing.State} and final; open a new one citing it as the lead");
        if (existing?.State == SuspicionState.Proven && c.Verdict is SuspicionState.Open or SuspicionState.Expired)
            return (null, "a proven suspicion cannot be reopened or expired by a conclusion");
        if (existing?.State == SuspicionState.Proven && c.Verdict == SuspicionState.Disproved)
            return (null, "a proven suspicion can only be concluded Resolved, not Disproved");
        if (c.Verdict == SuspicionState.Expired)
            return (null, "Expired is set by the system, not concluded");
        if (c.Verdict == SuspicionState.Resolved && existing?.State != SuspicionState.Proven)
            return (null, "Resolved is only reachable from Proven");

        var cited = c.CitedReadingIds ?? [];
        var unknown = ledger.Unknown(cited);
        if (unknown.Count > 0)
            return (null, $"unknown reading ids (only ids minted this run may be cited): {string.Join(", ", unknown)}");
        if (c.Verdict is SuspicionState.Proven or SuspicionState.Disproved or SuspicionState.Resolved && cited.Count == 0)
            return (null, $"{c.Verdict} requires at least one cited reading id");

        var evidence = cited.Select(id => ledger.Find(id)).Where(r => r is not null)
            .Select(r => $"{r!.Id}: {r.Source}/{r.Subject}").ToArray();

        var updated = existing is null
            ? new MemoryEntry(Guid.NewGuid(), MemoryKind.Suspicion, ids.Target, ids.Monitor, ids.CorrelationId, ids.ExecutionId,
                now, now, c.Verdict, c.Subject, c.Reasoning, c.WhatWouldSettleIt, evidence,
                0, null, null, c.CitesLeadId)
            : existing with
            {
                MonitorWorkflowId = ids.Monitor, CorrelationId = ids.CorrelationId, ExecutionId = ids.ExecutionId,
                LastExamined = now, State = c.Verdict, Summary = c.Reasoning,
                WhatWouldSettleIt = c.WhatWouldSettleIt ?? existing.WhatWouldSettleIt,
                EvidenceSummaries = evidence.Length > 0 ? evidence : existing.EvidenceSummaries,
            };
        return (updated, null);
    }

    /// <summary>
    /// The recall set after ageing; pass the entries as they stand after this run's Apply calls.
    /// <para>Age owns the run count: every suspicion still Open gets RunsOpen + 1 (examined or not;
    /// Apply never touches it, a new entry starts at 0), then becomes Expired at RunsOpen &gt;= 12 or
    /// 24 h since FirstSeen. LastExamined is never changed here (only Apply refreshes it).</para>
    /// Behaviours not examined this run and unconfirmed for 72 h are dropped; everything else, Proven
    /// included, passes through unchanged.
    /// </summary>
    public static IReadOnlyList<MemoryEntry> Age(
        IReadOnlyList<MemoryEntry> recalled, IReadOnlySet<Guid> examinedThisRun, RunIds ids, DateTimeOffset now)
    {
        var kept = new List<MemoryEntry>(recalled.Count);
        foreach (var e in recalled)
        {
            if (e.Kind == MemoryKind.Suspicion && e.State == SuspicionState.Open)
            {
                var aged = e with { RunsOpen = e.RunsOpen + 1 };
                kept.Add(aged.RunsOpen >= MaxRunsOpen || now - aged.FirstSeen >= MaxOpenAge
                    ? aged with { State = SuspicionState.Expired }
                    : aged);
            }
            else if (e.Kind == MemoryKind.Behaviour && !examinedThisRun.Contains(e.Id)
                     && now - e.LastExamined >= BehaviourLife)
                continue;
            else
                kept.Add(e);
        }
        return kept;
    }

    /// <summary>
    /// A projection carries its predicted limit as <c>EvidenceSummaries</c> element "limit=&lt;number&gt;"
    /// (invariant culture). The actual value is the last point (greatest timestamp, over every series)
    /// of a Prometheus panel reading's ValueJson ({"series":[{"points":[{"timestamp","value"}]}]}).
    /// Hit = actual &gt;= limit * 0.9 (assumes a positive limit the series rises toward). Not yet due, or limit/actual unreadable: returned unchanged.
    /// </summary>
    public static MemoryEntry CheckProjection(MemoryEntry projection, Reading actual, DateTimeOffset now)
    {
        if (projection.DueAt is not { } due || now < due) return projection;
        if (ReadLimit(projection) is not { } limit || LastValue(actual) is not { } last) return projection;
        return projection with { ProjectionHit = last >= limit * (1 - ProjectionTolerance), LastExamined = now };
    }

    private static double? ReadLimit(MemoryEntry p)
    {
        var s = p.EvidenceSummaries.FirstOrDefault(x => x.StartsWith(LimitPrefix, StringComparison.Ordinal));
        return s is not null && double.TryParse(s.AsSpan(LimitPrefix.Length), NumberStyles.Float, CultureInfo.InvariantCulture, out var v)
            ? v : null;
    }

    private static double? LastValue(Reading r)
    {
        try
        {
            using var doc = JsonDocument.Parse(r.ValueJson);
            if (!doc.RootElement.TryGetProperty("series", out var series)) return null;
            DateTimeOffset bestTs = default;
            double? best = null;
            foreach (var s in series.EnumerateArray())
            {
                if (!s.TryGetProperty("points", out var pts)) continue;
                foreach (var p in pts.EnumerateArray())
                {
                    if (!DateTimeOffset.TryParse(p.GetProperty("timestamp").GetString(), CultureInfo.InvariantCulture,
                            DateTimeStyles.None, out var ts)) continue;
                    if (best is null || ts >= bestTs) { bestTs = ts; best = p.GetProperty("value").GetDouble(); }
                }
            }
            return best;
        }
        catch (Exception e) when (e is JsonException or KeyNotFoundException or InvalidOperationException or FormatException or ArgumentNullException)
        {
            return null;
        }
    }
}
