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

    private static ReportItem Item(string state, bool reexamined = true, string? settle = null, params string[] ids) => new(
        Guid.NewGuid(), "expander failure bursts", state, "bursts of ~140 failures from one input",
        Now.AddHours(-30), Now, reexamined ? (ids.Length > 0 ? ids : ["r1"]) : [], settle, reexamined, ["140"]);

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
        Usage: new ReportUsage(Turns: 7, InputTokens: 41_000, OutputTokens: 2_300, ElapsedSeconds: 88),
        Readings:
        [
            ReportReading.Of(Evidence),
            ReportReading.Of(new Reading("r2", "redis", "health", Now, Now, """{"workflowLive":false}""")),
        ],
        MemoryUnavailable: true,
        UnverifiedNumbers: ["999"]);

    private static void AssertValid(byte[] bytes)
    {
        var ok = ProcessorJsonSchemaValidator.TryValidate(Definition(), bytes, out var errors);
        Assert.True(ok, string.Join("; ", errors));
    }

    [Fact]
    public void ASerializedReportValidatesAgainstTheSchema() => AssertValid(AnalystReport.Serialize(Sample()));

    [Fact]
    public void ANullNarrativeAndNameValidate()
    {
        // A limit ended the run before finish; the target's name could not be read.
        AssertValid(AnalystReport.Serialize(
            Sample() with { Narrative = null, LimitReached = true, Target = new FindingTarget(Guid.NewGuid(), null) }));
    }

    [Fact]
    public void TheReportIsCamelCaseAndAnExtraPropertyIsRejected()
    {
        var bytes = AnalystReport.Serialize(Sample());
        using var doc = JsonDocument.Parse(bytes);
        Assert.True(doc.RootElement.TryGetProperty("stillProven", out _));
        Assert.True(doc.RootElement.GetProperty("proven")[0].TryGetProperty("reexaminedThisRun", out _));
        Assert.Equal("r1", doc.RootElement.GetProperty("proven")[0].GetProperty("evidenceIds")[0].GetString());
        Assert.Equal("140", doc.RootElement.GetProperty("proven")[0].GetProperty("unverifiedNumbers")[0].GetString());
        Assert.Equal("999", doc.RootElement.GetProperty("unverifiedNumbers")[0].GetString());
        Assert.True(doc.RootElement.GetProperty("memoryUnavailable").GetBoolean());

        var extra = System.Text.Encoding.UTF8.GetBytes(
            System.Text.Encoding.UTF8.GetString(bytes).Replace("\"limitReached\":", "\"severity\":\"high\",\"limitReached\":", StringComparison.Ordinal));
        Assert.False(ProcessorJsonSchemaValidator.TryValidate(Definition(), extra, out _));
    }

    [Fact]
    public void AReadingValueIsCappedWithAMarker()
    {
        var big = new Reading("r9", "prometheus", "queue-depth", Now.AddHours(-1), Now, "{\"x\":\"" + new string('a', 50_000) + "\"}");

        var capped = ReportReading.Of(big);

        Assert.True(capped.Truncated);
        Assert.Equal(ReportReading.MaxValueChars, capped.ValueJson!.Length);
        Assert.Equal(big.ValueJson.Length, capped.OriginalLength);
        Assert.False(ReportReading.Of(Evidence).Truncated);
    }

    /// <summary>A realistic Prometheus value: JSON text dense with quotes, each of which the report escapes.</summary>
    private static string QuoteDense(int points)
        => "{\"seriesCount\":1,\"series\":[{\"labels\":{\"kind\":\"charge\",\"service_instance_id\":\"a\"},\"points\":["
           + string.Join(",", Enumerable.Range(0, points).Select(i => $"{{\"timestamp\":\"{Now.AddMinutes(-i):O}\",\"value\":{i}}}"))
           + "]}]}";

    /// <summary>20 items × 3 citations of large, quote-dense readings: the worst a run's conclusions can cite.</summary>
    [Fact]
    public void AWorstCaseReportStaysUnderOneMegabyteAndValidates()
    {
        var readings = Enumerable.Range(1, 60)
            .Select(i => new Reading($"r{i}", "prometheus", "queue-depth", Now.AddHours(-6), Now, QuoteDense(5_000)))
            .ToArray();
        var items = Enumerable.Range(0, 20)
            .Select(i => Item("Proven", ids: [$"r{3 * i + 1}", $"r{3 * i + 2}", $"r{3 * i + 3}", $"r{3 * i + 1}"]))
            .ToArray();
        var report = Sample() with { Proven = items, Readings = [.. readings.Select(ReportReading.Of)] };

        var bytes = AnalystReport.Serialize(report);

        Assert.True(bytes.Length < 1_000_000, $"{bytes.Length} bytes");
        AssertValid(bytes);
        using var doc = JsonDocument.Parse(bytes);
        // Kept because quotes are escaped as \" (2 bytes), not \u0022 (6): the values fit.
        Assert.False(doc.RootElement.GetProperty("readingValuesDropped").GetBoolean());
        Assert.DoesNotContain("\\u0022", System.Text.Encoding.UTF8.GetString(bytes), StringComparison.Ordinal);
    }

    [Fact]
    public void AReportStillOverTheCapDropsEveryReadingValue()
    {
        var readings = Enumerable.Range(1, 200)
            .Select(i => ReportReading.Of(new Reading($"r{i}", "elastic", "step-failures", Now.AddHours(-6), Now,
                "{\"v\":\"" + new string('z', 20_000) + "\"}")))
            .ToArray();

        var bytes = AnalystReport.Serialize(Sample() with { Readings = readings });

        Assert.True(bytes.Length < AnalystReport.MaxBytes, $"{bytes.Length} bytes");
        AssertValid(bytes);
        using var doc = JsonDocument.Parse(bytes);
        Assert.True(doc.RootElement.GetProperty("readingValuesDropped").GetBoolean());
        Assert.Equal(JsonValueKind.Null, doc.RootElement.GetProperty("readings")[0].GetProperty("valueJson").ValueKind);
        Assert.Equal("r1", doc.RootElement.GetProperty("readings")[0].GetProperty("id").GetString());
    }
}
