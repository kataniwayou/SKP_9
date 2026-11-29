using System.Globalization;
using System.Text.Json;
using Processor.Analyst.Health;
using Processor.Analyst.Readings;

namespace Processor.Analyst.Seeds;

/// <summary>A spec §7 rule that tripped. <paramref name="SpecItem"/> is the §7 row number; <paramref name="ReadingId"/> the reading it was computed from.</summary>
internal sealed record RuleBreak(int SpecItem, string What, string ReadingId);

/// <summary>
/// A statistical lead for the model to investigate. <paramref name="Kind"/> is <c>burst</c>, <c>trend</c> or
/// <c>projection</c>. A projection also carries <paramref name="TimeToLimit"/> and the <paramref name="Limit"/>
/// it is heading for, so code can record it in memory and check it when it falls due.
/// </summary>
internal sealed record Seed(string Kind, string Subject, string What, string ReadingId,
    TimeSpan? TimeToLimit = null, double? Limit = null);

/// <summary>
/// Deterministic rule breaks and burst/trend/projection seeds, computed from the run's readings. The
/// model never computes these numbers; it only investigates them.
/// <para>
/// <b>Input.</b> <c>byPanel</c> maps a reading's <c>Subject</c> to the reading. ValueJson shapes relied on:
/// </para>
/// <list type="bullet">
/// <item>Prometheus panels (<c>dead-letter-depth, queue-depth, queue-consumers, restarts, gate-open, not-acked,
/// produce-faults, memory-vs-limit, orchestrator-leader, orchestrator-hydration</c>):
/// <c>{"seriesCount":N,"series":[{"labels":{...},"points":[{"timestamp":"O","value":x}]}]}</c>. Counter panels
/// (not-acked, produce-faults, restarts, gate-open <c>kind=trips</c>) are per-bucket increases, so rules sum them.
/// <c>gate-open</c> carries <c>kind=gate|trips</c>; <c>memory-vs-limit</c> carries <c>kind=charge|limit</c>.</item>
/// <item><c>step-outcomes-by-step</c>: <c>{"totalOutcomeRecords":n,"bucket":"1h","steps":[{"stepId","buckets":[{"start","count","completed","failed","cancelled"}]}]}</c>.</item>
/// <item><c>entry-throughput</c>: <c>{"totalOutcomeRecords":n,"entryRecords":n,"bucket":"1h","buckets":[{"start","count","completed","failed","cancelled"}]}</c>.</item>
/// <item><c>lineage:unfinished</c>: <c>{"unfinished":N}</c>.</item>
/// <item><c>lineage:reasons</c>: <c>[{"reason":"...","firstSeen":"O","count":N}]</c> (a JSON array, from
/// <c>ElasticLineageSource.ReasonsAsync</c>); <c>firstSeen</c> is compared with the reading's <c>To</c>. A list
/// that hit its row limit comes as <c>{"truncated":true,"reasons":[...]}</c> and rule #5 is skipped on it: an
/// incomplete list can make an old cause look new.</item>
/// </list>
/// A reading that reports absence (<c>{"skipped":...}</c>, <c>{"totalOutcomeRecords":0}</c>, zero series) fires
/// nothing: absence is not evidence.
/// </summary>
internal static class SeedFlags
{
    private const double BurstFloor = 5;
    private const double BurstMultiple = 3;
    private const int MinTrendBuckets = 6;
    private const double MinR2 = 0.5;
    private static readonly TimeSpan ProjectionHorizon = TimeSpan.FromHours(24);
    private static readonly TimeSpan NewCauseWindow = TimeSpan.FromHours(1);
    private static readonly TimeSpan DefaultBucket = TimeSpan.FromMinutes(5);

    private static readonly string[] BurstPanels =
    [
        "not-acked", "produce-faults", "restarts", "gate-open",
        "orchestrator-not-acked", "orchestrator-produce-faults", "orchestrator-restarts", "orchestrator-gate-open",
    ];

    private static readonly string[] TrendPanels = ["queue-depth", "dead-letter-depth", "orchestrator-queue-depth", "orchestrator-dead-letter-depth"];

    // ----------------------------------------------------------------------------------------
    // Pure statistics
    // ----------------------------------------------------------------------------------------

    /// <summary>A bucket is a burst when it is at least max(5, 3 x the window's median).</summary>
    internal static bool IsBurst(double value, IReadOnlyList<double> buckets)
    {
        if (buckets.Count == 0)
        {
            return false;
        }

        return value >= Math.Max(BurstFloor, BurstMultiple * Median(buckets));
    }

    /// <summary>Least-squares line through (index, value): the slope per bucket and R-squared (0 for a constant series).</summary>
    internal static (double Slope, double R2) Fit(IReadOnlyList<double> buckets)
    {
        var n = buckets.Count;
        if (n < 2)
        {
            return (0, 0);
        }

        var meanX = (n - 1) / 2.0;
        var meanY = buckets.Average();
        double sxx = 0, sxy = 0, syy = 0;
        for (var i = 0; i < n; i++)
        {
            var dx = i - meanX;
            var dy = buckets[i] - meanY;
            sxx += dx * dx;
            sxy += dx * dy;
            syy += dy * dy;
        }

        if (syy == 0)
        {
            return (0, 0);
        }

        return (sxy / sxx, sxy * sxy / (sxx * syy));
    }

    /// <summary>How long until a level climbing at <paramref name="slopePerBucket"/> reaches <paramref name="limit"/>; null if it is not climbing. Zero when already there.</summary>
    internal static TimeSpan? TimeToLimit(double last, double limit, double slopePerBucket, TimeSpan bucket)
    {
        if (last >= limit)
        {
            return TimeSpan.Zero;
        }

        if (slopePerBucket <= 0)
        {
            return null;
        }

        var buckets = (limit - last) / slopePerBucket;
        var ticks = buckets * bucket.Ticks;
        return ticks >= TimeSpan.MaxValue.Ticks ? TimeSpan.MaxValue : TimeSpan.FromTicks((long)ticks);
    }

    private static double Median(IReadOnlyList<double> values)
    {
        var sorted = values.OrderBy(v => v).ToArray();
        var mid = sorted.Length / 2;
        return sorted.Length % 2 == 1 ? sorted[mid] : (sorted[mid - 1] + sorted[mid]) / 2;
    }

    // ----------------------------------------------------------------------------------------
    // Rules
    // ----------------------------------------------------------------------------------------

    internal static IReadOnlyList<RuleBreak> Rules(
        IReadOnlyDictionary<string, Reading> byPanel, HealthSnapshot health, string healthReadingId)
    {
        var breaks = new List<RuleBreak>();

        if (byPanel.TryGetValue("lineage:unfinished", out var unfinished)
            && TryRoot(unfinished, out var root) && root.ValueKind == JsonValueKind.Object
            && root.TryGetProperty("unfinished", out var n) && n.ValueKind == JsonValueKind.Number
            && n.TryGetInt64(out var unfinishedCount) && unfinishedCount > 0)
        {
            breaks.Add(new RuleBreak(4, $"{unfinishedCount} execution(s) started in the window and never finished", unfinished.Id));
        }

        if (byPanel.TryGetValue("lineage:reasons", out var reasons))
        {
            foreach (var (reason, firstSeen, count) in NewCauses(reasons))
            {
                breaks.Add(new RuleBreak(5, $"new cause in the last hour: \"{reason}\" first seen {firstSeen:O} ({count}x)", reasons.Id));
            }
        }

        if (byPanel.TryGetValue("entry-throughput", out var entry) && EntryBuckets(entry) is { Count: >= 3 } counts
            && counts.TakeLast(3).Sum() == 0)
        {
            breaks.Add(new RuleBreak(3, "no outcome record from the entry steps in the last 3 buckets", entry.Id));
        }

        // Each rule holds for the processors' panel and for its orchestrator twin (prefix "orchestrator-").
        foreach (var (prefix, who) in new[] { ("", ""), ("orchestrator-", "orchestrator ") })
        {
            var dlPanel = prefix + "dead-letter-depth";
            if (Series(byPanel, dlPanel) is { Count: > 0 } dl && dl.Max(s => s.Max) > 0)
            {
                breaks.Add(new RuleBreak(6, $"{who}dead-letter depth peaked at {Fmt(dl.Max(s => s.Max))}", byPanel[dlPanel].Id));
            }

            var qcPanel = prefix + "queue-consumers";
            if (Series(byPanel, qcPanel) is { Count: > 0 } qc)
            {
                // Last point only: a queue that had no consumer earlier but recovered is not flagged.
                var none = qc.Where(s => s.Last == 0).Select(s => s.Name).ToArray();
                if (none.Length > 0)
                {
                    breaks.Add(new RuleBreak(7, $"no consumers attached on: {string.Join(", ", none)}", byPanel[qcPanel].Id));
                }
            }

            var rsPanel = prefix + "restarts";
            if (Series(byPanel, rsPanel) is { Count: > 0 } rs && rs.Sum(s => s.Sum) > 0)
            {
                breaks.Add(new RuleBreak(10, $"{Fmt(rs.Sum(s => s.Sum))} {who}replica start(s) in the window", byPanel[rsPanel].Id));
            }

            var gatePanel = prefix + "gate-open";
            if (Series(byPanel, gatePanel) is { Count: > 0 } gates)
            {
                var shut = gates.Where(s => s.Label("kind") != "trips" && s.Min < 1).Select(s => s.Name).ToArray();
                if (shut.Length > 0)
                {
                    breaks.Add(new RuleBreak(11, $"{who}L2 gate below 1 on: {string.Join(", ", shut)}", byPanel[gatePanel].Id));
                }
            }

            foreach (var panel in new[] { prefix + "not-acked", prefix + "produce-faults" })
            {
                if (Series(byPanel, panel) is { Count: > 0 } s && s.Sum(x => x.Sum) > 0)
                {
                    breaks.Add(new RuleBreak(12, $"{panel}: {Fmt(s.Sum(x => x.Sum))} in the window", byPanel[panel].Id));
                }
            }
        }

        if (Series(byPanel, "orchestrator-leader") is { Count: > 0 } leaders)
        {
            var count = leaders.Count(s => s.Last == 1);
            if (count != 1)
            {
                breaks.Add(new RuleBreak(14, $"{count} orchestrator replica(s) hold the leader lease, expected 1", byPanel["orchestrator-leader"].Id));
            }
        }

        if (Series(byPanel, "orchestrator-hydration") is { Count: > 0 } hyd)
        {
            var stuck = hyd.Where(s => s.Last == 0).Select(s => s.Name).ToArray();
            if (stuck.Length > 0)
            {
                breaks.Add(new RuleBreak(14, $"orchestrator replica(s) not admitted past hydration: {string.Join(", ", stuck)}", byPanel["orchestrator-hydration"].Id));
            }
        }

        // An unread processor (Read == false) is unknown, not unhealthy.
        foreach (var p in health.Processors.Where(p => p.Read))
        {
            var bad = p.Replicas.SelectMany(r => r.Summary).FirstOrDefault(kv => kv.Value != "SUCCESS");
            if (!p.AnyHealthy)
            {
                breaks.Add(new RuleBreak(15, $"processor {p.Name ?? p.ProcessorId.ToString()} has no healthy replica", healthReadingId));
            }
            else if (bad.Key is not null)
            {
                breaks.Add(new RuleBreak(15, $"processor {p.Name ?? p.ProcessorId.ToString()} reports {bad.Key}={bad.Value}", healthReadingId));
            }
        }

        if (health.Unavailable is null)
        {
            if (!health.WorkflowLive)
            {
                breaks.Add(new RuleBreak(16, "the workflow is not in the live set", healthReadingId));
            }

            if (!health.ProjectionPresent)
            {
                breaks.Add(new RuleBreak(16, "the running graph projection is absent", healthReadingId));
            }
        }

        return breaks;
    }

    // ----------------------------------------------------------------------------------------
    // Statistics
    // ----------------------------------------------------------------------------------------

    internal static IReadOnlyList<Seed> Statistics(IReadOnlyDictionary<string, Reading> byPanel)
    {
        var seeds = new List<Seed>();

        foreach (var panel in BurstPanels)
        {
            foreach (var s in Series(byPanel, panel) ?? [])
            {
                if (panel == "gate-open" && s.Label("kind") != "trips")
                {
                    continue;
                }

                var peak = s.Values.Count == 0 ? 0 : s.Values.Max();
                if (IsBurst(peak, s.Values))
                {
                    seeds.Add(new Seed("burst", $"{panel} {s.Name}",
                        $"peak {Fmt(peak)} in one bucket against a median of {Fmt(Median(s.Values))} over {s.Values.Count} buckets",
                        byPanel[panel].Id));
                }
            }
        }

        if (byPanel.TryGetValue("entry-throughput", out var entry) && EntryFailed(entry) is { Count: > 0 } failed)
        {
            var peak = failed.Max();
            if (IsBurst(peak, failed))
            {
                seeds.Add(new Seed("burst", "entry-throughput failed",
                    $"peak {Fmt(peak)} failed entry records in one bucket against a median of {Fmt(Median(failed))} over {failed.Count} buckets",
                    entry.Id));
            }
        }

        if (byPanel.TryGetValue("step-outcomes-by-step", out var byStep))
        {
            foreach (var (stepId, failedSeries, cancelledSeries) in StepSeries(byStep))
            {
                foreach (var (what, series) in new[] { ("failed", failedSeries), ("cancelled", cancelledSeries) })
                {
                    var peak = series.Count == 0 ? 0 : series.Max();
                    if (IsBurst(peak, series))
                    {
                        seeds.Add(new Seed("burst", $"step {stepId} {what}",
                            $"{what}: peak {Fmt(peak)} in one bucket against a median of {Fmt(Median(series))} over {series.Count} buckets",
                            byStep.Id));
                    }
                }
            }
        }

        foreach (var panel in TrendPanels)
        {
            foreach (var s in Series(byPanel, panel) ?? [])
            {
                if (TrendOf(s) is { } t)
                {
                    seeds.Add(new Seed("trend", $"{panel} {s.Name}", t, byPanel[panel].Id));
                }
            }
        }

        foreach (var memPanel in new[] { "memory-vs-limit", "orchestrator-memory-vs-limit" })
        {
            if (Series(byPanel, memPanel) is not { } mem)
            {
                continue;
            }

            foreach (var charge in mem.Where(s => s.Label("kind") == "charge"))
            {
                if (TrendOf(charge) is not { } t)
                {
                    continue;
                }

                var subject = $"{memPanel} {charge.Name}";
                seeds.Add(new Seed("trend", subject, t, byPanel[memPanel].Id));

                var limit = mem.FirstOrDefault(s => s.Label("kind") == "limit"
                    && s.Label("service_instance_id") == charge.Label("service_instance_id"));
                if (limit is null || limit.Values.Count == 0)
                {
                    continue;
                }

                var (slope, _) = Fit(charge.Values);
                var ttl = TimeToLimit(charge.Last, limit.Last, slope, charge.BucketWidth);
                if (ttl is { } left && left <= ProjectionHorizon)
                {
                    seeds.Add(new Seed("projection", subject,
                        $"charge {Fmt(charge.Last)} B climbing {Fmt(slope)} B per {charge.BucketWidth.TotalMinutes:0.#} min reaches the limit {Fmt(limit.Last)} B in about {left.TotalMinutes:0} min",
                        byPanel[memPanel].Id, left, limit.Last));
                }
            }
        }

        return seeds;
    }

    private static string? TrendOf(PromSeries s)
    {
        if (s.Values.Count < MinTrendBuckets)
        {
            return null;
        }

        var (slope, r2) = Fit(s.Values);
        return slope > 0 && r2 >= MinR2
            ? $"climbing {Fmt(slope)} per bucket over {s.Values.Count} buckets (R2 {r2:0.00}), last {Fmt(s.Last)}"
            : null;
    }

    // ----------------------------------------------------------------------------------------
    // Reading parsers: tolerant of absence ({"skipped":...}, wrong shape) by returning nothing.
    // ----------------------------------------------------------------------------------------

    private sealed class PromSeries(IReadOnlyDictionary<string, string> labels, List<double> values, List<DateTimeOffset> times)
    {
        public IReadOnlyList<double> Values => values;

        public double Last => values.Count == 0 ? double.NaN : values[^1];

        public double Max => values.Count == 0 ? double.NaN : values.Max();

        public double Min => values.Count == 0 ? double.NaN : values.Min();

        public double Sum => values.Sum();

        public string? Label(string key) => labels.TryGetValue(key, out var v) ? v : null;

        public string Name => labels.Count == 0 ? "(unlabelled)" : string.Join(",", labels.Select(kv => $"{kv.Key}={kv.Value}"));

        public TimeSpan BucketWidth
        {
            get
            {
                var gaps = new List<double>();
                for (var i = 1; i < times.Count; i++)
                {
                    gaps.Add((times[i] - times[i - 1]).TotalSeconds);
                }

                return gaps.Count == 0 || Median(gaps) <= 0 ? DefaultBucket : TimeSpan.FromSeconds(Median(gaps));
            }
        }
    }

    private static List<PromSeries>? Series(IReadOnlyDictionary<string, Reading> byPanel, string panel)
    {
        if (!byPanel.TryGetValue(panel, out var reading) || !TryRoot(reading, out var root)
            || root.ValueKind != JsonValueKind.Object || !root.TryGetProperty("series", out var series)
            || series.ValueKind != JsonValueKind.Array)
        {
            return null;
        }

        var result = new List<PromSeries>();
        foreach (var s in series.EnumerateArray())
        {
            var labels = new Dictionary<string, string>(StringComparer.Ordinal);
            if (s.TryGetProperty("labels", out var l) && l.ValueKind == JsonValueKind.Object)
            {
                foreach (var kv in l.EnumerateObject())
                {
                    labels[kv.Name] = kv.Value.ToString();
                }
            }

            var values = new List<double>();
            var times = new List<DateTimeOffset>();
            if (s.TryGetProperty("points", out var pts) && pts.ValueKind == JsonValueKind.Array)
            {
                foreach (var p in pts.EnumerateArray())
                {
                    if (p.TryGetProperty("value", out var v) && v.ValueKind == JsonValueKind.Number
                        && p.TryGetProperty("timestamp", out var t) && t.ValueKind == JsonValueKind.String
                        && DateTimeOffset.TryParse(t.GetString(), CultureInfo.InvariantCulture, DateTimeStyles.AssumeUniversal, out var ts))
                    {
                        values.Add(v.GetDouble());
                        times.Add(ts);
                    }
                }
            }

            if (values.Count > 0)
            {
                result.Add(new PromSeries(labels, values, times));
            }
        }

        return result;
    }

    private static List<double>? EntryBuckets(Reading entry) => EntryColumn(entry, "count");

    private static List<double>? EntryFailed(Reading entry) => EntryColumn(entry, "failed");

    private static List<double>? EntryColumn(Reading entry, string field)
    {
        if (!TryRoot(entry, out var root) || root.ValueKind != JsonValueKind.Object
            || !root.TryGetProperty("buckets", out var buckets) || buckets.ValueKind != JsonValueKind.Array)
        {
            return null;
        }

        var result = new List<double>();
        foreach (var b in buckets.EnumerateArray())
        {
            if (!b.TryGetProperty(field, out var v) || v.ValueKind != JsonValueKind.Number)
            {
                return null;
            }

            result.Add(v.GetDouble());
        }

        return result;
    }

    private static IEnumerable<(string StepId, List<double> Failed, List<double> Cancelled)> StepSeries(Reading reading)
    {
        if (!TryRoot(reading, out var root) || root.ValueKind != JsonValueKind.Object
            || !root.TryGetProperty("steps", out var steps) || steps.ValueKind != JsonValueKind.Array)
        {
            yield break;
        }

        foreach (var step in steps.EnumerateArray())
        {
            if (step.ValueKind != JsonValueKind.Object || !step.TryGetProperty("stepId", out var id)
                || !step.TryGetProperty("buckets", out var buckets) || buckets.ValueKind != JsonValueKind.Array)
            {
                continue;
            }

            var failed = new List<double>();
            var cancelled = new List<double>();
            foreach (var b in buckets.EnumerateArray())
            {
                failed.Add(b.TryGetProperty("failed", out var f) && f.ValueKind == JsonValueKind.Number ? f.GetDouble() : 0);
                cancelled.Add(b.TryGetProperty("cancelled", out var c) && c.ValueKind == JsonValueKind.Number ? c.GetDouble() : 0);
            }

            yield return (id.ToString(), failed, cancelled);
        }
    }

    private static IEnumerable<(string Reason, DateTimeOffset FirstSeen, long Count)> NewCauses(Reading reasons)
    {
        // A truncated list ({"truncated":true,...}) is not complete: rule #5 is skipped on it.
        if (!TryRoot(reasons, out var root) || root.ValueKind != JsonValueKind.Array)
        {
            yield break;
        }

        foreach (var row in root.EnumerateArray())
        {
            if (row.ValueKind == JsonValueKind.Object
                && row.TryGetProperty("reason", out var r) && r.ValueKind == JsonValueKind.String
                && row.TryGetProperty("firstSeen", out var f) && f.ValueKind == JsonValueKind.String
                && DateTimeOffset.TryParse(f.GetString(), CultureInfo.InvariantCulture, DateTimeStyles.AssumeUniversal, out var first)
                && first >= reasons.To - NewCauseWindow && first <= reasons.To)
            {
                var count = row.TryGetProperty("count", out var c) && c.ValueKind == JsonValueKind.Number && c.TryGetInt64(out var cn) ? cn : 0;
                yield return (r.GetString()!, first, count);
            }
        }
    }

    private static bool TryRoot(Reading reading, out JsonElement root)
    {
        try
        {
            using var doc = JsonDocument.Parse(reading.ValueJson);
            root = doc.RootElement.Clone();
            return true;
        }
        catch (JsonException)
        {
            root = default;
            return false;
        }
    }

    private static string Fmt(double v) => v.ToString("0.##", CultureInfo.InvariantCulture);
}
