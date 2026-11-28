using System.Text.Encodings.Web;
using System.Text.Json;
using System.Text.Json.Nodes;
using System.Text.Json.Serialization;
using BaseConsole.Core.Naming;
using BaseProcessor.Core.Processing;
using Messaging.Contracts.Projections;
using Microsoft.Extensions.Logging;
using Processor.Analyst.Agent;
using Processor.Analyst.Graph;
using Processor.Analyst.Health;
using Processor.Analyst.Lineage;
using Processor.Analyst.Memory;
using Processor.Analyst.Model;
using Processor.Analyst.Panels;
using Processor.Analyst.Readings;
using Processor.Analyst.Seeds;

namespace Processor.Analyst;

/// <summary>
/// One dispatch of the light agent (spec §6, §8, §9): read the graph, health and memory, seed the
/// ledger with a 6 h pass over every panel and the lineage, let the model investigate and conclude,
/// age the memory, write it back and send one report.
/// <para>
/// <b>The disposition describes whether the analysis ran — never what it concluded.</b> Only a missing
/// payload, the model being unreachable (<see cref="AgentLoop"/>) or every evidence source being down
/// fails the step. A limit ending the loop, memory being down, one source being down: the report is
/// still sent, saying so.
/// </para>
/// </summary>
internal sealed class AnalystProcessor(
    IAnalystModel model,
    IPanelReader panels,
    ILineageSource lineage,
    IHealthSource health,
    IWorkflowGraphSource graphs,
    IMemoryStore memory,
    ILogger<AnalystProcessor> logger,
    TimeProvider? clock = null,
    IEntityNameSource? names = null,
    TokenMeter? meter = null)
    : BaseProcessor<AnalystConfig>
{
    /// <summary>The seeding pass's span: the baseline the rules and seeds are computed against.</summary>
    internal static readonly TimeSpan SeedSpan = TimeSpan.FromHours(6);

    /// <summary>Memory retention; Proven entries are exempt inside the store.</summary>
    internal static readonly TimeSpan Retention = TimeSpan.FromDays(30);

    /// <summary>An execution entered longer ago than this with no end-of-branch record counts as unfinished (rule #4).</summary>
    internal static readonly TimeSpan UnfinishedAfter = TimeSpan.FromMinutes(30);

    /// <summary>
    /// Each memory call's own budget. Separate from the agent's wall clock so that running out of
    /// investigation time can never cost the run its memory writes, nor fail the step.
    /// </summary>
    internal static readonly TimeSpan MemoryCallBudget = TimeSpan.FromSeconds(20);

    internal const string NoSourceReachable = "no evidence source reachable";

    private static readonly string[] EvidenceSources = ["elastic", "prometheus", "redis"];

    private static readonly JsonSerializerOptions Json = new(JsonSerializerDefaults.Web)
    {
        Encoder = JavaScriptEncoder.UnsafeRelaxedJsonEscaping,
        Converters = { new JsonStringEnumConverter() },
    };

    private TimeProvider Clock => clock ?? TimeProvider.System;

    protected override async Task ProcessAsync(
        byte[] data, AnalystConfig? config, Guid executionId, CancellationToken ct)
    {
        if (config is null)
        {
            // FailedException is how StepResult.Failed is reported; here it is a config fault.
            throw new FailedException("no step payload; the Analyst cannot run without one");
        }

        // The Analyst is its workflow's ENTRY step, so `executionId` arrives as Guid.Empty: it opens the
        // lineage. Forwarding the empty id made the exporter discard every finding ("dispatched as an
        // entry step, with no execution to export"). A dispatch that does carry an execution is
        // continuing someone else's lineage and stays in it.
        var branchExecutionId = executionId == Guid.Empty ? NewExecutionId() : executionId;
        var ids = new RunIds(config.TargetWorkflowId, WorkflowId, CorrelationId, branchExecutionId);

        var report = await AnalyseAsync(ids, ct).ConfigureAwait(false);

        await SendToPostAsync(AnalystReport.Serialize(report), branchExecutionId, ct).ConfigureAwait(false);
    }

    /// <summary>The whole dispatch minus the send, so it can be tested without a <c>DispatchState</c>.</summary>
    internal async Task<AnalystReport> AnalyseAsync(RunIds ids, CancellationToken ct)
    {
        ArgumentNullException.ThrowIfNull(ids);
        var before = meter?.Snapshot();
        try
        {
            return await RunAsync(ids, ct).ConfigureAwait(false);
        }
        finally
        {
            // In a finally, so a dispatch that dies partway still says what it spent.
            if (meter is not null && before is not null)
            {
                logger.LogInformation("the dispatch spent {Spend}", (meter.Snapshot() - before.Value).ToString());
            }
        }
    }

    private async Task<AnalystReport> RunAsync(RunIds ids, CancellationToken ct)
    {
        var started = Clock.GetUtcNow();
        var down = new SortedSet<string>(StringComparer.Ordinal);

        // Graph -> scope. A faulted read means Redis is down and the workflow's state is unknown;
        // an absent projection means it is not running (rule #16).
        var briefing = await graphs.ReadAsync(ids.Target, ct).ConfigureAwait(false);
        var graph = briefing.Graph;
        var scope = new PanelScope(
            ids.Target,
            graph?.Steps.Select(s => s.ProcessorId).Distinct().ToArray() ?? [],
            graph?.EntryStepIds.ToArray() ?? []);

        var snapshot = await health.ReadAsync(briefing, ct).ConfigureAwait(false);
        if (briefing.Faulted && snapshot.Unavailable is null)
        {
            // The snapshot of a graph Redis could not read says "not live, no projection": unknown,
            // not a rule break.
            snapshot = snapshot with { Unavailable = "redis" };
        }

        if (snapshot.Unavailable is { } healthDown)
        {
            down.Add(healthDown);
        }

        // Memory: retention first, then recall. Null is "memory is down": the run starts fresh.
        await MemoryCallAsync(async c => { await memory.PruneAsync(started - Retention, c).ConfigureAwait(false); return true; },
            "prune", ct).ConfigureAwait(false);
        var recalled = await MemoryCallAsync(c => memory.RecallAsync(ids.Target, c), "recall", ct).ConfigureAwait(false);
        if (recalled is null)
        {
            down.Add("elastic");
        }

        // The seeding pass: every panel, plus the two lineage reads, over the last 6 h, into this run's ledger.
        var ledger = new ReadingLedger();
        var seedRange = new TimeRange(started - SeedSpan, started);
        await SeedAsync(scope, seedRange, ledger, down, ct).ConfigureAwait(false);
        var healthReading = ledger.Add("redis", "health", snapshot.At, snapshot.At, JsonSerializer.Serialize(snapshot, Json));

        if (EvidenceSources.All(down.Contains))
        {
            throw new FailedException(NoSourceReachable);
        }

        var byPanel = ledger.All.GroupBy(r => r.Subject, StringComparer.Ordinal)
            .ToDictionary(g => g.Key, g => g.Last(), StringComparer.Ordinal);
        var rules = SeedFlags.Rules(byPanel, snapshot, healthReading.Id);
        var seeds = SeedFlags.Statistics(byPanel);

        var outcome = await new AgentLoop(model, panels, lineage, health, Clock)
            .RunAsync(new AgentInput(ids, scope, briefing, snapshot, rules, seeds, recalled, ledger), ct)
            .ConfigureAwait(false);
        foreach (var s in outcome.UnavailableSources)
        {
            down.Add(s);
        }

        var now = Clock.GetUtcNow();
        var memoryState = Settle(recalled ?? [], outcome, ledger, ids, now);

        var report = new AnalystReport(
            new FindingTarget(ids.Target, await TargetNameAsync(ids.Target, graph).ConfigureAwait(false)),
            ids.CorrelationId,
            ids.ExecutionId,
            now,
            SpansOf(ledger),
            outcome.Narrative,
            memoryState.Items(ItemKind.Proven),
            memoryState.Items(ItemKind.StillProven),
            memoryState.Items(ItemKind.Open),
            memoryState.Items(ItemKind.Resolved),
            memoryState.Items(ItemKind.Disproved),
            memoryState.Items(ItemKind.Expired),
            rules,
            [.. down],
            outcome.LimitReached,
            new ReportUsage(outcome.Turns, outcome.InputTokens, outcome.OutputTokens, (int)(now - started).TotalSeconds));

        if (recalled is null)
        {
            logger.LogWarning("Analyst memory was unreachable at recall; this run's memory is not written.");
        }
        else
        {
            await WriteMemoryAsync(memoryState, snapshot, report, ids, now, ct).ConfigureAwait(false);
        }

        return report;
    }

    // ---------------------------------------------------------------------------------------------
    // Seeding
    // ---------------------------------------------------------------------------------------------

    private async Task SeedAsync(PanelScope scope, TimeRange range, ReadingLedger ledger, ISet<string> down, CancellationToken ct)
    {
        // In parallel (one hung source must not cost 20 s per panel), minted afterwards in registry
        // order so reading ids are deterministic.
        var descriptors = panels.All;
        var reads = descriptors.Select(d => ReadPanelAsync(d.PanelId, scope, range, ct)).ToArray();
        var unfinished = LineageAsync(() => lineage.UnfinishedAsync(scope.WorkflowId, range, UnfinishedAfter, ct));
        var reasons = LineageAsync(() => lineage.ReasonsAsync(scope.WorkflowId, range, ct));

        await Task.WhenAll(new List<Task>(reads) { unfinished, reasons }).ConfigureAwait(false);

        for (var i = 0; i < descriptors.Count; i++)
        {
            if (reads[i].Result is { } reading)
            {
                ledger.Add(SourceOf(reading.Layer), descriptors[i].PanelId, range.From, range.To, reading.ValueJson);
            }
            else
            {
                down.Add(SourceOf(descriptors[i].Layer));
            }
        }

        if (unfinished.Result is { } n)
        {
            ledger.Add("lineage", "lineage:unfinished", range.From, range.To, new JsonObject { ["unfinished"] = n.Value }.ToJsonString(Json));
        }

        if (reasons.Result is { } list)
        {
            var array = new JsonArray([.. list.Value.Select(r => (JsonNode)new JsonObject
            {
                ["reason"] = r.Reason, ["firstSeen"] = r.FirstSeen.ToString("O"), ["count"] = r.Count,
            })]);
            ledger.Add("lineage", "lineage:reasons", range.From, range.To, array.ToJsonString(Json));
        }

        if (unfinished.Result is null || reasons.Result is null)
        {
            down.Add("elastic");
        }
    }

    /// <summary>Null when the source is down. Any other exception is a programming error and surfaces.</summary>
    private async Task<PanelReading?> ReadPanelAsync(string panelId, PanelScope scope, TimeRange range, CancellationToken ct)
    {
        try
        {
            return await panels.ReadAsync(panelId, scope, range, ct).ConfigureAwait(false);
        }
        catch (PanelUnavailableException ex)
        {
            logger.LogWarning("seeding read of {Panel} failed: {Why}", panelId, ex.Message);
            return null;
        }
    }

    private async Task<Box<T>?> LineageAsync<T>(Func<Task<T>> read)
    {
        try
        {
            return new Box<T>(await read().ConfigureAwait(false));
        }
        catch (PanelUnavailableException ex)
        {
            logger.LogWarning("seeding lineage read failed: {Why}", ex.Message);
            return null;
        }
    }

    /// <summary>A non-null wrapper, so a value-type result can say "not read" as null.</summary>
    private sealed record Box<T>(T Value);

    private static string SourceOf(string layer) => layer == "ops" ? "prometheus" : "elastic";

    private static IReadOnlyList<TimeRange> SpansOf(ReadingLedger ledger)
        => [.. ledger.All.Where(r => r.From < r.To).Select(r => new TimeRange(r.From, r.To)).Distinct()
            .OrderBy(r => r.From).ThenBy(r => r.To)];

    // ---------------------------------------------------------------------------------------------
    // Memory after the loop
    // ---------------------------------------------------------------------------------------------

    private enum ItemKind { Proven, StillProven, Open, Resolved, Disproved, Expired }

    /// <summary>
    /// The memory as it stands after this run: recalled entries with this run's conclusions merged
    /// over them by id, aged, and projections checked. <see cref="Changed"/> are the entries to write.
    /// </summary>
    private sealed class Settled(
        IReadOnlyDictionary<Guid, Recalled> recalled,
        IReadOnlyList<MemoryEntry> aged,
        IReadOnlySet<Guid> examined,
        ReadingLedger ledger)
    {
        internal IReadOnlyDictionary<Guid, Recalled> Recalled => recalled;

        internal IReadOnlyList<MemoryEntry> Changed
            => [.. aged.Where(e => !recalled.TryGetValue(e.Id, out var r) || !Equals(r.Entry, e))];

        internal IReadOnlyList<ReportItem> Items(ItemKind kind)
            => [.. aged.Where(e => e.Kind == MemoryKind.Suspicion && KindOf(e) == kind).OrderBy(e => e.FirstSeen).Select(Item)];

        private ItemKind? KindOf(MemoryEntry e)
        {
            var before = recalled.TryGetValue(e.Id, out var r) ? r.Entry.State : null;
            return e.State switch
            {
                SuspicionState.Proven => before == SuspicionState.Proven ? ItemKind.StillProven : ItemKind.Proven,
                SuspicionState.Open => ItemKind.Open,
                SuspicionState.Resolved => ItemKind.Resolved,
                SuspicionState.Disproved => ItemKind.Disproved,
                SuspicionState.Expired => ItemKind.Expired,
                _ => null,
            };
        }

        private ReportItem Item(MemoryEntry e)
        {
            var reexamined = examined.Contains(e.Id);
            return new ReportItem(e.Id, e.Subject, e.State?.ToString() ?? "", e.Summary, e.FirstSeen, e.LastExamined,
                reexamined ? Evidence(e) : [], e.WhatWouldSettleIt, reexamined);
        }

        /// <summary>
        /// The readings this run cited for <paramref name="e"/>. Evidence summaries carried over from
        /// an earlier run (a conclusion citing nothing keeps the old ones) name ids of THAT run's
        /// ledger, and an id like "r3" exists in this one too: they are never resolved here.
        /// </summary>
        private IReadOnlyList<Reading> Evidence(MemoryEntry e)
        {
            if (recalled.TryGetValue(e.Id, out var r) && ReferenceEquals(r.Entry.EvidenceSummaries, e.EvidenceSummaries))
            {
                return [];
            }

            var cited = new List<Reading>();
            foreach (var summary in e.EvidenceSummaries)
            {
                var at = summary.IndexOf(':', StringComparison.Ordinal);
                if (at > 0 && ledger.Find(summary[..at]) is { } reading
                    && summary == $"{reading.Id}: {reading.Source}/{reading.Subject}")
                {
                    cited.Add(reading);
                }
            }

            return cited;
        }
    }

    private static Settled Settle(IReadOnlyList<Recalled> recalled, AgentOutcome outcome, ReadingLedger ledger, RunIds ids, DateTimeOffset now)
    {
        var byId = recalled.ToDictionary(r => r.Entry.Id);
        var updated = outcome.Updated.ToDictionary(e => e.Id);

        // The entries as they stand after the loop's Apply calls (Age expects exactly that).
        List<MemoryEntry> merged =
        [
            .. recalled.Select(r => updated.GetValueOrDefault(r.Entry.Id) ?? r.Entry),
            .. outcome.Updated.Where(e => !byId.ContainsKey(e.Id)),
        ];

        var examined = updated.Keys.ToHashSet();
        var aged = MemoryLifecycle.Age(merged, examined, ids, now);

        // Guard 5: a due projection is compared with what happened, from this run's fresh reading.
        var actual = ledger.All.LastOrDefault(r => r.Subject == "memory-vs-limit");
        if (actual is not null)
        {
            aged = [.. aged.Select(e => e.Kind == MemoryKind.Projection && e.ProjectionHit is null
                ? MemoryLifecycle.CheckProjection(e, actual, now)
                : e)];
        }

        return new Settled(byId, aged, examined, ledger);
    }

    private async Task WriteMemoryAsync(
        Settled state, HealthSnapshot snapshot, AnalystReport report, RunIds ids, DateTimeOffset now, CancellationToken ct)
    {
        foreach (var entry in state.Changed)
        {
            // Guard 3: an entry from recall is updated under its own id and version, never duplicated.
            var previous = state.Recalled.GetValueOrDefault(entry.Id);
            Func<MemoryEntry, MemoryEntry>? reapply = previous is null ? null : current => Reapply(previous.Entry, entry, current);
            await MemoryCallAsync(c => memory.UpsertAsync(entry, previous, reapply, c), $"write {entry.Id:D}", ct).ConfigureAwait(false);
        }

        var healthEntry = new MemoryEntry(Guid.NewGuid(), MemoryKind.HealthSnapshot, ids.Target, ids.Monitor, ids.CorrelationId,
            ids.ExecutionId, snapshot.At, snapshot.At, null, "health", JsonSerializer.Serialize(snapshot, Json), null, [], 0, null, null, null);
        await MemoryCallAsync(c => memory.UpsertAsync(healthEntry, null, null, c), "write health snapshot", ct).ConfigureAwait(false);

        IEnumerable<string> Lines(string section, IReadOnlyList<ReportItem> items) => items.Select(i => $"{section}: {i.Subject}");
        var reportEntry = new MemoryEntry(Guid.NewGuid(), MemoryKind.Report, ids.Target, ids.Monitor, ids.CorrelationId,
            ids.ExecutionId, now, now, null, "report",
            report.Narrative ?? "(no narrative: a limit ended the run before the model finished)", null,
            [.. Lines("proven", report.Proven), .. Lines("still proven", report.StillProven), .. Lines("open", report.Open),
             .. Lines("resolved", report.Resolved), .. Lines("disproved", report.Disproved), .. Lines("expired", report.Expired)],
            0, null, null, null);
        await MemoryCallAsync(c => memory.UpsertAsync(reportEntry, null, null, c), "write report", ct).ConfigureAwait(false);
    }

    /// <summary>
    /// Re-applies this run's change (<paramref name="original"/> to <paramref name="ours"/>) onto the
    /// document another run wrote meanwhile: a field this run left alone keeps the other run's value.
    /// A suspicion the other run made final stays final.
    /// </summary>
    internal static MemoryEntry Reapply(MemoryEntry original, MemoryEntry ours, MemoryEntry current)
    {
        if (current.State is SuspicionState.Resolved or SuspicionState.Disproved or SuspicionState.Expired
            && current.State != original.State)
        {
            return current;
        }

        static T Pick<T>(T before, T mine, T theirs) => EqualityComparer<T>.Default.Equals(before, mine) ? theirs : mine;

        return current with
        {
            MonitorWorkflowId = ours.MonitorWorkflowId,
            CorrelationId = ours.CorrelationId,
            ExecutionId = ours.ExecutionId,
            LastExamined = ours.LastExamined > current.LastExamined ? ours.LastExamined : current.LastExamined,
            State = Pick(original.State, ours.State, current.State),
            Subject = Pick(original.Subject, ours.Subject, current.Subject),
            Summary = Pick(original.Summary, ours.Summary, current.Summary),
            WhatWouldSettleIt = Pick(original.WhatWouldSettleIt, ours.WhatWouldSettleIt, current.WhatWouldSettleIt),
            EvidenceSummaries = ReferenceEquals(original.EvidenceSummaries, ours.EvidenceSummaries)
                ? current.EvidenceSummaries
                : ours.EvidenceSummaries,
            RunsOpen = current.RunsOpen + (ours.RunsOpen - original.RunsOpen),
            DueAt = Pick(original.DueAt, ours.DueAt, current.DueAt),
            ProjectionHit = Pick(original.ProjectionHit, ours.ProjectionHit, current.ProjectionHit),
            CitesLeadId = Pick(original.CitesLeadId, ours.CitesLeadId, current.CitesLeadId),
        };
    }

    /// <summary>
    /// One memory call under its own <see cref="MemoryCallBudget"/>, linked only to the dispatch's token.
    /// Running out of that budget is memory being slow: logged, never a failed step. The store itself
    /// catches every other fault.
    /// </summary>
    private async Task<T?> MemoryCallAsync<T>(Func<CancellationToken, Task<T>> call, string what, CancellationToken ct)
    {
        using var budget = new CancellationTokenSource(MemoryCallBudget, Clock);
        using var linked = CancellationTokenSource.CreateLinkedTokenSource(ct, budget.Token);
        try
        {
            return await call(linked.Token).ConfigureAwait(false);
        }
        catch (OperationCanceledException) when (!ct.IsCancellationRequested)
        {
            logger.LogWarning("Analyst memory {What} ran past {Budget}; skipped.", what, MemoryCallBudget);
            return default;
        }
    }

    /// <summary>
    /// The target's name: from the graph's names, else from L2, else null. A name is a convenience; a
    /// missing key or an unreachable store never costs the report.
    /// </summary>
    private async Task<string?> TargetNameAsync(Guid workflowId, RunningGraph? graph)
    {
        if (graph is not null && graph.Names.TryGetValue(workflowId, out var known))
        {
            return known;
        }

        if (names is null)
        {
            return null;
        }

        try
        {
            var found = await names
                .ReadNamesAsync([new EntityRef(L2EntityKind.Workflow, workflowId)])
                .WaitAsync(TimeSpan.FromSeconds(2))
                .ConfigureAwait(false);

            return found.TryGetValue(workflowId, out var name) ? name : null;
        }
        catch (Exception ex) when (ex is not OutOfMemoryException)
        {
            logger.LogWarning(ex, "the target workflow's name could not be read; the report carries its id only");
            return null;
        }
    }
}
