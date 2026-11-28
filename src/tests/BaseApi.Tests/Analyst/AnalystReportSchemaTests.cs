using System.Text.Json;
using BaseProcessor.Core.Validation;
using Processor.Analyst;
using Processor.Analyst.Panels;
using Processor.Analyst.Readings;
using Processor.Analyst.Seeds;
using Xunit;

namespace BaseApi.Tests.Analyst;

/// <summary>The report the Analyst sends (spec §9), against <c>Schemas/analyst-report.json</c>.</summary>
public sealed class AnalystReportSchemaTests
{
    private static readonly DateTimeOffset Now = new(2026, 11, 28, 19, 0, 0, TimeSpan.Zero);

    private static string Definition()
        => File.ReadAllText(Path.Combine(AppContext.BaseDirectory, "Schemas", "analyst-report.json"));

    private static readonly Reading Evidence =
        new("r1", "elastic", "step-outcomes-by-step", Now.AddHours(-6), Now, """{"totalOutcomeRecords":12}""");

    private static ReportItem Item(string state, bool reexamined = true, string? settle = null) => new(
        Guid.NewGuid(), "expander failure bursts", state, "bursts of ~140 failures from one input",
        Now.AddHours(-30), Now, reexamined ? [Evidence] : [], settle, reexamined);

    internal static AnalystReport Sample() => new(
        Target: new FindingTarget(Guid.Parse("1a56b3ca-e276-4815-87fa-5c2f48ab6dad"), "filefetcher-archiveexpander-chain"),
        CorrelationId: Guid.NewGuid(),
        ExecutionId: Guid.NewGuid(),
        At: Now,
        SpansExamined: [new TimeRange(Now.AddHours(-6), Now), new TimeRange(Now.AddMinutes(-5), Now)],
        Narrative: "Expander failures are proven to come from one input.",
        Proven: [Item("Proven")],
        StillProven: [Item("Proven", reexamined: false)],
        Open: [Item("Open", settle: "a second burst traced to the same input")],
        Resolved: [Item("Resolved")],
        Disproved: [Item("Disproved")],
        Expired: [Item("Expired", reexamined: false)],
        RuleBreaks: [new RuleBreak(16, "the workflow is not in the live set", "r2")],
        UnavailableSources: ["prometheus"],
        LimitReached: false,
        Usage: new ReportUsage(Turns: 7, InputTokens: 41_000, OutputTokens: 2_300, ElapsedSeconds: 88));

    [Fact]
    public void ASerializedReportValidatesAgainstTheSchema()
    {
        var ok = ProcessorJsonSchemaValidator.TryValidate(Definition(), AnalystReport.Serialize(Sample()), out var errors);

        Assert.True(ok, string.Join("; ", errors));
    }

    [Fact]
    public void ANullNarrativeAndNameValidate()
    {
        // A limit ended the run before finish; the target's name could not be read.
        var report = Sample() with { Narrative = null, LimitReached = true, Target = new FindingTarget(Guid.NewGuid(), null) };

        var ok = ProcessorJsonSchemaValidator.TryValidate(Definition(), AnalystReport.Serialize(report), out var errors);

        Assert.True(ok, string.Join("; ", errors));
    }

    [Fact]
    public void TheReportIsCamelCaseAndAnExtraPropertyIsRejected()
    {
        var bytes = AnalystReport.Serialize(Sample());
        using var doc = JsonDocument.Parse(bytes);
        Assert.True(doc.RootElement.TryGetProperty("stillProven", out _));
        Assert.True(doc.RootElement.GetProperty("proven")[0].TryGetProperty("reexaminedThisRun", out _));

        var extra = System.Text.Encoding.UTF8.GetBytes(
            System.Text.Encoding.UTF8.GetString(bytes).Replace("\"limitReached\":", "\"severity\":\"high\",\"limitReached\":", StringComparison.Ordinal));
        Assert.False(ProcessorJsonSchemaValidator.TryValidate(Definition(), extra, out _));
    }
}
