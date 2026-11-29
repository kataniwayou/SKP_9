using System.Globalization;
using System.Text;
using Messaging.Contracts.Projections;
using Processor.Analyst.Health;
using Processor.Analyst.Readings;
using Processor.Analyst.Seeds;
using Xunit;

namespace BaseApi.Tests.Analyst;

public sealed class SeedFlagsTests
{
    private static readonly DateTimeOffset To = new(2026, 11, 28, 12, 0, 0, TimeSpan.Zero);
    private static readonly DateTimeOffset From = To.AddHours(-6);

    // ---- fixtures -------------------------------------------------------------------------

    private static Reading R(string id, string subject, string json) => new(id, "prometheus", subject, From, To, json);

    /// <summary>A Prometheus panel reading: one series per (label set, values), 5-minute buckets.</summary>
    private static Reading Prom(string panel, params (string Labels, double[] Values)[] series)
    {
        var sb = new StringBuilder($"{{\"seriesCount\":{series.Length},\"series\":[");
        for (var s = 0; s < series.Length; s++)
        {
            if (s > 0) sb.Append(',');
            sb.Append($"{{\"labels\":{{{series[s].Labels}}},\"points\":[");
            for (var i = 0; i < series[s].Values.Length; i++)
            {
                if (i > 0) sb.Append(',');
                var ts = From.AddMinutes(5 * i).ToString("O");
                sb.Append($"{{\"timestamp\":\"{ts}\",\"value\":{series[s].Values[i].ToString(CultureInfo.InvariantCulture)}}}");
            }
            sb.Append("]}");
        }
        sb.Append("]}");
        return R("r-" + panel, panel, sb.ToString());
    }

    private static Reading Entry(params int[] counts)
    {
        var buckets = string.Join(",", counts.Select((c, i) =>
            $"{{\"start\":\"{From.AddHours(i):O}\",\"count\":{c},\"completed\":{c},\"failed\":0,\"cancelled\":0}}"));
        return new Reading("r-entry", "elastic", "entry-throughput", From, To,
            $"{{\"totalOutcomeRecords\":99,\"entryRecords\":{counts.Sum()},\"bucket\":\"1h\",\"buckets\":[{buckets}]}}");
    }

    private static Dictionary<string, Reading> By(params Reading[] readings) => readings.ToDictionary(r => r.Subject);

    private static ProcessorHealth Proc(bool anyHealthy = true, bool read = true, string summary = "SUCCESS") =>
        new(Guid.NewGuid(), "p", [new ReplicaState("i1", ReplicaLiveness.Healthy,
            new Dictionary<string, string> { ["inputSchema"] = summary })], anyHealthy, read);

    private static HealthSnapshot Health(bool live = true, bool projection = true, params ProcessorHealth[] procs) =>
        new(To, live, projection, procs, null);

    private static IReadOnlyList<RuleBreak> Rules(Dictionary<string, Reading> by, HealthSnapshot? h = null) =>
        SeedFlags.Rules(by, h ?? Health(), "r-health");

    private static double[] Flat(double v, int n = 12) => Enumerable.Repeat(v, n).ToArray();

    // ---- statistics -----------------------------------------------------------------------

    [Fact]
    public void TheLive12ZBurstIsFlagged()
    {
        double[] hourly = [4, 0, 0, 0, 0, 0, 96, 0, 0, 0, 0, 243];
        Assert.True(SeedFlags.IsBurst(243, hourly));
    }

    [Fact]
    public void ASteadyFourAnHourIsNotABurst()
    {
        Assert.False(SeedFlags.IsBurst(4, Flat(4)));
        Assert.False(SeedFlags.IsBurst(0, Flat(0)));
    }

    [Fact]
    public void AFlatSeriesIsNoTrend()
    {
        var (slope, r2) = SeedFlags.Fit([5, 5, 5, 5, 5, 5, 5, 5]);
        Assert.Equal(0, slope, 6);
        Assert.True(r2 < 0.5);
    }

    [Fact]
    public void AClimbingSeriesFitsPerfectly()
    {
        var (slope, r2) = SeedFlags.Fit([1, 3, 5, 7, 9, 11]);
        Assert.Equal(2, slope, 6);
        Assert.Equal(1, r2, 6);
    }

    [Fact]
    public void AClimbingMemoryProjectsTimeToLimit()
    {
        const double Mi = 1024 * 1024;
        var t = SeedFlags.TimeToLimit(300 * Mi, 384 * Mi, 10 * Mi, TimeSpan.FromMinutes(5));
        Assert.NotNull(t);
        Assert.Equal(42, t!.Value.TotalMinutes, 3);
        Assert.Null(SeedFlags.TimeToLimit(300 * Mi, 384 * Mi, 0, TimeSpan.FromMinutes(5)));
        Assert.Null(SeedFlags.TimeToLimit(300 * Mi, 384 * Mi, -1, TimeSpan.FromMinutes(5)));
    }

    [Fact]
    public void StatisticsSeedABurstOnACounterPanel()
    {
        var by = By(Prom("not-acked", ("\"service_instance_id\":\"a\"", [0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 40])));
        var seed = Assert.Single(SeedFlags.Statistics(by), s => s.Kind == "burst");
        Assert.Equal("r-not-acked", seed.ReadingId);
        Assert.Contains("not-acked", seed.Subject);
    }

    [Fact]
    public void StatisticsSeedBurstsInTheEntryFailures()
    {
        var failed = new[] { 0, 0, 0, 0, 0, 30 };
        var buckets = string.Join(",", failed.Select((c, i) =>
            $"{{\"start\":\"{From.AddHours(i):O}\",\"count\":{c},\"completed\":0,\"failed\":{c},\"cancelled\":0}}"));
        var r = new Reading("r-e", "elastic", "entry-throughput", From, To,
            $"{{\"totalOutcomeRecords\":30,\"entryRecords\":30,\"bucket\":\"1h\",\"buckets\":[{buckets}]}}");
        Assert.Contains(SeedFlags.Statistics(By(r)), s => s.Kind == "burst" && s.ReadingId == "r-e");
    }

    [Fact]
    public void StatisticsSeedATrendAndAProjectionForClimbingMemory()
    {
        const double Mi = 1024 * 1024;
        var charge = Enumerable.Range(0, 12).Select(i => (200 + 10 * i) * Mi).ToArray(); // last 310Mi
        var by = By(Prom("memory-vs-limit",
            ("\"kind\":\"charge\",\"service_instance_id\":\"a\"", charge),
            ("\"kind\":\"limit\",\"service_instance_id\":\"a\"", Flat(384 * Mi))));
        var seeds = SeedFlags.Statistics(by);
        Assert.Contains(seeds, s => s.Kind == "trend");
        var p = Assert.Single(seeds, s => s.Kind == "projection");
        Assert.Equal("r-memory-vs-limit", p.ReadingId);
        // (384 - 310) Mi at 10 Mi per 5-minute bucket: 37 minutes, toward a 384 Mi limit.
        Assert.Equal(384 * Mi, p.Limit);
        Assert.InRange(p.TimeToLimit!.Value.TotalMinutes, 36.9, 37.1);
        Assert.Equal("memory-vs-limit kind=charge,service_instance_id=a", p.Subject);
    }

    [Fact]
    public void NoProjectionWhenTheLimitIsMoreThanADayAway()
    {
        const double Mi = 1024 * 1024;
        var charge = Enumerable.Range(0, 12).Select(i => (100 + 0.001 * i) * Mi).ToArray();
        var by = By(Prom("memory-vs-limit",
            ("\"kind\":\"charge\",\"service_instance_id\":\"a\"", charge),
            ("\"kind\":\"limit\",\"service_instance_id\":\"a\"", Flat(384 * Mi))));
        Assert.DoesNotContain(SeedFlags.Statistics(by), s => s.Kind == "projection");
    }

    [Fact]
    public void ShortOrSkippedReadingsSeedNothing()
    {
        var by = By(
            Prom("queue-depth", ("\"queue\":\"q\"", [1, 2, 3, 4, 5])),
            R("r-s", "dead-letter-depth", "{\"skipped\":\"prometheus unavailable\"}"));
        Assert.Empty(SeedFlags.Statistics(by));
    }

    private static Reading ByStep(params (string Step, int[] Failed, int[] Cancelled)[] steps)
    {
        var body = string.Join(",", steps.Select(st =>
            $"{{\"stepId\":\"{st.Step}\",\"buckets\":[" + string.Join(",", st.Failed.Select((f, i) =>
                $"{{\"start\":\"{From.AddHours(i):O}\",\"count\":{f + st.Cancelled[i]},\"completed\":0,\"failed\":{f},\"cancelled\":{st.Cancelled[i]}}}")) + "]}"));
        return new Reading("r-steps", "elastic", "step-outcomes-by-step", From, To,
            $"{{\"totalOutcomeRecords\":400,\"bucket\":\"1h\",\"steps\":[{body}]}}");
    }

    [Fact]
    public void AStepFailureBurstIsSeededOnTheLiveBucket()
    {
        var by = By(ByStep(
            ("file-fetcher", [4, 0, 0, 0, 0, 0, 96, 0, 0, 0, 0, 243], new int[12]),
            ("quiet-step", Enumerable.Repeat(4, 12).ToArray(), new int[12])));
        var seeds = SeedFlags.Statistics(by);
        var seed = Assert.Single(seeds, s => s.Kind == "burst");
        Assert.Contains("file-fetcher", seed.Subject);
        Assert.Contains("failed", seed.What);
        Assert.Contains("243", seed.What);
        Assert.Equal("r-steps", seed.ReadingId);
    }

    [Fact]
    public void AStepCancelledBurstIsSeeded()
    {
        var by = By(ByStep(("expander", new int[12], [0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 137])));
        var seed = Assert.Single(SeedFlags.Statistics(by));
        Assert.Contains("expander", seed.Subject);
        Assert.Contains("cancelled", seed.What);
        Assert.Contains("137", seed.What);
    }

    [Fact]
    public void ANewCauseIsARuleBreakOnlyNeverASeed()
    {
        var by = By(Reasons(("old", To.AddHours(-5), 9), ("fresh", To.AddMinutes(-20), 2)));
        Assert.Empty(SeedFlags.Statistics(by));
        var rule = Assert.Single(Rules(by), r => r.SpecItem == 5);
        Assert.Contains("fresh", rule.What);
    }

    // ---- rules ----------------------------------------------------------------------------

    private static Reading Unfinished(int n) => R("r-unf", "lineage:unfinished", $"{{\"unfinished\":{n}}}");

    private static Reading Reasons(params (string Reason, DateTimeOffset First, int Count)[] rows) =>
        R("r-reasons", "lineage:reasons", "[" + string.Join(",", rows.Select(x =>
            $"{{\"reason\":\"{x.Reason}\",\"firstSeen\":\"{x.First:O}\",\"count\":{x.Count}}}")) + "]");

    [Fact]
    public void Rule4UnfinishedExecutions()
    {
        Assert.Contains(Rules(By(Unfinished(3))), r => r.SpecItem == 4 && r.ReadingId == "r-unf");
        Assert.DoesNotContain(Rules(By(Unfinished(0))), r => r.SpecItem == 4);
    }

    [Fact]
    public void Rule5ANewReasonInTheLastHour()
    {
        Assert.Contains(Rules(By(Reasons(("fresh", To.AddMinutes(-30), 1)))), r => r.SpecItem == 5);
        Assert.DoesNotContain(Rules(By(Reasons(("old", To.AddHours(-3), 40)))), r => r.SpecItem == 5);
    }

    [Fact]
    public void Rule3NothingEnteredInTheLastThreeBuckets()
    {
        Assert.Contains(Rules(By(Entry(5, 5, 5, 0, 0, 0))), r => r.SpecItem == 3 && r.ReadingId == "r-entry");
        Assert.DoesNotContain(Rules(By(Entry(5, 5, 5, 0, 0, 1))), r => r.SpecItem == 3);
        Assert.DoesNotContain(Rules(By(Entry(0, 0))), r => r.SpecItem == 3); // too short to say
    }

    [Fact]
    public void Rule3AbsentDataIsNotEvidence()
    {
        var empty = new Reading("r-e", "elastic", "entry-throughput", From, To, "{\"totalOutcomeRecords\":0}");
        Assert.DoesNotContain(Rules(By(empty)), r => r.SpecItem == 3);
    }

    [Fact]
    public void Rule6DeadLetters()
    {
        Assert.Contains(Rules(By(Prom("dead-letter-depth", ("\"queue\":\"q\"", [0, 0, 2])))), r => r.SpecItem == 6);
        Assert.DoesNotContain(Rules(By(Prom("dead-letter-depth", ("\"queue\":\"q\"", Flat(0))))), r => r.SpecItem == 6);
    }

    [Fact]
    public void Rule7ANoConsumerQueue()
    {
        Assert.Contains(Rules(By(Prom("queue-consumers", ("\"queue\":\"a\"", Flat(1)), ("\"queue\":\"b\"", [1, 1, 0])))),
            r => r.SpecItem == 7);
        Assert.DoesNotContain(Rules(By(Prom("queue-consumers", ("\"queue\":\"a\"", Flat(1))))), r => r.SpecItem == 7);
    }

    [Fact]
    public void Rule10Restarts()
    {
        Assert.Contains(Rules(By(Prom("restarts", ("\"processorId\":\"p\"", [0, 1, 0])))), r => r.SpecItem == 10);
        Assert.DoesNotContain(Rules(By(Prom("restarts", ("\"processorId\":\"p\"", Flat(0))))), r => r.SpecItem == 10);
    }

    [Fact]
    public void Rule11GateOpenDipsBelowOne()
    {
        Assert.Contains(Rules(By(Prom("gate-open", ("\"kind\":\"gate\",\"service_instance_id\":\"a\"", [1, 0, 1])))),
            r => r.SpecItem == 11);
        Assert.DoesNotContain(Rules(By(Prom("gate-open", ("\"kind\":\"gate\",\"service_instance_id\":\"a\"", Flat(1))))),
            r => r.SpecItem == 11);
    }

    [Fact]
    public void Rule12NotAckedOrProduceFaults()
    {
        Assert.Contains(Rules(By(Prom("not-acked", ("\"service_instance_id\":\"a\"", [0, 3])))), r => r.SpecItem == 12);
        Assert.Contains(Rules(By(Prom("produce-faults", ("\"service_instance_id\":\"a\"", [1])))), r => r.SpecItem == 12);
        Assert.DoesNotContain(Rules(By(Prom("not-acked", ("\"service_instance_id\":\"a\"", Flat(0))))), r => r.SpecItem == 12);
    }

    [Fact]
    public void Rule14LeaderCountNotOneOrHydrationZero()
    {
        Assert.Contains(Rules(By(Prom("orchestrator-leader", ("\"i\":\"a\"", Flat(0)), ("\"i\":\"b\"", Flat(0))))),
            r => r.SpecItem == 14);
        Assert.Contains(Rules(By(Prom("orchestrator-leader", ("\"i\":\"a\"", Flat(1)), ("\"i\":\"b\"", Flat(1))))),
            r => r.SpecItem == 14);
        Assert.Contains(Rules(By(Prom("orchestrator-hydration", ("\"i\":\"a\"", Flat(1)), ("\"i\":\"b\"", Flat(0))))),
            r => r.SpecItem == 14);
        Assert.DoesNotContain(Rules(By(
                Prom("orchestrator-leader", ("\"i\":\"a\"", Flat(1)), ("\"i\":\"b\"", Flat(0))),
                Prom("orchestrator-hydration", ("\"i\":\"a\"", Flat(1)), ("\"i\":\"b\"", Flat(1))))),
            r => r.SpecItem == 14);
    }

    [Fact]
    public void Rule15UnhealthyProcessor()
    {
        Assert.Contains(Rules(By(), Health(procs: Proc(anyHealthy: false))), r => r.SpecItem == 15 && r.ReadingId == "r-health");
        Assert.Contains(Rules(By(), Health(procs: Proc(summary: "FAILED"))), r => r.SpecItem == 15);
        Assert.DoesNotContain(Rules(By(), Health(procs: Proc())), r => r.SpecItem == 15);
    }

    [Fact]
    public void Rule15AnUnreadProcessorIsNotUnhealthy()
    {
        Assert.DoesNotContain(Rules(By(), Health(procs: Proc(anyHealthy: false, read: false))), r => r.SpecItem == 15);
    }

    [Fact]
    public void Rule16WorkflowNotLiveOrNoProjection()
    {
        Assert.Contains(Rules(By(), Health(live: false)), r => r.SpecItem == 16);
        Assert.Contains(Rules(By(), Health(projection: false)), r => r.SpecItem == 16);
        Assert.DoesNotContain(Rules(By(), Health()), r => r.SpecItem == 16);
    }

    [Fact]
    public void ASkippedReadingFiresNothing()
    {
        var by = By(
            R("a", "dead-letter-depth", "{\"skipped\":\"x\"}"), R("b", "restarts", "{\"seriesCount\":0,\"series\":[]}"),
            R("c", "lineage:unfinished", "{\"skipped\":\"x\"}"), R("d", "orchestrator-leader", "{\"seriesCount\":0,\"series\":[]}"));
        Assert.Empty(Rules(by));
    }

    [Fact]
    public void ATruncatedReasonsReadingFiresNoNewCause()
    {
        // The same fresh cause as a complete list would flag, but the list hit its row limit.
        var truncated = R("r-reasons", "lineage:reasons",
            $"{{\"truncated\":true,\"reasons\":[{{\"reason\":\"fresh\",\"firstSeen\":\"{To.AddMinutes(-30):O}\",\"count\":1}}]}}");

        Assert.DoesNotContain(Rules(By(truncated)), r => r.SpecItem == 5);
    }

    [Fact]
    public void TheOrchestratorTwinsBreakTheSameRules()
    {
        var rules = Rules(By(
            Prom("orchestrator-dead-letter-depth", ("\"queue\":\"orchestrator-dlq\"", [0, 0, 3])),
            Prom("orchestrator-restarts", ("\"service_name\":\"orchestrator\"", [0, 1, 0])),
            Prom("orchestrator-gate-open", ("\"kind\":\"gate\",\"service_instance_id\":\"o1\"", [1, 0, 1])),
            Prom("orchestrator-not-acked", ("\"service_instance_id\":\"o1\"", [0, 2, 0])),
            Prom("orchestrator-queue-consumers", ("\"queue\":\"orchestrator-results\"", [1, 1, 0]))));

        Assert.Contains(rules, r => r.SpecItem == 6 && r.What.StartsWith("orchestrator dead-letter", StringComparison.Ordinal) && r.ReadingId == "r-orchestrator-dead-letter-depth");
        Assert.Contains(rules, r => r.SpecItem == 10 && r.What.Contains("orchestrator replica", StringComparison.Ordinal));
        Assert.Contains(rules, r => r.SpecItem == 11 && r.What.StartsWith("orchestrator L2 gate", StringComparison.Ordinal));
        Assert.Contains(rules, r => r.SpecItem == 12 && r.What.StartsWith("orchestrator-not-acked", StringComparison.Ordinal));
        Assert.Contains(rules, r => r.SpecItem == 7 && r.ReadingId == "r-orchestrator-queue-consumers");
    }

    [Fact]
    public void ClimbingOrchestratorMemoryIsProjectedUnderItsOwnPanel()
    {
        const double Mi = 1024 * 1024;
        var charge = Enumerable.Range(0, 12).Select(i => (200 + 10 * i) * Mi).ToArray();
        var seeds = SeedFlags.Statistics(By(Prom("orchestrator-memory-vs-limit",
            ("\"kind\":\"charge\",\"service_instance_id\":\"o1\"", charge),
            ("\"kind\":\"limit\",\"service_instance_id\":\"o1\"", Flat(384 * Mi)))));

        var p = Assert.Single(seeds, s => s.Kind == "projection");
        Assert.Equal("orchestrator-memory-vs-limit kind=charge,service_instance_id=o1", p.Subject);
        Assert.Equal("r-orchestrator-memory-vs-limit", p.ReadingId);
    }
}
