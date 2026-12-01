using Processor.Analyst.Memory;
using Processor.Analyst.Readings;
using Xunit;

namespace BaseApi.Tests.Analyst;

public sealed class MemoryLifecycleTests
{
    private static readonly DateTimeOffset Now = new(2026, 11, 28, 12, 0, 0, TimeSpan.Zero);
    private static readonly RunIds Ids = new(Guid.NewGuid(), Guid.NewGuid(), Guid.NewGuid(), Guid.NewGuid());

    private static ReadingLedger Ledger()
    {
        var l = new ReadingLedger();
        l.Add("prometheus", "arrival-mean", Now.AddHours(-1), Now, """{"v":1}""");
        l.Add("elastic", "health", Now.AddHours(-1), Now, """{"v":2}""");
        return l;
    }

    private static MemoryEntry Entry(SuspicionState? state, int runsOpen = 1, DateTimeOffset? firstSeen = null,
        MemoryKind kind = MemoryKind.Suspicion, DateTimeOffset? lastExamined = null) =>
        new(Guid.NewGuid(), kind, Ids.Target, Ids.Monitor, Guid.NewGuid(), Guid.NewGuid(),
            firstSeen ?? Now.AddHours(-1), lastExamined ?? Now.AddHours(-1), state, "subj", "old", null, [], runsOpen, null, null, null);

    private static Conclusion Conc(Guid? id, SuspicionState v, params string[] cited) =>
        new(id, "subj", v, "because", cited, "wait", null);

    [Fact]
    public void AProvenConclusionCitingAMemoryIdIsRejected()
    {
        var (updated, rejected) = MemoryLifecycle.Apply(null, Conc(null, SuspicionState.Proven, "mem-123"), Ledger(), Ids, Now);
        Assert.Null(updated);
        Assert.Contains("mem-123", rejected);
    }

    [Fact]
    public void AProvenConclusionCitingFreshReadingsIsAccepted()
    {
        var (updated, rejected) = MemoryLifecycle.Apply(null, Conc(null, SuspicionState.Proven, "r1", "r2"), Ledger(), Ids, Now);
        Assert.Null(rejected);
        Assert.Equal(SuspicionState.Proven, updated!.State);
        Assert.NotEqual(Guid.Empty, updated.Id);
        Assert.Equal(Now, updated.LastExamined);
        Assert.Equal(Ids.CorrelationId, updated.CorrelationId);
    }

    [Fact]
    public void AProvenConclusionWithNoCitationsIsRejectedAndEntryStays()
    {
        var existing = Entry(SuspicionState.Open);
        var (updated, rejected) = MemoryLifecycle.Apply(existing, Conc(existing.Id, SuspicionState.Proven), Ledger(), Ids, Now);
        Assert.Null(updated);
        Assert.NotNull(rejected);
    }

    [Fact]
    public void ResolvedIsOnlyReachableFromProven()
    {
        var open = Entry(SuspicionState.Open);
        Assert.NotNull(MemoryLifecycle.Apply(open, Conc(open.Id, SuspicionState.Resolved, "r1"), Ledger(), Ids, Now).Rejected);

        var proven = Entry(SuspicionState.Proven);
        var (updated, rejected) = MemoryLifecycle.Apply(proven, Conc(proven.Id, SuspicionState.Resolved, "r1"), Ledger(), Ids, Now);
        Assert.Null(rejected);
        Assert.Equal(SuspicionState.Resolved, updated!.State);
    }

    [Fact]
    public void AFinalEntryCannotBeReopened()
    {
        foreach (var final in new[] { SuspicionState.Resolved, SuspicionState.Disproved, SuspicionState.Expired })
        {
            var existing = Entry(final);
            var (updated, rejected) = MemoryLifecycle.Apply(existing, Conc(existing.Id, SuspicionState.Open), Ledger(), Ids, Now);
            Assert.Null(updated);
            Assert.NotNull(rejected);
        }
    }

    [Fact]
    public void AnUnknownIdIsRejectedAndAnExistingOneIsNeverDuplicated()
    {
        Assert.NotNull(MemoryLifecycle.Apply(null, Conc(Guid.NewGuid(), SuspicionState.Open), Ledger(), Ids, Now).Rejected);
        var existing = Entry(SuspicionState.Open);
        Assert.NotNull(MemoryLifecycle.Apply(existing, Conc(null, SuspicionState.Open), Ledger(), Ids, Now).Rejected);
    }

    [Fact]
    public void ApplyDoesNotTouchRunsOpenAndRefreshesLastExamined()
    {
        var existing = Entry(SuspicionState.Open, runsOpen: 3);
        var (updated, _) = MemoryLifecycle.Apply(existing, Conc(existing.Id, SuspicionState.Open), Ledger(), Ids, Now);
        Assert.Equal(3, updated!.RunsOpen);
        Assert.Equal(Now, updated.LastExamined);
        Assert.Equal(existing.FirstSeen, updated.FirstSeen);
        Assert.Equal(0, MemoryLifecycle.Apply(null, Conc(null, SuspicionState.Open), Ledger(), Ids, Now).Updated!.RunsOpen);
    }

    [Fact]
    public void AnUnexaminedOpenSuspicionExpiresAfter12AgeCalls()
    {
        var list = new[] { Entry(SuspicionState.Open, runsOpen: 0) };
        for (var i = 1; i <= 11; i++)
        {
            list = MemoryLifecycle.Age(list, new HashSet<Guid>(), Ids, Now).ToArray();
            Assert.Equal(SuspicionState.Open, list[0].State);
            Assert.Equal(i, list[0].RunsOpen);
        }
        list = MemoryLifecycle.Age(list, new HashSet<Guid>(), Ids, Now).ToArray();
        Assert.Equal(SuspicionState.Expired, list[0].State);
        // Expiry stamps the moment it closed: the reopen cooldown counts from it.
        Assert.Equal(Now, list[0].LastExamined);
    }

    [Fact]
    public void AnExaminedOpenSuspicionStillExpiresAt12RunsAndAt24Hours()
    {
        var e = Entry(SuspicionState.Open, runsOpen: 11);
        Assert.Equal(SuspicionState.Expired, Assert.Single(MemoryLifecycle.Age([e], new HashSet<Guid> { e.Id }, Ids, Now)).State);
        var ten = Entry(SuspicionState.Open, runsOpen: 10);
        Assert.Equal(SuspicionState.Open, Assert.Single(MemoryLifecycle.Age([ten], new HashSet<Guid> { ten.Id }, Ids, Now)).State);
        var old = Entry(SuspicionState.Open, runsOpen: 1, firstSeen: Now.AddHours(-24));
        Assert.Equal(SuspicionState.Expired, Assert.Single(MemoryLifecycle.Age([old], new HashSet<Guid> { old.Id }, Ids, Now)).State);
    }

    [Fact]
    public void AProvenSuspicionCannotBeDisproved()
    {
        var proven = Entry(SuspicionState.Proven);
        Assert.NotNull(MemoryLifecycle.Apply(proven, Conc(proven.Id, SuspicionState.Disproved, "r1"), Ledger(), Ids, Now).Rejected);
    }

    [Fact]
    public void ANonSuspicionEntryIsRejected()
    {
        var b = Entry(null, kind: MemoryKind.Behaviour);
        Assert.NotNull(MemoryLifecycle.Apply(b, Conc(b.Id, SuspicionState.Open), Ledger(), Ids, Now).Rejected);
    }

    [Fact]
    public void AProjectionWithABadTimestampDoesNotThrow()
    {
        var bad = new Reading("r9", "prometheus", "m", Now, Now, "{\"series\":[{\"points\":[{\"timestamp\":null,\"value\":5}]}]}");
        Assert.Null(MemoryLifecycle.CheckProjection(Projection(100, Now.AddMinutes(-1)), bad, Now).ProjectionHit);
    }

    [Fact]
    public void AnOpenSuspicionExpiresAfter24Hours()
    {
        var e = Entry(SuspicionState.Open, firstSeen: Now.AddHours(-24));
        Assert.Equal(SuspicionState.Expired, Assert.Single(MemoryLifecycle.Age([e], new HashSet<Guid>(), Ids, Now)).State);
    }

    [Fact]
    public void AProvenSuspicionNotExaminedStaysProven()
    {
        var e = Entry(SuspicionState.Proven, runsOpen: 50, firstSeen: Now.AddDays(-20), lastExamined: Now.AddDays(-20));
        Assert.Equal(SuspicionState.Proven, Assert.Single(MemoryLifecycle.Age([e], new HashSet<Guid>(), Ids, Now)).State);
    }

    [Fact]
    public void ABehaviourIsDroppedAfter72HoursUnconfirmed()
    {
        var old = Entry(null, kind: MemoryKind.Behaviour, lastExamined: Now.AddHours(-72));
        var fresh = Entry(null, kind: MemoryKind.Behaviour, lastExamined: Now.AddHours(-71));
        var aged = MemoryLifecycle.Age([old, fresh], new HashSet<Guid>(), Ids, Now);
        Assert.Equal(fresh.Id, Assert.Single(aged).Id);
    }

    private static MemoryEntry Projection(double limit, DateTimeOffset due) =>
        Entry(null, kind: MemoryKind.Projection) with { DueAt = due, EvidenceSummaries = [$"limit={limit}"] };

    private static Reading Actual(double last) => new("r9", "prometheus", "memory-vs-limit", Now.AddHours(-1), Now,
        "{\"seriesCount\":1,\"series\":[{\"labels\":{},\"points\":[{\"timestamp\":\"2026-11-28T10:00:00.0000000+00:00\",\"value\":1},{\"timestamp\":\"2026-11-28T11:00:00.0000000+00:00\",\"value\":" + last + "}]}]}");

    [Fact]
    public void AProjectionPastDueIsCheckedHitOrMiss()
    {
        Assert.True(MemoryLifecycle.CheckProjection(Projection(100, Now.AddMinutes(-1)), Actual(95), Now).ProjectionHit);
        Assert.True(MemoryLifecycle.CheckProjection(Projection(100, Now.AddMinutes(-1)), Actual(130), Now).ProjectionHit);
        Assert.False(MemoryLifecycle.CheckProjection(Projection(100, Now.AddMinutes(-1)), Actual(50), Now).ProjectionHit);
        Assert.Null(MemoryLifecycle.CheckProjection(Projection(100, Now.AddHours(1)), Actual(130), Now).ProjectionHit);
    }

    private static RememberRequest Rem(Guid? id, MemoryKind kind, params string[] cited) =>
        new(id, kind, "expander bursts", "bursts of 100-150 every few hours from a few inputs", cited);

    [Fact]
    public void RememberCreatesABehaviourFromFreshReadings()
    {
        var (entry, rejected) = MemoryLifecycle.Remember(null, Rem(null, MemoryKind.Behaviour, "r1", "r1"), Ledger(), Ids, Now);

        Assert.Null(rejected);
        Assert.Equal(MemoryKind.Behaviour, entry!.Kind);
        Assert.Null(entry.State);
        Assert.Equal(Now, entry.LastExamined);
        Assert.Equal(["r1: prometheus/arrival-mean"], entry.EvidenceSummaries);
        Assert.Equal(Ids.Target, entry.TargetWorkflowId);
    }

    [Fact]
    public void RememberReconfirmsARecalledTrend()
    {
        var old = Entry(null, kind: MemoryKind.Trend, lastExamined: Now.AddHours(-50));

        var (entry, rejected) = MemoryLifecycle.Remember(old, Rem(old.Id, MemoryKind.Trend, "r2"), Ledger(), Ids, Now);

        Assert.Null(rejected);
        Assert.Equal(old.Id, entry!.Id);
        Assert.Equal(Now, entry.LastExamined);
        Assert.Equal(old.FirstSeen, entry.FirstSeen);
        Assert.Equal("bursts of 100-150 every few hours from a few inputs", entry.Summary);
        Assert.Equal(["r2: elastic/health"], entry.EvidenceSummaries);
        Assert.Equal(Ids.ExecutionId, entry.ExecutionId);
    }

    [Fact]
    public void RememberCitingAMemoryIdOrNothingIsRejected()
    {
        var (a, whyA) = MemoryLifecycle.Remember(null, Rem(null, MemoryKind.Behaviour, "mem-123"), Ledger(), Ids, Now);
        Assert.Null(a);
        Assert.Contains("mem-123", whyA);

        var (b, whyB) = MemoryLifecycle.Remember(null, Rem(null, MemoryKind.Behaviour), Ledger(), Ids, Now);
        Assert.Null(b);
        Assert.NotNull(whyB);
    }

    [Fact]
    public void RememberRefusesTheWrongKind()
    {
        var suspicion = Entry(SuspicionState.Open);
        Assert.NotNull(MemoryLifecycle.Remember(suspicion, Rem(suspicion.Id, MemoryKind.Behaviour, "r1"), Ledger(), Ids, Now).Rejected);

        var trend = Entry(null, kind: MemoryKind.Trend);
        Assert.NotNull(MemoryLifecycle.Remember(trend, Rem(trend.Id, MemoryKind.Behaviour, "r1"), Ledger(), Ids, Now).Rejected);

        Assert.NotNull(MemoryLifecycle.Remember(null, Rem(null, MemoryKind.Projection, "r1"), Ledger(), Ids, Now).Rejected);
        Assert.NotNull(MemoryLifecycle.Remember(null, Rem(Guid.NewGuid(), MemoryKind.Behaviour, "r1"), Ledger(), Ids, Now).Rejected);
    }

    [Fact]
    public void ADuplicateCitationIsRecordedOnce()
    {
        var (updated, _) = MemoryLifecycle.Apply(null, Conc(null, SuspicionState.Proven, "r1", "r1", "r2"), Ledger(), Ids, Now);

        Assert.Equal(2, updated!.EvidenceSummaries.Count);
    }

    [Fact]
    public void ATrendIsDroppedAfter72HoursUnconfirmedLikeABehaviour()
    {
        var old = Entry(null, kind: MemoryKind.Trend, lastExamined: Now.AddHours(-72));
        var fresh = Entry(null, kind: MemoryKind.Trend, lastExamined: Now.AddHours(-71));

        var aged = MemoryLifecycle.Age([old, fresh], new HashSet<Guid>(), Ids, Now);

        Assert.Equal(fresh.Id, Assert.Single(aged).Id);
    }

    [Fact]
    public void AConclusionRecordsTheNumbersItsCitedReadingsDoNotHold()
    {
        var ledger = new ReadingLedger();
        var r = ledger.Add("prometheus", "memory-vs-limit", Now.AddHours(-6), Now,
            "{\"series\":[{\"points\":[{\"value\":125829120}]}]}");

        var (updated, rejected) = MemoryLifecycle.Apply(null,
            new Conclusion(null, "leak", SuspicionState.Proven, "charge reached 120 MiB, about 2870 times the floor", [r.Id], null, null),
            ledger, Ids, Now);

        Assert.Null(rejected);
        Assert.Equal(["2870"], updated!.UnverifiedNumbers);
    }

    [Theory]
    [InlineData("Environment-wide recurring pauses silencing business and ops telemetry simultaneously", true)]
    [InlineData("expander failure bursts at the archive step", false)]
    public void ASubjectOfTheSameWordsRepeatsAnExpiredSuspicion(string subject, bool repeats)
    {
        var expired = new MemoryEntry(Guid.NewGuid(), MemoryKind.Suspicion, Guid.NewGuid(), Guid.NewGuid(), Guid.NewGuid(), Guid.NewGuid(),
            DateTimeOffset.UnixEpoch, DateTimeOffset.UnixEpoch, SuspicionState.Expired,
            "Environment-wide recurring pauses silencing all business and ops series simultaneously (episodes 04:14-04:38, 04:50-04:55)",
            "", null, [], 12, null, null, null);

        Assert.Equal(repeats, MemoryLifecycle.Repeats(subject, null, [expired]) is not null);
        Assert.Same(expired, MemoryLifecycle.Repeats("anything", expired.Id, [expired]));
    }

    [Fact]
    public void ARememberNamingOneSuspicionIsNotARollUp()
    {
        var a = Guid.NewGuid();
        var b = Guid.NewGuid();

        Assert.Null(MemoryLifecycle.RollUp("cadence", $"see {a:D}", [a, b]));
        Assert.NotNull(MemoryLifecycle.RollUp("cadence", $"see {a.ToString("D")[..8]} and {b.ToString("D")[..8].ToUpperInvariant()}", [a, b]));
    }

    [Fact]
    public void ASuspicionExpiredByAgeIsStampedWithTheMomentItExpired()
    {
        var old = Entry(SuspicionState.Open, runsOpen: 1, firstSeen: Now.AddHours(-30)) with { LastExamined = Now.AddHours(-26) };

        var expired = Assert.Single(MemoryLifecycle.Age([old], new HashSet<Guid>(), Ids, Now));

        Assert.Equal(SuspicionState.Expired, expired.State);
        Assert.Equal(Now, expired.LastExamined);
    }

    [Theory]
    [InlineData("A steady third of all items cancelled at sk-normalizer-sample (S8) by whitelist rejection", "Mass cancellations at sk-normalizer-sample (S8, step 4e36b683)", true)]
    [InlineData("Orchestrator memory drift (worst replica share of limit)", "Orchestrator memory climbing (orchestrator-1, orchestrator-2)", true)]
    [InlineData("Orchestrator restarts", "Orchestrator memory climbing", false)]
    public void TheLiveRefiledSubjectsAreRecognisedAsRepeats(string refiled, string closed, bool repeats)
    {
        var entry = Entry(SuspicionState.Disproved) with { Subject = closed };

        Assert.Equal(repeats, MemoryLifecycle.Repeats(refiled, null, [entry]) is not null);
    }
}
