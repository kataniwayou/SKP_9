using System.Globalization;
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
        else
        {
            // A behaviour unconfirmed for 72 h has expired: it is not offered to the model as a lead
            // (and, not being in this run's set, it is not written back either).
            recalled = [.. recalled.Where(r => !(r.Entry.Kind == MemoryKind.Behaviour
                && started - r.Entry.LastExamined >= MemoryLifecycle.BehaviourLife))];
        }

        // The seeding pass: every panel, plus the two lineage reads, over the last 6 h, into this run's ledger.
        var ledger = new ReadingLedger();
        var seedRange = new TimeRange(started - SeedSpan, started);
        await SeedAsync(scope, seedRange, ledger, down, ct).ConfigureAwait(false);

        // A snapshot Redis could not fully read is not citable: an unread processor is unknown, and a
        // reading of it could stand as evidence of "unhealthy". The model can call read_health later.
        var healthReading = snapshot.Unavailable is null
            ? ledger.Add("redis", "health", snapshot.At, snapshot.At, JsonSerializer.Serialize(snapshot, Json))
            : null;

        if (EvidenceSources.All(down.Contains))
        {
            throw new FailedException(NoSourceReachable);
        }

        var byPanel = ledger.All.GroupBy(r => r.Subject, StringComparer.Ordinal)
            .ToDictionary(g => g.Key, g => g.Last(), StringComparer.Ordinal);
        // Rule breaks rest on a citable reading; with no health reading, health's own rules (#15, #16)
        // would cite nothing and are left out.
        IReadOnlyList<RuleBreak> rules = [.. SeedFlags.Rules(byPanel, snapshot, healthReading?.Id ?? "")
            .Where(r => r.ReadingId.Length > 0)];
        var seeds = SeedFlags.Statistics(byPanel);

        var outcome = await new AgentLoop(model, panels, lineage, health, Clock)
            .RunAsync(new AgentInput(ids, scope, briefing, snapshot, rules, seeds, recalled, ledger), ct)
            .ConfigureAwait(false);
        foreach (var s in outcome.UnavailableSources)
        {
            down.Add(s);
        }

        var now = Clock.GetUtcNow();
        var memoryState = Settle(recalled ?? [], outcome, seeds, ledger, ids, now);
        var proven = memoryState.Items(ItemKind.Proven);
        var stillProven = memoryState.Items(ItemKind.StillProven);
        var open = memoryState.Items(ItemKind.Open);
        var resolved = memoryState.Items(ItemKind.Resolved);
        var disproved = memoryState.Items(ItemKind.Disproved);
        var expired = memoryState.Items(ItemKind.Expired);

        // Each cited reading once, in mint order.
        var cited = new[] { proven, stillProven, open, resolved, disproved, expired }
            .SelectMany(items => items).SelectMany(i => i.EvidenceIds)
            .Concat(rules.Select(r => r.ReadingId))
            .ToHashSet(StringComparer.Ordinal);
        IReadOnlyList<ReportReading> readings = [.. ledger.All.Where(r => cited.Contains(r.Id)).Select(ReportReading.Of)];

        var report = new AnalystReport(
            new FindingTarget(ids.Target, await TargetNameAsync(ids.Target, graph).ConfigureAwait(false)),
            ids.CorrelationId,
            ids.ExecutionId,
            now,
            SpansOf(ledger),
            outcome.Narrative,
            proven,
            stillProven,
            open,
            resolved,
            disproved,
            expired,
            rules,
            [.. down],
            outcome.LimitReached,
            new ReportUsage(outcome.Turns, outcome.InputTokens, outcome.OutputTokens, (int)(now - started).TotalSeconds),
            readings);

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
    /// The memory as it stands after this run: recalled entries with this run's conclusions, remembered
    /// behaviours/trends and code-written projections merged over them by id, aged, and due projections
    /// checked. <see cref="Changed"/> are the entries to write.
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
                reexamined ? EvidenceIds(e) : [], e.WhatWouldSettleIt, reexamined);
        }

        /// <summary>
        /// The ids of the readings this run cited for <paramref name="e"/>, once each. Evidence summaries
        /// carried over from an earlier run (a conclusion citing nothing keeps the old ones) name ids of
        /// THAT run's ledger, and an id like "r3" exists in this one too: they are never resolved here.
        /// </summary>
        private IReadOnlyList<string> EvidenceIds(MemoryEntry e)
        {
            if (recalled.TryGetValue(e.Id, out var r) && ReferenceEquals(r.Entry.EvidenceSummaries, e.EvidenceSummaries))
            {
                return [];
            }

            var cited = new List<string>();
            foreach (var summary in e.EvidenceSummaries)
            {
                var at = summary.IndexOf(':', StringComparison.Ordinal);
                if (at > 0 && ledger.Find(summary[..at]) is { } reading
                    && summary == Summary(reading) && !cited.Contains(reading.Id, StringComparer.Ordinal))
                {
                    cited.Add(reading.Id);
                }
            }

            return cited;
        }
    }

    /// <summary>How an entry names a reading it rests on (MemoryLifecycle's convention).</summary>
    private static string Summary(Reading r) => $"{r.Id}: {r.Source}/{r.Subject}";

    private static Settled Settle(
        IReadOnlyList<Recalled> recalled, AgentOutcome outcome, IReadOnlyList<Seed> seeds, ReadingLedger ledger,
        RunIds ids, DateTimeOffset now)
    {
        var byId = recalled.ToDictionary(r => r.Entry.Id);
        var updated = outcome.Updated.ToDictionary(e => e.Id);
        foreach (var p in Projections(recalled, seeds, ledger, ids, now))
        {
            updated[p.Id] = p;
        }

        // The entries as they stand after this run's changes (Age expects exactly that).
        List<MemoryEntry> merged =
        [
            .. recalled.Select(r => updated.GetValueOrDefault(r.Entry.Id) ?? r.Entry),
            .. updated.Values.Where(e => !byId.ContainsKey(e.Id)),
        ];

        var examined = outcome.Updated.Select(e => e.Id).ToHashSet();
        var aged = MemoryLifecycle.Age(merged, examined, ids, now);

        // Guard 5: a due projection is compared with what happened, from this run's fresh reading of
        // the same series.
        var memoryReading = ledger.All.LastOrDefault(r => r.Subject == MemoryPanel);
        if (memoryReading is not null)
        {
            aged = [.. aged.Select(e => e.Kind == MemoryKind.Projection && e.ProjectionHit is null
                    && e.DueAt is { } due && now >= due && SeriesReading(memoryReading, e.Subject) is { } actual
                ? MemoryLifecycle.CheckProjection(e, actual, now)
                : e)];
        }

        return new Settled(byId, aged, examined, ledger);
    }

    private const string MemoryPanel = "memory-vs-limit";

    /// <summary>
    /// The projections this run's seeds make, written by code (never the model): one per subject, due
    /// at now + time to limit, carrying "limit=&lt;value&gt;" and the seed's reading. A recalled projection
    /// of the same subject that is not yet due is moved rather than duplicated.
    /// </summary>
    private static IEnumerable<MemoryEntry> Projections(
        IReadOnlyList<Recalled> recalled, IReadOnlyList<Seed> seeds, ReadingLedger ledger, RunIds ids, DateTimeOffset now)
    {
        foreach (var seed in seeds.Where(s => s.Kind == "projection" && s.TimeToLimit > TimeSpan.Zero && s.Limit is not null)
                     .DistinctBy(s => s.Subject, StringComparer.Ordinal))
        {
            var due = now + seed.TimeToLimit!.Value;
            var evidence = new List<string>
            {
                MemoryLifecycle.LimitPrefix + seed.Limit!.Value.ToString("R", CultureInfo.InvariantCulture),
            };
            if (ledger.Find(seed.ReadingId) is { } r)
            {
                evidence.Add(Summary(r));
            }

            var pending = recalled.Select(x => x.Entry).FirstOrDefault(e => e.Kind == MemoryKind.Projection
                && e.Subject == seed.Subject && e.ProjectionHit is null && e.DueAt > now);
            yield return pending is not null
                ? pending with
                {
                    MonitorWorkflowId = ids.Monitor, CorrelationId = ids.CorrelationId, ExecutionId = ids.ExecutionId,
                    LastExamined = now, DueAt = due, Summary = seed.What, EvidenceSummaries = evidence,
                }
                : new MemoryEntry(Guid.NewGuid(), MemoryKind.Projection, ids.Target, ids.Monitor, ids.CorrelationId,
                    ids.ExecutionId, now, now, null, seed.Subject, seed.What, null, evidence, 0, due, null, null);
        }
    }

    /// <summary>
    /// The memory-vs-limit reading narrowed to the one series a projection's subject names
    /// ("memory-vs-limit &lt;labels&gt;", labels as SeedFlags joins them), so the check reads that
    /// replica's charge, not another series' last point. Null when the series is not in the reading.
    /// </summary>
    private static Reading? SeriesReading(Reading reading, string subject)
    {
        var prefix = MemoryPanel + " ";
        if (!subject.StartsWith(prefix, StringComparison.Ordinal))
        {
            return null;
        }

        var name = subject[prefix.Length..];
        try
        {
            if (JsonNode.Parse(reading.ValueJson)?["series"] is not JsonArray series)
            {
                return null;
            }

            var kept = new JsonArray();
            foreach (var s in series)
            {
                var labels = s?["labels"] as JsonObject;
                var label = labels is null || labels.Count == 0
                    ? "(unlabelled)"
                    : string.Join(",", labels.Select(kv => $"{kv.Key}={kv.Value}"));
                if (label == name)
                {
                    kept.Add(s!.DeepClone());
                }
            }

            return kept.Count == 0
                ? null
                : reading with { ValueJson = new JsonObject { ["series"] = kept }.ToJsonString() };
        }
        catch (JsonException)
        {
            return null;
        }
    }

    private async Task WriteMemoryAsync(
        Settled state, HealthSnapshot snapshot, AnalystReport report, RunIds ids, DateTimeOffset now, CancellationToken ct)
    {
        var writes = new List<(MemoryEntry Entry, Recalled? Previous, Func<MemoryEntry, MemoryEntry>? Reapply)>();
        foreach (var entry in state.Changed)
        {
            // Guard 3: an entry from recall is updated under its own id and version, never duplicated.
            var previous = state.Recalled.GetValueOrDefault(entry.Id);
            writes.Add((entry, previous, previous is null ? null : current => Reapply(previous.Entry, entry, current)));
        }

        writes.Add((new MemoryEntry(Guid.NewGuid(), MemoryKind.HealthSnapshot, ids.Target, ids.Monitor, ids.CorrelationId,
            ids.ExecutionId, snapshot.At, snapshot.At, null, "health", JsonSerializer.Serialize(snapshot, Json), null, [], 0, null, null, null),
            null, null));

        IEnumerable<string> Lines(string section, IReadOnlyList<ReportItem> items) => items.Select(i => $"{section}: {i.Subject}");
        writes.Add((new MemoryEntry(Guid.NewGuid(), MemoryKind.Report, ids.Target, ids.Monitor, ids.CorrelationId,
            ids.ExecutionId, now, now, null, "report",
            report.Narrative ?? "(no narrative: a limit ended the run before the model finished)", null,
            [.. Lines("proven", report.Proven), .. Lines("still proven", report.StillProven), .. Lines("open", report.Open),
             .. Lines("resolved", report.Resolved), .. Lines("disproved", report.Disproved), .. Lines("expired", report.Expired)],
            0, null, null, null), null, null));

        // In parallel under ONE budget for all of them, so a degraded Elasticsearch costs the run at most
        // MemoryCallBudget here, never one budget per entry (which could push it past the 300 s cron).
        using var budget = new CancellationTokenSource(MemoryCallBudget, Clock);
        using var linked = CancellationTokenSource.CreateLinkedTokenSource(ct, budget.Token);
        await Task.WhenAll(writes.Select(w => WriteAsync(w.Entry, w.Previous, w.Reapply, linked.Token, ct))).ConfigureAwait(false);
    }

    private async Task WriteAsync(
        MemoryEntry entry, Recalled? previous, Func<MemoryEntry, MemoryEntry>? reapply, CancellationToken budget, CancellationToken ct)
    {
        try
        {
            await memory.UpsertAsync(entry, previous, reapply, budget).ConfigureAwait(false);
        }
        catch (OperationCanceledException) when (!ct.IsCancellationRequested)
        {
            logger.LogWarning("Analyst memory write for {Id} ran past the {Budget} write budget; skipped.", entry.Id, MemoryCallBudget);
        }
    }

    /// <summary>
    /// Re-applies this run's change (<paramref name="original"/> to <paramref name="ours"/>) onto the
    /// document an overlapping run wrote meanwhile. <b>If that run changed the state, its state wins</b>
    /// (a Proven it wrote must not be overwritten by this run's system-set Expired), and with it its
    /// summary, what would settle it and its evidence. Either way RunsOpen and LastExamined take the
    /// larger value, and the run ids become this run's.
    /// </summary>
    internal static MemoryEntry Reapply(MemoryEntry original, MemoryEntry ours, MemoryEntry current)
    {
        ArgumentNullException.ThrowIfNull(original);
        ArgumentNullException.ThrowIfNull(ours);
        ArgumentNullException.ThrowIfNull(current);

        static T Pick<T>(T before, T mine, T theirs) => EqualityComparer<T>.Default.Equals(before, mine) ? theirs : mine;

        var theirsChangedState = current.State != original.State;
        return current with
        {
            MonitorWorkflowId = ours.MonitorWorkflowId,
            CorrelationId = ours.CorrelationId,
            ExecutionId = ours.ExecutionId,
            LastExamined = ours.LastExamined > current.LastExamined ? ours.LastExamined : current.LastExamined,
            RunsOpen = Math.Max(ours.RunsOpen, current.RunsOpen),
            State = theirsChangedState ? current.State : ours.State,
            Summary = theirsChangedState ? current.Summary : Pick(original.Summary, ours.Summary, current.Summary),
            WhatWouldSettleIt = theirsChangedState
                ? current.WhatWouldSettleIt
                : Pick(original.WhatWouldSettleIt, ours.WhatWouldSettleIt, current.WhatWouldSettleIt),
            EvidenceSummaries = theirsChangedState || ReferenceEquals(original.EvidenceSummaries, ours.EvidenceSummaries)
                ? current.EvidenceSummaries
                : ours.EvidenceSummaries,
            Subject = Pick(original.Subject, ours.Subject, current.Subject),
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
