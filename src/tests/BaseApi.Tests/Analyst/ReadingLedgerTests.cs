using Processor.Analyst.Readings;
using Xunit;

namespace BaseApi.Tests.Analyst;

public sealed class ReadingLedgerTests
{
    private static readonly DateTimeOffset From = new(2026, 11, 28, 0, 0, 0, TimeSpan.Zero);
    private static readonly DateTimeOffset To = From.AddHours(6);

    [Fact]
    public void IdsAreMintedInOrder()
    {
        var ledger = new ReadingLedger();

        var first = ledger.Add("prometheus", "arrival-mean", From, To, """{"mean":1}""");
        var second = ledger.Add("elastic", "health", From, To, """{"n":2}""");

        Assert.Equal("r1", first.Id);
        Assert.Equal("r2", second.Id);
    }

    [Fact]
    public void UnknownReturnsOnlyIdsNotMinted()
    {
        var ledger = new ReadingLedger();
        ledger.Add("redis", "graph", From, To, "{}");

        Assert.Equal(["r9", "mem-3"], ledger.Unknown(["r1", "r9", "mem-3"]));
    }

    [Fact]
    public void FindReturnsTheReading()
    {
        var ledger = new ReadingLedger();
        var added = ledger.Add("lineage", "lineage:abc", From, To, """{"x":[1,2]}""");

        var found = ledger.Find(added.Id);

        Assert.NotNull(found);
        Assert.Equal("""{"x":[1,2]}""", found!.ValueJson);
        Assert.Equal("lineage:abc", found.Subject);
        Assert.Null(ledger.Find("r99"));
    }
}
