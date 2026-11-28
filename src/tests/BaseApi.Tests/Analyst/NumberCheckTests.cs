using Processor.Analyst.Readings;
using Xunit;

namespace BaseApi.Tests.Analyst;

/// <summary>Numbers in the model's prose against the values of the readings they should come from: flagged, never rejected.</summary>
public sealed class NumberCheckTests
{
    private static readonly DateTimeOffset Now = new(2026, 11, 28, 12, 0, 0, TimeSpan.Zero);

    private static Reading R(string json, double hours = 6) => new("r1", "prometheus", "memory-vs-limit", Now.AddHours(-hours), Now, json);

    [Fact]
    public void ANumberTheReadingHoldsIsVerifiedAndOneItDoesNotIsFlagged()
    {
        var reading = R("""{"executions":2870,"topReasonShare":1.0,"reasons":[{"reason":"artist not whitelisted","count":2870}]}""");

        var unverified = NumberCheck.Unverified("2870 cancelled with one reason at 100% share; 3100 earlier", [reading]);

        Assert.Equal(["3100"], unverified);
    }

    [Fact]
    public void RoundingWithinOnePercentOrOneUnitOfTheLastDigitIsVerified()
    {
        var reading = R("""{"value":119.63,"other":0.333333}""");

        Assert.Empty(NumberCheck.Unverified("about 120 and 119.6, a third is 0.33, or 33%", [reading]));
        Assert.Equal(["125"], NumberCheck.Unverified("125", [reading]));
    }

    [Fact]
    public void ByteUnitsAreConvertedInBothPowers()
    {
        var reading = R("""{"series":[{"points":[{"value":125829120},{"value":402653184}]}]}""");

        // 125829120 B = 120 MiB = 125.8 MB; 402653184 B = 384 MiB = 0.375 GiB.
        Assert.Empty(NumberCheck.Unverified("charge 120 MiB, ~126MB, limit 384MiB or 0.375 GiB", [reading]));
        Assert.Equal(["200 MB"], NumberCheck.Unverified("charge 200 MB", [reading]));
    }

    [Fact]
    public void NumbersInsideIdsTimestampsAndReadingIdsAreIgnored()
    {
        var reading = R("""{"v":1}""");

        var text = "r12 and r3 show step 3825ced5-62b7-4eed-b7b8-9551f7e82752 on S6 (k8s, worker-2) at "
                   + "2026-11-28T08:00:00Z and 08:05, mem-3825ced5-62b7-4eed-b7b8-9551f7e82752";

        Assert.Empty(NumberCheck.Unverified(text, [reading]));
    }

    [Fact]
    public void TheSpanOfAReadingAndCountsInsideItsTextAreValuesToo()
    {
        var reading = R("""{"reason":"skp-paths was not ready within 10 s","rows":[1,2,3,4]}""", hours: 6);

        Assert.Empty(NumberCheck.Unverified("over the last 6 h, 4 rows, all within 10 s", [reading]));
    }

    [Fact]
    public void EachUnverifiedNumberIsListedOnceAsWritten()
    {
        Assert.Equal(["9", "1,234"], NumberCheck.Unverified("9 then 9 then 1,234", [R("""{"v":1}""")]));
        Assert.Empty(NumberCheck.Unverified(null, [R("{}")]));
        Assert.Empty(NumberCheck.Unverified("no figures here", []));
    }
}
