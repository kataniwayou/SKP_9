using System.Globalization;
using System.Text;
using System.Text.Json;
using Processor.Analyst.Memory;
using Processor.Analyst.Model;
using Processor.Analyst.Panels;

namespace Processor.Analyst.Agent;

/// <summary>A tool call's input, bound and checked by code before anything runs.</summary>
internal abstract record ToolInput;

internal sealed record ReadPanelInput(string PanelId, DateTimeOffset From, DateTimeOffset To) : ToolInput;

internal sealed record TraceLineageInput(Guid StepId, string Result, DateTimeOffset From, DateTimeOffset To) : ToolInput;

internal sealed record ReadHealthInput : ToolInput;

internal sealed record ReadGraphInput : ToolInput;

internal sealed record RecallInput : ToolInput;

/// <summary><paramref name="SuspicionId"/> and <paramref name="CitesLeadId"/> accept a bare guid or the <c>mem-</c> lead id.</summary>
internal sealed record ConcludeInput(
    Guid? SuspicionId, string Subject, SuspicionState Verdict, string Reasoning,
    IReadOnlyList<string> CitedReadingIds, string? WhatWouldSettleIt, Guid? CitesLeadId) : ToolInput;

/// <summary><paramref name="EntryId"/> accepts a bare guid or the <c>mem-</c> lead id; null remembers something new.</summary>
internal sealed record RememberInput(
    Guid? EntryId, MemoryKind Kind, string Subject, string Summary, IReadOnlyList<string> CitedReadingIds) : ToolInput;

internal sealed record FinishInput(string Narrative) : ToolInput;

/// <summary>
/// The agent's eight tools. Names are compiled constants and each input schema is compiled JSON text,
/// handed to the backend unchanged.
/// <para>
/// <b>No schema library at run time.</b> <c>JsonSchema.FromText</c> registers every parse in
/// <c>SchemaRegistry.Global</c> for the life of the process (the 71d24b17 leak), so inputs are bound by
/// hand with System.Text.Json in <see cref="Bind"/>, which enforces what the schema text states
/// (required fields, types, enums, no extra properties). Nothing is parsed per call.
/// </para>
/// </summary>
internal static class AgentTools
{
    internal const string ReadPanel = "read_panel";
    internal const string TraceLineage = "trace_lineage";
    internal const string ReadHealth = "read_health";
    internal const string ReadGraph = "read_graph";
    internal const string Recall = "recall";
    internal const string Conclude = "conclude";
    internal const string Remember = "remember";
    internal const string Finish = "finish";

    /// <summary>Prefix of a memory entry's id as the model sees it: a lead, never a citable reading.</summary>
    internal const string LeadPrefix = "mem-";

    internal static readonly string[] Results = ["Completed", "Failed", "Cancelled"];

    private static readonly (string Word, SuspicionState State)[] Verdicts =
    [
        ("open", SuspicionState.Open), ("proven", SuspicionState.Proven),
        ("resolved", SuspicionState.Resolved), ("disproved", SuspicionState.Disproved),
    ];

    private const string Iso = "ISO-8601 instant with offset, e.g. 2026-11-28T08:00:00Z";

    internal const string ReadPanelSchema = """
        {"type":"object","additionalProperties":false,"required":["panelId","from","to"],
         "properties":{
           "panelId":{"type":"string","minLength":1},
           "from":{"type":"string","description":"ISO-8601 instant with offset, e.g. 2026-11-28T08:00:00Z"},
           "to":{"type":"string","description":"ISO-8601 instant with offset, e.g. 2026-11-28T08:00:00Z"}}}
        """;

    internal const string TraceLineageSchema = """
        {"type":"object","additionalProperties":false,"required":["stepId","result","from","to"],
         "properties":{
           "stepId":{"type":"string","format":"uuid"},
           "result":{"type":"string","enum":["Completed","Failed","Cancelled"]},
           "from":{"type":"string","description":"ISO-8601 instant with offset, e.g. 2026-11-28T08:00:00Z"},
           "to":{"type":"string","description":"ISO-8601 instant with offset, e.g. 2026-11-28T08:00:00Z"}}}
        """;

    internal const string EmptySchema = """{"type":"object","additionalProperties":false,"properties":{}}""";

    internal const string ConcludeSchema = """
        {"type":"object","additionalProperties":false,"required":["subject","verdict","reasoning","citedReadingIds"],
         "properties":{
           "suspicionId":{"type":"string","description":"the id of a remembered or earlier-concluded suspicion; omit to open a new one"},
           "subject":{"type":"string","minLength":1},
           "verdict":{"type":"string","enum":["open","proven","resolved","disproved"]},
           "reasoning":{"type":"string","minLength":1},
           "citedReadingIds":{"type":"array","items":{"type":"string"}},
           "whatWouldSettleIt":{"type":"string"},
           "citesLeadId":{"type":"string","description":"a mem- id this new suspicion follows up"}}}
        """;

    internal const string RememberSchema = """
        {"type":"object","additionalProperties":false,"required":["kind","subject","summary","citedReadingIds"],
         "properties":{
           "entryId":{"type":"string","description":"the mem- id of a remembered behaviour or trend to reconfirm; omit to remember something new"},
           "kind":{"type":"string","enum":["behaviour","trend"]},
           "subject":{"type":"string","minLength":1},
           "summary":{"type":"string","minLength":1},
           "citedReadingIds":{"type":"array","items":{"type":"string"},"minItems":1}}}
        """;

    private static readonly (string Word, MemoryKind Kind)[] RememberKinds =
        [("behaviour", MemoryKind.Behaviour), ("trend", MemoryKind.Trend)];

    internal const string FinishSchema = """
        {"type":"object","additionalProperties":false,"required":["narrative"],
         "properties":{"narrative":{"type":"string","minLength":1}}}
        """;

    /// <summary>The tool list as the model sees it; <paramref name="panels"/> fills read_panel's description.</summary>
    internal static IReadOnlyList<ToolSpec> Specs(IReadOnlyList<PanelDescriptor> panels)
    {
        var list = new StringBuilder(
            "Read one panel over a span you choose (clamped to the last 30 days; from must be before to). "
            + "Returns a readingId you may cite. Panels:");
        foreach (var p in panels.OrderBy(p => p.PanelId, StringComparer.Ordinal))
        {
            list.Append(CultureInfo.InvariantCulture, $"\n- {p.PanelId} ({p.Layer}): {p.Description}");
        }

        return
        [
            new(ReadPanel, list.ToString(), ReadPanelSchema),
            new(TraceLineage,
                "Trace the executions that reached a step with a result (Completed, Failed or Cancelled) in a span you choose: "
                + "how many, how many distinct reasons, the top reason's share and a sample of trails. Returns a readingId.",
                TraceLineageSchema),
            new(ReadHealth, "Read processor replica health and workflow state from Redis now. Returns a readingId.", EmptySchema),
            new(ReadGraph, "Read the running graph of the workflow. Returns a readingId.", EmptySchema),
            new(Recall,
                "What earlier runs remembered about this workflow: leads, not evidence. Their mem- ids can never be cited.",
                EmptySchema),
            new(Conclude,
                "Record a verdict on one suspicion: open (still suspected), proven, resolved (a proven one has stopped) or "
                + "disproved. Cite only readingIds returned in this run; proven, resolved and disproved need at least one. "
                + "Pass suspicionId to update a remembered suspicion or one concluded earlier in this run.",
                ConcludeSchema),
            new(Remember,
                "Remember a durable behaviour or trend of this workflow worth knowing next time, or reconfirm a remembered one "
                + "that still holds (pass its mem- id as entryId). Cite at least one readingId returned in this run.",
                RememberSchema),
            new(Finish, "End the run with the narrative: what you concluded, never what a panel shows.", FinishSchema),
        ];
    }

    /// <summary>Binds and checks one call's input. Exactly one of the two is non-null.</summary>
    internal static (ToolInput? Input, string? Error) Bind(ModelToolCall call)
    {
        ArgumentNullException.ThrowIfNull(call);
        var input = call.Input;
        if (input.ValueKind != JsonValueKind.Object)
        {
            return (null, "the input must be a JSON object");
        }

        try
        {
            return call.ToolName switch
            {
                ReadPanel => Ok(Only(input, "panelId", "from", "to"),
                    () => new ReadPanelInput(Text(input, "panelId"), Instant(input, "from"), Instant(input, "to"))),
                TraceLineage => Ok(Only(input, "stepId", "result", "from", "to"),
                    () => new TraceLineageInput(Id(input, "stepId"), OneOf(input, "result", Results),
                        Instant(input, "from"), Instant(input, "to"))),
                ReadHealth => Ok(Only(input), () => new ReadHealthInput()),
                ReadGraph => Ok(Only(input), () => new ReadGraphInput()),
                Recall => Ok(Only(input), () => new RecallInput()),
                Conclude => Ok(Only(input, "suspicionId", "subject", "verdict", "reasoning", "citedReadingIds", "whatWouldSettleIt", "citesLeadId"),
                    () => new ConcludeInput(
                        OptionalLeadId(input, "suspicionId"),
                        Text(input, "subject"),
                        Verdict(input),
                        Text(input, "reasoning"),
                        Strings(input, "citedReadingIds"),
                        OptionalText(input, "whatWouldSettleIt"),
                        OptionalLeadId(input, "citesLeadId"))),
                Remember => Ok(Only(input, "entryId", "kind", "subject", "summary", "citedReadingIds"),
                    () => new RememberInput(
                        OptionalLeadId(input, "entryId"),
                        RememberKinds.First(k => k.Word == OneOf(input, "kind", [.. RememberKinds.Select(x => x.Word)])).Kind,
                        Text(input, "subject"),
                        Text(input, "summary"),
                        Strings(input, "citedReadingIds"))),
                Finish => Ok(Only(input, "narrative"), () => new FinishInput(Text(input, "narrative"))),
                _ => (null, $"unknown tool '{call.ToolName}'"),
            };
        }
        catch (BindException ex)
        {
            return (null, ex.Message);
        }
    }

    /// <summary>A guid as given, or with the <c>mem-</c> lead prefix stripped.</summary>
    internal static bool TryLeadId(string text, out Guid id)
    {
        var bare = text.StartsWith(LeadPrefix, StringComparison.Ordinal) ? text[LeadPrefix.Length..] : text;
        return Guid.TryParse(bare, out id);
    }

    private sealed class BindException(string message) : Exception(message);

    private static (ToolInput?, string?) Ok(string? extra, Func<ToolInput> bind)
        => extra is not null ? (null, extra) : (bind(), null);

    /// <summary>An error naming the first property the schema does not allow, or null.</summary>
    private static string? Only(JsonElement input, params string[] allowed)
    {
        foreach (var p in input.EnumerateObject())
        {
            if (!allowed.Contains(p.Name, StringComparer.Ordinal))
            {
                return allowed.Length == 0
                    ? $"unexpected property '{p.Name}': this tool takes no input"
                    : $"unexpected property '{p.Name}'; allowed: {string.Join(", ", allowed)}";
            }
        }

        return null;
    }

    private static JsonElement? Get(JsonElement input, string name)
        => input.TryGetProperty(name, out var v) && v.ValueKind != JsonValueKind.Null ? v : null;

    private static string Text(JsonElement input, string name)
        => OptionalText(input, name) is { Length: > 0 } s ? s : throw new BindException($"'{name}' is required and must be a non-empty string");

    private static string? OptionalText(JsonElement input, string name)
        => Get(input, name) switch
        {
            null => null,
            { ValueKind: JsonValueKind.String } v => v.GetString()!.Trim() is { Length: > 0 } s ? s : null,
            _ => throw new BindException($"'{name}' must be a string"),
        };

    private static DateTimeOffset Instant(JsonElement input, string name)
        => DateTimeOffset.TryParse(Text(input, name), CultureInfo.InvariantCulture,
            DateTimeStyles.AssumeUniversal | DateTimeStyles.AdjustToUniversal, out var t)
            ? t
            : throw new BindException($"'{name}' must be an {Iso}");

    private static Guid Id(JsonElement input, string name)
        => Guid.TryParse(Text(input, name), out var g) ? g : throw new BindException($"'{name}' must be a uuid");

    private static Guid? OptionalLeadId(JsonElement input, string name)
        => OptionalText(input, name) switch
        {
            null => null,
            var s when TryLeadId(s, out var g) => g,
            var s => throw new BindException($"'{name}' must be a uuid or a {LeadPrefix} id, got '{s}'"),
        };

    private static string OneOf(JsonElement input, string name, string[] allowed)
    {
        var s = Text(input, name);
        return allowed.FirstOrDefault(a => a == s)
            ?? throw new BindException($"'{name}' must be one of {string.Join(", ", allowed)}, got '{s}'");
    }

    private static SuspicionState Verdict(JsonElement input)
    {
        var s = OneOf(input, "verdict", [.. Verdicts.Select(v => v.Word)]);
        return Verdicts.First(v => v.Word == s).State;
    }

    private static IReadOnlyList<string> Strings(JsonElement input, string name)
    {
        if (Get(input, name) is not { ValueKind: JsonValueKind.Array } a)
        {
            throw new BindException($"'{name}' is required and must be an array of strings");
        }

        var list = new List<string>(a.GetArrayLength());
        foreach (var item in a.EnumerateArray())
        {
            list.Add(item.ValueKind == JsonValueKind.String
                ? item.GetString()!.Trim()
                : throw new BindException($"'{name}' must contain only strings"));
        }

        return list;
    }
}
