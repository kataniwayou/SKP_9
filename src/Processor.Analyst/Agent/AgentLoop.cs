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
/// from; the loop adds every read it makes.
/// </summary>
internal sealed record AgentInput(
    RunIds Ids,
    PanelScope Scope,
    GraphBriefing Graph,
    HealthSnapshot Health,
    IReadOnlyList<RuleBreak> Rules,
    IReadOnlyList<Seed> Seeds,
    IReadOnlyList<Recalled>? Memory,
    ReadingLedger Ledger);

/// <summary>
/// How the loop ended. <paramref name="Updated"/> is every memory entry a conclusion or a remember changed or opened,
/// latest version, in first-concluded order (ageing is the caller's). <paramref name="UnavailableSources"/>
/// are the sources ("elastic", "prometheus", "redis") a tool call in this loop found unreachable.
/// <paramref name="LimitReached"/> is true, and <paramref name="Narrative"/> null, when a limit ended the
/// run before <c>finish</c>: not a failure.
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

    public async Task<AgentOutcome> RunAsync(AgentInput input, CancellationToken ct)
    {
        ArgumentNullException.ThrowIfNull(input);

        var run = new RunState(input);
        var tools = AgentTools.Specs(panels.All);
        var start = clock.GetUtcNow();
        var transcript = new List<ModelTurn> { new(ModelRole.User, AgentPrompt.FirstTurn(input, start), [], []) };

        // Bounds a single model call or read too, not only the gap between turns (the model client has
        // no timeout of its own). `ct` stays untouched so a caller's cancellation is told apart.
        using var deadline = new CancellationTokenSource(AgentLimits.WallClock, clock);
        using var linked = CancellationTokenSource.CreateLinkedTokenSource(ct, deadline.Token);
        var runCt = linked.Token;

        var turns = 0;
        long inTokens = 0, outTokens = 0;
        string? narrative = null;

        try
        {
            while (narrative is null && turns < AgentLimits.MaxTurns
                   && inTokens + outTokens < AgentLimits.MaxTokens
                   && clock.GetUtcNow() - start < AgentLimits.WallClock)
            {
                ModelReply reply;
                try
                {
                    reply = await model.SendAsync(AgentPrompt.System, transcript, tools, runCt).ConfigureAwait(false);
                }
                catch (OperationCanceledException) when (ct.IsCancellationRequested || deadline.IsCancellationRequested)
                {
                    throw;
                }
                catch (Exception ex) when (ex is not OutOfMemoryException)
                {
                    throw new FailedException($"the model could not be reached: {ex.Message}", ex);
                }

                turns++;
                inTokens += reply.InputTokens;
                outTokens += reply.OutputTokens;

                if (reply.ToolCalls.Count == 0)
                {
                    if (!string.IsNullOrWhiteSpace(reply.Text))
                    {
                        transcript.Add(new ModelTurn(ModelRole.Assistant, reply.Text, [], []));
                    }

                    transcript.Add(new ModelTurn(ModelRole.User, Nudge, [], []));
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
            }
        }
        catch (OperationCanceledException) when (deadline.IsCancellationRequested && !ct.IsCancellationRequested)
        {
            // The wall clock ran out mid-call: a limit, not a failure.
        }

        return new AgentOutcome(
            run.Updated, run.Rejections, narrative, run.Unavailable, LimitReached: narrative is null,
            turns, inTokens, outTokens);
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
            FinishInput f => (new ModelToolResult(call.CallId, "finished", IsError: false), f.Narrative),
            _ => (Error(call, $"unhandled tool '{call.ToolName}'"), null),
        };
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
            run.Down(SourceOf(panels.Describe(p.PanelId).Layer));
            return Error(call, $"{ex.Message}. That source is down for now; carry on with the others.");
        }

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
        catch (PanelUnavailableException ex)
        {
            run.Down("elastic");
            return Error(call, $"{ex.Message}. That source is down for now; carry on with the others.");
        }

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
        var snapshot = await health.ReadAsync(run.Input.Graph, ct).ConfigureAwait(false);
        if (snapshot.Unavailable is { } down)
        {
            run.Down(down);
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
        if (run.Input.Memory is null)
        {
            run.Down("elastic");
        }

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
        var conclusion = new Conclusion(c.SuspicionId, c.Subject, c.Verdict, c.Reasoning, c.CitedReadingIds, c.WhatWouldSettleIt, lead);
        var (updated, rejected) = MemoryLifecycle.Apply(existing, conclusion, run.Input.Ledger, run.Input.Ids, now);
        if (rejected is not null || updated is null)
        {
            var why = rejected ?? "the conclusion was not applied";
            run.Rejections.Add($"{c.Subject}: {why}");
            return Error(call, $"REJECTED: {why}. The suspicion stays as it was.");
        }

        run.Put(updated);
        return Ok(call, new JsonObject
        {
            ["suspicionId"] = updated.Id.ToString("D"),
            ["state"] = updated.State?.ToString(),
            ["evidence"] = new JsonArray([.. updated.EvidenceSummaries.Select(e => (JsonNode)e)]),
        });
    }

    private static ModelToolResult RememberEntry(ModelToolCall call, RememberInput m, RunState run, DateTimeOffset now)
    {
        if (run.Remembered >= AgentLimits.MaxRemembersPerRun)
        {
            return Error(call, $"the run already remembered {AgentLimits.MaxRemembersPerRun} entries, the most one run may; call {AgentTools.Finish}");
        }

        var existing = m.EntryId is { } id ? run.Current(id) : null;
        var (updated, rejected) = MemoryLifecycle.Remember(
            existing, new RememberRequest(m.EntryId, m.Kind, m.Subject, m.Summary, m.CitedReadingIds), run.Input.Ledger, run.Input.Ids, now);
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

    /// <summary>One run's mutable state: conclusions so far, rejections, sources found down.</summary>
    private sealed class RunState(AgentInput input)
    {
        private readonly List<MemoryEntry> _updated = [];
        private readonly Dictionary<Guid, int> _index = [];
        private readonly List<string> _unavailable = [];

        internal AgentInput Input { get; } = input;

        internal List<string> Rejections { get; } = [];

        internal int Accepted { get; private set; }

        internal int Remembered { get; private set; }

        internal IReadOnlyList<MemoryEntry> Updated => _updated.ToArray();

        internal IReadOnlyList<string> Unavailable => _unavailable.ToArray();

        /// <summary>The latest version of an entry: as concluded earlier this run, else as recalled.</summary>
        internal MemoryEntry? Current(Guid id)
            => _index.TryGetValue(id, out var i)
                ? _updated[i]
                : Input.Memory?.FirstOrDefault(m => m.Entry.Id == id)?.Entry;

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

        internal void Down(string source)
        {
            if (!_unavailable.Contains(source, StringComparer.Ordinal))
            {
                _unavailable.Add(source);
            }
        }
    }
}
