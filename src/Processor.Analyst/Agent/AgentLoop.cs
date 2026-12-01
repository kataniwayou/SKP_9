using System.Text.Encodings.Web;
using System.Text.Json;
using System.Text.Json.Nodes;
using System.Text.Json.Serialization;
using BaseProcessor.Core.Processing;
using Processor.Analyst.Graph;
using Processor.Analyst.Health;
using Processor.Analyst.Lineage;
using Processor.Analyst.Memory;
using Processor.Analyst.Model;
using Processor.Analyst.Panels;
using Processor.Analyst.Readings;
using Processor.Analyst.Seeds;

namespace Processor.Analyst.Agent;

/// <summary>
/// What one run hands the loop. <paramref name="Memory"/> null means memory could not be read (the run
/// starts fresh). <paramref name="Ledger"/> already holds the readings the rules and seeds were computed
/// from; the loop adds every read it makes. <paramref name="Sources"/> is the run's tally of evidence
/// reads (the seeding pass's already in it); the loop adds its own. Null: the loop keeps its own.
/// </summary>
internal sealed record AgentInput(
    RunIds Ids,
    PanelScope Scope,
    GraphBriefing Graph,
    HealthSnapshot Health,
    IReadOnlyList<RuleBreak> Rules,
    IReadOnlyList<Seed> Seeds,
    IReadOnlyList<Recalled>? Memory,
    ReadingLedger Ledger,
    SourceTally? Sources = null,
    IReadOnlyList<MemoryEntry>? RecentlyClosed = null);

/// <summary>
/// How the loop ended. <paramref name="Updated"/> is every memory entry a conclusion or a remember changed or opened,
/// latest version, in first-concluded order (ageing is the caller's). <paramref name="UnavailableSources"/>
/// are the sources ("elastic", "prometheus", "redis") every read of which failed, seeding included when
/// the tally was shared. <paramref name="LimitReached"/> is true when a limit ended the run: the loop then
/// spent its last turn offering only <c>finish</c>, and <paramref name="Narrative"/> is that turn's
/// narrative, or null when even that turn did not fit. Not a failure.
/// </summary>
internal sealed record AgentOutcome(
    IReadOnlyList<MemoryEntry> Updated,
    IReadOnlyList<string> Rejections,
    string? Narrative,
    IReadOnlyList<string> UnavailableSources,
    bool LimitReached,
    int Turns,
    long InputTokens,
    long OutputTokens);

/// <summary>
/// The light agent (spec §6): one tool loop in which the model suspects, investigates over spans it
/// chooses and concludes. Code does every read, mints every reading id, and accepts a conclusion only
/// through <see cref="MemoryLifecycle.Apply"/>, which refuses any id this run did not mint.
/// <para>
/// A source that cannot be read is a tool error and the loop goes on. A limit (turns, tokens, wall
/// clock) ends the run normally. Only the model being unreachable fails it (<see cref="FailedException"/>).
/// </para>
/// </summary>
internal sealed class AgentLoop(
    IAnalystModel model, IPanelReader panels, ILineageSource lineage, IHealthSource health, TimeProvider clock)
{
    internal static readonly TimeSpan Lookback = TimeSpan.FromDays(30);

    internal const string Nudge =
        "Your reply called no tool. Every turn must call at least one tool; call " + AgentTools.Finish
        + " with your narrative to end the run.";

    private static readonly JsonSerializerOptions Json = new(JsonSerializerDefaults.Web)
    {
        Encoder = JavaScriptEncoder.UnsafeRelaxedJsonEscaping,
        Converters = { new JsonStringEnumConverter() },
    };

    /// <summary>A call never takes less than this in practice: the wall-clock reserve for the forced last turn.</summary>
    internal static readonly TimeSpan MinCallReserve = TimeSpan.FromSeconds(60);

    /// <summary>Conservative characters per token for estimating the next turn's input.</summary>
    private const int CharsPerToken = 3;

    internal const string BudgetEnding =
        "The run's budget (turns, tokens or time) is ending: this is your last turn. Call " + AgentTools.Finish
        + " now with your narrative of what you concluded; no other tool is available.";

    /// <param name="wallClock">This run's wall clock, at most <see cref="AgentLimits.WallClock"/> (the
    /// caller's whole-run deadline may leave less). Null: the full limit.</param>
    public async Task<AgentOutcome> RunAsync(AgentInput input, CancellationToken ct, TimeSpan? wallClock = null)
    {
        ArgumentNullException.ThrowIfNull(input);

        var run = new RunState(input);
        var tools = AgentTools.Specs(panels.All);
        var finishOnly = tools.Where(t => t.Name == AgentTools.Finish).ToArray();
        var start = clock.GetUtcNow();
        var budget = wallClock is { } w && w < AgentLimits.WallClock ? w : AgentLimits.WallClock;
        if (budget <= TimeSpan.Zero)
        {
            return new AgentOutcome(run.Updated, run.Rejections, null, run.Sources.Down, LimitReached: true, 0, 0, 0);
        }

        var transcript = new List<ModelTurn> { new(ModelRole.User, AgentPrompt.FirstTurn(input, start), [], []) };

        // Bounds a single model call or read too, not only the gap between turns (the model client has
        // no timeout of its own). `ct` stays untouched so a caller's cancellation is told apart.
        using var deadline = new CancellationTokenSource(budget, clock);
        using var linked = CancellationTokenSource.CreateLinkedTokenSource(ct, deadline.Token);
        var runCt = linked.Token;

        var turns = 0;
        long inTokens = 0, outTokens = 0;
        string? narrative = null;
        var limitReached = false;

        // For the next turn's estimate: its input is about the last input, plus the last output, plus
        // whatever went back since.
        long lastIn = 0, lastOut = 0, maxOut = 0;
        long pendingChars = transcript[0].Text!.Length;
        var slowest = TimeSpan.Zero;

        try
        {
            while (narrative is null)
            {
                var remaining = budget - (clock.GetUtcNow() - start);
                if (remaining <= TimeSpan.Zero)
                {
                    limitReached = true;
                    break;
                }

                // The last turn is the one after which no further turn would fit (turns, tokens: this turn
                // and one more of the same size; time: this turn and the final turn, each as slow as the
                // slowest call so far, at least a minute -- live 2026-12-01 a 94 s turn was allowed with
                // 113 s left and the final turn then had 13 s). It offers only finish, so a limit never
                // ends the run without the model's narrative.
                var estimate = lastIn + lastOut + (pendingChars / CharsPerToken) + maxOut;
                if (turns + 1 >= AgentLimits.MaxTurns
                    || inTokens + outTokens + (2 * estimate) > AgentLimits.MaxTokens
                    || remaining < 2 * (slowest > MinCallReserve ? slowest : MinCallReserve))
                {
                    limitReached = true;
                    var final = await FinalTurnAsync(transcript, finishOnly, runCt, ct, deadline).ConfigureAwait(false);
                    turns++;
                    inTokens += final.InputTokens;
                    outTokens += final.OutputTokens;
                    narrative = NarrativeOf(final);
                    break;
                }

                var called = clock.GetUtcNow();
                var reply = await SendAsync(transcript, tools, runCt, ct, deadline).ConfigureAwait(false);
                var took = clock.GetUtcNow() - called;
                slowest = took > slowest ? took : slowest;

                turns++;
                inTokens += reply.InputTokens;
                outTokens += reply.OutputTokens;
                lastIn = reply.InputTokens;
                lastOut = reply.OutputTokens;
                maxOut = Math.Max(maxOut, reply.OutputTokens);

                if (reply.ToolCalls.Count == 0)
                {
                    if (!string.IsNullOrWhiteSpace(reply.Text))
                    {
                        transcript.Add(new ModelTurn(ModelRole.Assistant, reply.Text, [], []));
                    }

                    transcript.Add(new ModelTurn(ModelRole.User, Nudge, [], []));
                    pendingChars = Nudge.Length;
                    continue;
                }

                // Unchanged, so ProviderEcho round-trips.
                transcript.Add(new ModelTurn(ModelRole.Assistant, reply.Text, reply.ToolCalls, []));

                // Every result of one reply goes back in ONE user turn.
                var results = new List<ModelToolResult>(reply.ToolCalls.Count);
                foreach (var call in reply.ToolCalls)
                {
                    if (narrative is not null)
                    {
                        results.Add(new ModelToolResult(call.CallId, "not run: the run already finished", IsError: true));
                        continue;
                    }

                    var (result, finished) = await ExecuteAsync(call, run, runCt).ConfigureAwait(false);
                    results.Add(result);
                    narrative ??= finished;
                }

                transcript.Add(new ModelTurn(ModelRole.User, null, [], results));
                pendingChars = results.Sum(r => (long)r.Content.Length);
            }
        }
        catch (OperationCanceledException) when (deadline.IsCancellationRequested && !ct.IsCancellationRequested)
        {
            // The wall clock ran out mid-call or mid-read: a limit, not a failure.
            limitReached = true;
        }

        return new AgentOutcome(
            run.Updated, run.Rejections, narrative, run.Sources.Down, limitReached || narrative is null,
            turns, inTokens, outTokens);
    }

    private async Task<ModelReply> SendAsync(
        IReadOnlyList<ModelTurn> transcript, IReadOnlyList<ToolSpec> tools, CancellationToken runCt,
        CancellationToken ct, CancellationTokenSource deadline)
    {
        try
        {
            return await model.SendAsync(AgentPrompt.System, transcript, tools, runCt).ConfigureAwait(false);
        }
        catch (OperationCanceledException) when (ct.IsCancellationRequested || deadline.IsCancellationRequested)
        {
            throw;
        }
        catch (Exception ex) when (ex is not OutOfMemoryException)
        {
            throw new FailedException($"the model could not be reached: {ex.Message}", ex);
        }
    }

    /// <summary>The forced last turn: the budget message rides on the last user turn, and only finish is offered.</summary>
    private Task<ModelReply> FinalTurnAsync(
        List<ModelTurn> transcript, IReadOnlyList<ToolSpec> finishOnly, CancellationToken runCt,
        CancellationToken ct, CancellationTokenSource deadline)
    {
        var last = transcript[^1];
        if (last.Role == ModelRole.User)
        {
            transcript[^1] = last with
            {
                Text = string.IsNullOrEmpty(last.Text) ? BudgetEnding : last.Text + "\n\n" + BudgetEnding,
            };
        }
        else
        {
            transcript.Add(new ModelTurn(ModelRole.User, BudgetEnding, [], []));
        }

        return SendAsync(transcript, finishOnly, runCt, ct, deadline);
    }

    /// <summary>The narrative of the forced last turn: its finish call's, else its text, else null.</summary>
    private static string? NarrativeOf(ModelReply reply)
    {
        foreach (var call in reply.ToolCalls.Where(c => c.ToolName == AgentTools.Finish))
        {
            if (AgentTools.Bind(call).Input is FinishInput f)
            {
                return f.Narrative;
            }
        }

        return string.IsNullOrWhiteSpace(reply.Text) ? null : reply.Text.Trim();
    }

    private async Task<(ModelToolResult Result, string? Narrative)> ExecuteAsync(ModelToolCall call, RunState run, CancellationToken ct)
    {
        var (bound, error) = AgentTools.Bind(call);
        if (error is not null)
        {
            return (Error(call, error), null);
        }

        var now = clock.GetUtcNow();
        return bound switch
        {
            ReadPanelInput p => (await ReadPanelAsync(call, p, run, now, ct).ConfigureAwait(false), null),
            TraceLineageInput l => (await TraceAsync(call, l, run, now, ct).ConfigureAwait(false), null),
            ReadHealthInput => (await ReadHealthAsync(call, run, now, ct).ConfigureAwait(false), null),
            ReadGraphInput => (ReadGraph(call, run, now), null),
            RecallInput => (Recall(call, run), null),
            ConcludeInput c => (Conclude(call, c, run, now), null),
            RememberInput m => (RememberEntry(call, m, run, now), null),
            FinishInput f => Finish(call, f, run),
            _ => (Error(call, $"unhandled tool '{call.ToolName}'"), null),
        };
    }

    /// <summary>
    /// The first finish of a run is rejected while a remembered open or proven suspicion has not been
    /// concluded this run (user ruling 2026-12-01: twice live the narrative called suspicions "updated"
    /// or "resolved" with no conclude call, so memory and report disagreed). Only once: a second finish
    /// is accepted, and the forced final turn never comes here, so a limit still ends with a narrative.
    /// </summary>
    private static (ModelToolResult Result, string? Narrative) Finish(ModelToolCall call, FinishInput f, RunState run)
    {
        if (!run.FinishRejected)
        {
            var concluded = run.Updated.Select(e => e.Id).ToHashSet();
            var pending = (run.Input.Memory ?? []).Select(r => r.Entry)
                .Where(e => e.Kind == MemoryKind.Suspicion && e.State is SuspicionState.Open or SuspicionState.Proven
                    && !concluded.Contains(e.Id))
                .ToArray();
            if (pending.Length > 0)
            {
                run.FinishRejected = true;
                var list = string.Join(", ", pending.Select(e => $"{e.Id.ToString("D")[..8]} ({e.State?.ToString().ToLowerInvariant()}: {e.Subject})"));
                return (Error(call, $"Not finished: {pending.Length} remembered suspicion(s) were not concluded this run: {list}. "
                    + "Conclude each by its suspicionId (proven, disproved, open, or resolved for a proven one), then call "
                    + $"{AgentTools.Finish} again."), null);
            }
        }

        return (new ModelToolResult(call.CallId, "finished", IsError: false), f.Narrative);
    }

    private async Task<ModelToolResult> ReadPanelAsync(ModelToolCall call, ReadPanelInput p, RunState run, DateTimeOffset now, CancellationToken ct)
    {
        if (!panels.All.Any(d => d.PanelId == p.PanelId))
        {
            return Error(call, $"unknown panel '{p.PanelId}'; panels: {string.Join(", ", panels.All.Select(d => d.PanelId).Order(StringComparer.Ordinal))}");
        }

        if (Clamp(p.From, p.To, now, out var range) is { } bad)
        {
            return Error(call, bad);
        }

        PanelReading reading;
        try
        {
            reading = await panels.ReadAsync(p.PanelId, run.Input.Scope, range, ct).ConfigureAwait(false);
        }
        catch (PanelUnavailableException ex)
        {
            run.Sources.Read(SourceOf(panels.Describe(p.PanelId).Layer), ok: false);
            return Error(call, $"{ex.Message}. That source is down for now; carry on with the others.");
        }

        run.Sources.Read(SourceOf(reading.Layer), ok: true);
        var minted = run.Input.Ledger.Add(SourceOf(reading.Layer), p.PanelId, range.From, range.To, reading.ValueJson);
        return Ok(call, new JsonObject
        {
            ["readingId"] = minted.Id,
            ["panelId"] = p.PanelId,
            ["layer"] = reading.Layer,
            ["from"] = range.From.ToString("O"),
            ["to"] = range.To.ToString("O"),
            ["sampleCount"] = reading.SampleCount,
            ["trust"] = JsonSerializer.SerializeToNode(reading.Trust, Json),
            ["value"] = Raw(reading.ValueJson),
        });
    }

    private async Task<ModelToolResult> TraceAsync(ModelToolCall call, TraceLineageInput l, RunState run, DateTimeOffset now, CancellationToken ct)
    {
        // A step that runs the Analyst is never traced: the Analyst is invisible to itself.
        if (run.Input.Scope.ExcludedStepIds.Contains(l.StepId))
        {
            return Error(call, $"step {l.StepId:D} runs the Analyst; it is not part of the workflow you investigate");
        }

        if (run.Input.Graph.Graph is { } g && !g.Steps.Any(s => s.StepId == l.StepId))
        {
            return Error(call, $"step {l.StepId:D} is not in the running graph");
        }

        if (Clamp(l.From, l.To, now, out var range) is { } bad)
        {
            return Error(call, bad);
        }

        LineageSummary summary;
        try
        {
            summary = await lineage.TraceAsync(new LineageRequest(run.Input.Scope.WorkflowId, l.StepId, l.Result, range), ct)
                .ConfigureAwait(false);
        }
        catch (Exception ex) when (ex is not (OperationCanceledException or OutOfMemoryException))
        {
            // Unreachable, or an answer of a shape the parser did not expect: either way not read.
            run.Sources.Read("elastic", ok: false);
            return Error(call, $"{ex.Message}. That source is down for now; carry on with the others.");
        }

        run.Sources.Read("elastic", ok: true);
        var value = new JsonObject
        {
            ["stepId"] = l.StepId.ToString("D"),
            ["result"] = l.Result,
            ["executions"] = summary.Executions,
            ["capped"] = summary.Capped,
            ["topReasonShare"] = summary.TopReasonShare,
            ["distinctReasons"] = summary.DistinctReasons,
            ["reasons"] = new JsonArray([.. summary.Reasons.Select(r => (JsonNode)new JsonObject { ["reason"] = r.Reason, ["count"] = r.Count })]),
            ["sample"] = new JsonArray([.. summary.Sample.Select(t => (JsonNode)new JsonObject
            {
                ["executionId"] = t.ExecutionId.ToString("D"),
                ["steps"] = new JsonArray([.. t.Steps.Select(s => (JsonNode)new JsonObject
                {
                    ["stepId"] = s.StepId.ToString("D"), ["result"] = s.Result, ["at"] = s.At.ToString("O"),
                })]),
            })]),
        };
        var valueJson = value.ToJsonString(Json);
        var minted = run.Input.Ledger.Add("lineage", $"lineage:{l.StepId:D}", range.From, range.To, valueJson);
        return Ok(call, new JsonObject
        {
            ["readingId"] = minted.Id,
            ["from"] = range.From.ToString("O"),
            ["to"] = range.To.ToString("O"),
            ["value"] = Raw(valueJson),
        });
    }

    private async Task<ModelToolResult> ReadHealthAsync(ModelToolCall call, RunState run, DateTimeOffset now, CancellationToken ct)
    {
        var snapshot = (await health.ReadAsync(run.Input.Graph, ct).ConfigureAwait(false)).Only(run.Input.Graph, run.Input.Scope.ProcessorIds);
        run.Sources.Read("redis", snapshot.Citable);
        if (!snapshot.Citable)
        {
            // Nothing was read: a reading of it would make every processor look unhealthy.
            return Error(call, "Redis could not be read; health is unknown, not unhealthy. Carry on with the others.");
        }

        var valueJson = JsonSerializer.Serialize(snapshot, Json);
        var minted = run.Input.Ledger.Add("redis", "health", now, now, valueJson);
        var result = new JsonObject { ["readingId"] = minted.Id, ["value"] = Raw(valueJson) };
        if (snapshot.Unavailable is not null)
        {
            result["note"] = "Redis could not be read for some processors: those are unread (unknown), not unhealthy.";
        }

        return Ok(call, result);
    }

    private static ModelToolResult ReadGraph(ModelToolCall call, RunState run, DateTimeOffset now)
    {
        var rendered = GraphRenderer.Render(run.Input.Graph);
        var minted = run.Input.Ledger.Add("redis", "graph", now, now, JsonSerializer.Serialize(new { rendered }, Json));
        return Ok(call, new JsonObject { ["readingId"] = minted.Id, ["graph"] = rendered });
    }

    private static ModelToolResult Recall(ModelToolCall call, RunState run)
    {
        var b = new System.Text.StringBuilder("Memory (leads, not evidence):\n");
        AgentPrompt.AppendMemory(b, run.Input.Memory);
        return new ModelToolResult(call.CallId, b.ToString(), IsError: false);
    }

    private static ModelToolResult Conclude(ModelToolCall call, ConcludeInput c, RunState run, DateTimeOffset now)
    {
        if (run.Accepted >= AgentLimits.MaxConclusionsPerRun)
        {
            return Error(call, $"the run already holds {AgentLimits.MaxConclusionsPerRun} conclusions, the most one run may make; call {AgentTools.Finish}");
        }

        string? lead = null;
        if (c.CitesLeadId is { } leadId)
        {
            if (run.Current(leadId) is null)
            {
                return Error(call, $"citesLeadId {AgentTools.LeadPrefix}{leadId:D} is not a remembered entry");
            }

            lead = leadId.ToString("D");
        }

        var existing = c.SuspicionId is { } id ? run.Current(id) : null;
        // A closed suspicion (expired unproven, or disproved) is not filed again as open or disproved within
        // the cooldown; a fresh proven conclusion is allowed (the problem may genuinely have appeared).
        if (existing is null && c.SuspicionId is null && c.Verdict != SuspicionState.Proven
            && MemoryLifecycle.Repeats(c.Subject, c.CitesLeadId, run.Input.RecentlyClosed ?? []) is { } closed)
        {
            var how = closed.State == SuspicionState.Disproved ? "was disproved" : "expired unproven";
            var why = $"this repeats suspicion {closed.Id:D} (\"{closed.Subject}\"), which {how} at "
                + $"{closed.LastExamined:O}; until {closed.LastExamined + MemoryLifecycle.ReopenCooldown:O} it may only be concluded proven, with this run's readings";
            run.Rejections.Add($"{c.Subject}: {why}");
            return Error(call, $"REJECTED: {why}.");
        }

        var conclusion = new Conclusion(c.SuspicionId, c.Subject, c.Verdict, c.Reasoning, c.CitedReadingIds, c.WhatWouldSettleIt, lead);
        var (updated, rejected) = MemoryLifecycle.Apply(existing, conclusion, run.Input.Ledger, run.Input.Ids, now);
        if (rejected is not null || updated is null)
        {
            var why = rejected ?? "the conclusion was not applied";
            run.Rejections.Add($"{c.Subject}: {why}");
            return Error(call, $"REJECTED: {why}. The suspicion stays as it was.");
        }

        run.Put(updated);
        var result = new JsonObject
        {
            ["suspicionId"] = updated.Id.ToString("D"),
            ["state"] = updated.State?.ToString(),
            ["evidence"] = new JsonArray([.. updated.EvidenceSummaries.Select(e => (JsonNode)e)]),
        };
        if (updated.UnverifiedNumbers is { Count: > 0 } unverified)
        {
            // A flag, not a rejection: the report shows these against the item.
            result["unverifiedNumbers"] = new JsonArray([.. unverified.Select(n => (JsonNode)n)]);
            result["note"] = "these numbers in your reasoning match no value of the readings you cited";
        }

        return Ok(call, result);
    }

    private static ModelToolResult RememberEntry(ModelToolCall call, RememberInput m, RunState run, DateTimeOffset now)
    {
        if (run.Remembered >= AgentLimits.MaxRemembersPerRun)
        {
            return Error(call, $"the run already remembered {AgentLimits.MaxRemembersPerRun} entries, the most one run may; call {AgentTools.Finish}");
        }

        var suspicionIds = (run.Input.Memory ?? []).Select(r => r.Entry).Concat(run.Updated)
            .Concat(run.Input.RecentlyClosed ?? []).Where(e => e.Kind == MemoryKind.Suspicion).Select(e => e.Id);
        if (MemoryLifecycle.RollUp(m.Subject, m.Summary, suspicionIds) is { } rollUp)
        {
            run.Rejections.Add($"{m.Subject}: {rollUp}");
            return Error(call, $"REJECTED: {rollUp}.");
        }

        // Upsert by (kind, subject): remembering again what is already remembered reconfirms it.
        var existing = m.EntryId is { } id ? run.Current(id) : run.Same(m.Kind, m.Subject);
        var (updated, rejected) = MemoryLifecycle.Remember(
            existing, new RememberRequest(m.EntryId ?? existing?.Id, m.Kind, m.Subject, m.Summary, m.CitedReadingIds),
            run.Input.Ledger, run.Input.Ids, now);
        if (rejected is not null || updated is null)
        {
            var why = rejected ?? "nothing was remembered";
            run.Rejections.Add($"{m.Subject}: {why}");
            return Error(call, $"REJECTED: {why}.");
        }

        run.Put(updated, conclusion: false);
        return Ok(call, new JsonObject
        {
            ["entryId"] = AgentTools.LeadPrefix + updated.Id.ToString("D"),
            ["kind"] = updated.Kind.ToString(),
            ["evidence"] = new JsonArray([.. updated.EvidenceSummaries.Select(e => (JsonNode)e)]),
        });
    }

    /// <summary>Clamps a span to [now - 30 d, now]; an error when nothing is left of it.</summary>
    private static string? Clamp(DateTimeOffset from, DateTimeOffset to, DateTimeOffset now, out TimeRange range)
    {
        var earliest = now - Lookback;
        var f = from < earliest ? earliest : from;
        var t = to > now ? now : to;
        range = new TimeRange(f, t);
        return f < t
            ? null
            : $"from must be before to, within the last 30 days (asked {from:O} to {to:O}; clamped to {f:O} to {t:O}; now is {now:O})";
    }

    private static string SourceOf(string layer) => layer == "ops" ? "prometheus" : "elastic";

    private static JsonNode? Raw(string json)
    {
        try
        {
            return JsonNode.Parse(json);
        }
        catch (JsonException)
        {
            return json;
        }
    }

    private static ModelToolResult Ok(ModelToolCall call, JsonObject content)
        => new(call.CallId, content.ToJsonString(Json), IsError: false);

    private static ModelToolResult Error(ModelToolCall call, string message)
        => new(call.CallId, message, IsError: true);

    /// <summary>One run's mutable state: conclusions so far, rejections, the source tally.</summary>
    private sealed class RunState(AgentInput input)
    {
        private readonly List<MemoryEntry> _updated = [];
        private readonly Dictionary<Guid, int> _index = [];

        internal AgentInput Input { get; } = input;

        internal SourceTally Sources { get; } = input.Sources ?? new SourceTally();

        internal List<string> Rejections { get; } = [];

        internal int Accepted { get; private set; }

        internal int Remembered { get; private set; }

        /// <summary>The run's first finish was rejected for unconcluded suspicions; the next is accepted.</summary>
        internal bool FinishRejected { get; set; }

        internal IReadOnlyList<MemoryEntry> Updated => _updated.ToArray();

        /// <summary>The latest version of an entry: as concluded earlier this run, else as recalled.</summary>
        internal MemoryEntry? Current(Guid id)
            => _index.TryGetValue(id, out var i)
                ? _updated[i]
                : Input.Memory?.FirstOrDefault(m => m.Entry.Id == id)?.Entry;

        /// <summary>The latest version of an entry of <paramref name="kind"/> about <paramref name="subject"/> (trimmed, any case), or null.</summary>
        internal MemoryEntry? Same(MemoryKind kind, string subject)
        {
            bool Matches(MemoryEntry e) => e.Kind == kind
                && string.Equals(e.Subject.Trim(), subject.Trim(), StringComparison.OrdinalIgnoreCase);

            return _updated.LastOrDefault(Matches)
                ?? (Input.Memory?.Select(m => m.Entry).FirstOrDefault(Matches) is { } recalled ? Current(recalled.Id) : null);
        }

        internal void Put(MemoryEntry entry, bool conclusion = true)
        {
            if (conclusion)
            {
                Accepted++;
            }
            else
            {
                Remembered++;
            }

            if (_index.TryGetValue(entry.Id, out var i))
            {
                _updated[i] = entry;
            }
            else
            {
                _index[entry.Id] = _updated.Count;
                _updated.Add(entry);
            }
        }
    }
}
