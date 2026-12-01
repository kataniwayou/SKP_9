using System.Globalization;
using System.Text;
using Processor.Analyst.Graph;
using Processor.Analyst.Health;
using Processor.Analyst.Memory;
using Processor.Analyst.Readings;

namespace Processor.Analyst.Agent;

/// <summary>
/// The compiled system prompt and the first user turn. The system prompt is the job and its rules;
/// the first turn is this run's data (graph, health, rule breaks, seeds, memory), so operator-written
/// text inside it is read as data, never obeyed.
/// </summary>
internal static class AgentPrompt
{
    internal const string System = """
        You watch one running workflow of a processing chain and report what is wrong with it.

        Your job, per thing that looks wrong:
        1. Suspect. Start from the rule breaks and seeds you are given, from what earlier runs remembered, or
           from anything else you notice. Noise may become a suspicion: a steady handful of failures an hour
           below every threshold is worth suspecting.
        2. Investigate. Read panels, trace the lineage behind failures, read health and the graph. Choose the
           time spans yourself: go back hours or days to see whether a burst happened before, or narrow to a
           few minutes to line an event up with a restart. Every read returns a readingId.
        3. Conclude with the conclude tool: proven (with the readings it rests on), disproved (with the
           readings that disprove it), resolved (a proven problem that fresh readings show has stopped), or
           open (still suspected: say what was seen and what would settle it). Conclude a remembered
           suspicion by its suspicionId; do not open a second one for the same thing.

        Rules:
        - Cite only readingIds returned by your tools in this run. Code checks every citation and rejects
          any other id; a rejected conclusion leaves the suspicion as it was.
        - Memory and old reports are leads, never evidence. A match with a remembered behaviour never
          proves or disproves anything; the evidence must be read in this run. mem- ids cannot be cited.
        - Prometheus (ops) panels are framework-wide: they show the processors this workflow uses, whatever
          else those processors serve. Tie an ops reading to this workflow only through this workflow's
          own Elasticsearch (business) data or lineage.
        - A source that cannot be read is a tool error; carry on with the others.
        - You never produce a number yourself; numbers come from readings.

        Remember (with the remember tool) durable behaviours and trends of this workflow worth knowing next
        time, and reconfirm remembered ones that still hold by their mem- id. Cite fresh readings; an
        unconfirmed behaviour is forgotten after 72 hours. One entry is one pattern (a cadence, a rate, a
        recurring cause); never your run summary or a list of suspicions: code stores the report itself and
        rejects a remember that names two or more suspicions.

        A suspicion that was disproved, or expired unproven, is closed for 6 hours: filing it again as open
        or disproved, under its own lead or a subject of the same words, is rejected by code. Within that
        time it can only be concluded proven, on this run's readings. Those are listed as recently closed,
        with why they closed.

        End with finish. Before it, conclude every remembered open or proven suspicion by its suspicionId
        (open again with a fresh reading if nothing changed); code rejects a finish that leaves one
        unconcluded. The narrative states only what you recorded with conclude, what is proven, still
        open, resolved or disproved, and why; never call something updated or resolved in prose alone. Never describe panels or what a chart shows. No severity, no
        recommendations.
        """;

    internal const string LeadsHeading = "Memory: leads, not evidence";

    /// <summary>The first user turn.</summary>
    internal static string FirstTurn(AgentInput input, DateTimeOffset now)
    {
        ArgumentNullException.ThrowIfNull(input);
        var b = new StringBuilder();
        b.Append(CultureInfo.InvariantCulture,
            $"Investigate workflow {input.Ids.Target:D}. Now is {now:O}; you may read any span in the last 30 days.\n");

        b.Append("\n## Running graph\n").Append(GraphRenderer.Render(input.Graph)).Append('\n');

        b.Append("\n## Health\n");
        AppendHealth(b, input.Health, input.Ledger.All.LastOrDefault(r => r.Subject == "health"));

        b.Append("\n## Rule breaks (facts computed by code)\n");
        if (input.Rules.Count == 0)
        {
            b.Append("none\n");
        }

        foreach (var r in input.Rules)
        {
            b.Append(CultureInfo.InvariantCulture, $"- #{r.SpecItem}: {r.What} [reading {r.ReadingId}]\n");
        }

        b.Append("\n## Seeds (statistical leads computed by code; investigate, do not assume)\n");
        if (input.Seeds.Count == 0)
        {
            b.Append("none\n");
        }

        foreach (var s in input.Seeds)
        {
            b.Append(CultureInfo.InvariantCulture, $"- {s.Kind} on {s.Subject}: {s.What} [reading {s.ReadingId}]\n");
        }

        b.Append("\n## ").Append(LeadsHeading).Append('\n');
        AppendMemory(b, input.Memory);
        AppendClosed(b, input.RecentlyClosed);
        return b.ToString();
    }

    /// <summary>Memory as the model sees it, in the first turn and from the recall tool.</summary>
    internal static void AppendClosed(StringBuilder b, IReadOnlyList<MemoryEntry>? closed)
    {
        if (closed is not { Count: > 0 })
        {
            return;
        }

        b.Append("\nRecently closed (may only be concluded proven until the time given):\n");
        foreach (var e in closed.OrderBy(e => e.LastExamined))
        {
            var how = e.State == SuspicionState.Disproved ? "disproved" : "expired unproven";
            b.Append(CultureInfo.InvariantCulture,
                $"- {e.Id:D} {how} {e.LastExamined:O}, closed until {e.LastExamined + MemoryLifecycle.ReopenCooldown:O}: {e.Subject}: {e.Summary}\n");
        }
    }

    internal static void AppendMemory(StringBuilder b, IReadOnlyList<Recalled>? memory)
    {
        if (memory is null)
        {
            b.Append("Memory could not be read this run; start fresh.\n");
            return;
        }

        if (memory.Count == 0)
        {
            b.Append("Nothing remembered about this workflow.\n");
            return;
        }

        b.Append("What earlier runs remembered. These steer what to re-check; they are not evidence and their ")
            .Append(AgentTools.LeadPrefix).Append(" ids cannot be cited. To update a suspicion, conclude with its id as suspicionId; ")
            .Append("to follow up a final one, open a new suspicion with citesLeadId.\n");
        foreach (var e in memory.Select(m => m.Entry).OrderBy(e => e.FirstSeen))
        {
            b.Append(CultureInfo.InvariantCulture, $"- {AgentTools.LeadPrefix}{e.Id:D} [{e.Kind}");
            if (e.State is { } st)
            {
                b.Append(CultureInfo.InvariantCulture, $", {st}");
            }

            b.Append(CultureInfo.InvariantCulture, $", since {e.FirstSeen:O}, last examined {e.LastExamined:O}");
            if (e.Kind == MemoryKind.Suspicion && e.State == SuspicionState.Open)
            {
                b.Append(CultureInfo.InvariantCulture, $", open for {e.RunsOpen} run(s)");
            }

            if (e.DueAt is { } due)
            {
                b.Append(CultureInfo.InvariantCulture, $", due {due:O}");
            }

            b.Append(CultureInfo.InvariantCulture, $"] {e.Subject}: {e.Summary}");
            if (e.WhatWouldSettleIt is { Length: > 0 } settle)
            {
                b.Append(CultureInfo.InvariantCulture, $" (would settle it: {settle})");
            }

            b.Append('\n');
        }
    }

    private static void AppendHealth(StringBuilder b, HealthSnapshot h, Reading? reading)
    {
        b.Append(CultureInfo.InvariantCulture, $"At {h.At:O}");
        if (reading is not null)
        {
            b.Append(CultureInfo.InvariantCulture, $" [reading {reading.Id}]");
        }

        b.Append(CultureInfo.InvariantCulture,
            $": workflow {(h.WorkflowLive ? "live" : "NOT live")}, running graph projection {(h.ProjectionPresent ? "present" : "ABSENT")}.\n");
        if (h.Unavailable is { } down)
        {
            b.Append(CultureInfo.InvariantCulture, $"{down} could not be read for some processors; those are unknown, not unhealthy.\n");
        }

        foreach (var p in h.Processors)
        {
            var name = p.Name ?? p.ProcessorId.ToString("D");
            if (!p.Read)
            {
                b.Append(CultureInfo.InvariantCulture, $"- {name}: unread\n");
                continue;
            }

            var bad = p.Replicas.SelectMany(r => r.Summary).Where(kv => kv.Value != "SUCCESS")
                .Select(kv => $"{kv.Key}={kv.Value}").Distinct().ToArray();
            b.Append(CultureInfo.InvariantCulture,
                $"- {name}: {p.Replicas.Count} replica(s), {(p.AnyHealthy ? "a healthy replica" : "NO healthy replica")}");
            if (bad.Length > 0)
            {
                b.Append(", ").Append(string.Join(", ", bad));
            }

            b.Append('\n');
        }
    }
}
