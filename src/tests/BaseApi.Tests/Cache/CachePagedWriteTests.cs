using System.Runtime.CompilerServices;
using System.Text.Json;
using BaseApi.Service.Features.Orchestration.Projection;
using BaseApi.Tests.Support;
using Messaging.Contracts.Projections;
using NSubstitute;
using StackExchange.Redis;
using Xunit;

namespace BaseApi.Tests.Cache;

/// <summary>
/// One cache root written to L2 page by page: kept keys overwritten in place, new ones added, removed ones
/// deleted only after every page is in, and a torn run that a rerun repairs to the clean run's end state.
/// </summary>
public sealed class CachePagedWriteTests
{
    private static readonly Guid W = Guid.Parse("11111111-1111-1111-1111-111111111111");
    private const string Root = "artists";

    private static L2ProjectionWriter Writer(InMemoryL2 l2) => new(l2.Multiplexer, FakeStepRows.Everything());

    private static string Entry(string key) => L2ProjectionKeys.CacheEntry(W, Root, key);

    private static string KeySet => L2ProjectionKeys.CacheKeySet(W, Root);

    private static CancellationToken Ct => TestContext.Current.CancellationToken;

    private static async IAsyncEnumerable<IReadOnlyList<KeyValuePair<string, string>>> Pages(
        params Dictionary<string, string>[] pages)
    {
        foreach (var page in pages)
        {
            await Task.Yield();
            yield return page.ToList();
        }
    }

    private static async Task<InMemoryL2> SeededAsync(Dictionary<string, string> items)
    {
        var l2 = new InMemoryL2();
        await Writer(l2).WriteCachePagedAsync(W, Root, Pages(items), Ct);
        return l2;
    }

    /// <summary>The store's state without the per-run sets, which carry a fresh run id each time.</summary>
    private static string WithoutRunSets(InMemoryL2 l2)
        => string.Join("\n", l2.Snapshot().Split('\n').Where(l => !l.Contains(":run:") && !l.Contains(":stale:")));

    [Fact]
    public async Task AddedKeptChangedAndRemovedKeysEndRight()
    {
        var l2 = await SeededAsync(new() { ["a"] = "1", ["b"] = "2", ["gone"] = "x" });

        var written = await Writer(l2).WriteCachePagedAsync(W, Root,
            Pages(new Dictionary<string, string> { ["a"] = "1" }, new() { ["b"] = "22", ["c"] = "3" }), Ct);

        Assert.Equal(3, written);
        Assert.Equal("1", l2.Value(Entry("a")));
        Assert.Equal("22", l2.Value(Entry("b")));
        Assert.Equal("3", l2.Value(Entry("c")));
        Assert.False(l2.Has(Entry("gone")));
        Assert.Equal(new[] { "a", "b", "c" }, l2.Members(KeySet));
        Assert.Equal("[]", l2.Value(L2ProjectionKeys.Cache(W, Root)));
    }

    [Fact]
    public async Task ATornRunRerunEndsLikeACleanRun()
    {
        var seed = new Dictionary<string, string> { ["a"] = "1", ["b"] = "2", ["old"] = "o" };
        Dictionary<string, string>[] pages = [new() { ["a"] = "11", ["c"] = "3" }, new() { ["b"] = "22", ["c"] = "3", ["d"] = "4" }];

        var torn = await SeededAsync(seed);
        var calls = 0;
        torn.FailWrites(k => k.EndsWith(":c", StringComparison.Ordinal) && calls++ > 0,
            new RedisServerException("OOM command not allowed"));

        await Assert.ThrowsAsync<RedisServerException>(
            () => Writer(torn).WriteCachePagedAsync(W, Root, Pages(pages), Ct));

        // Torn after the first page: nothing removed yet, and nothing written that the key set misses.
        Assert.True(torn.Has(Entry("old")));
        Assert.Contains("old", torn.Members(KeySet));

        var rerunL2 = new InMemoryL2();
        await Writer(rerunL2).WriteCachePagedAsync(W, Root, Pages(seed), Ct);
        await Writer(rerunL2).WriteCachePagedAsync(W, Root, Pages(pages), Ct);

        // Clear the fault (FailWrites cannot be undone, so the predicate stops matching) and rerun.
        calls = int.MinValue;
        await Writer(torn).WriteCachePagedAsync(W, Root, Pages(pages), Ct);

        Assert.Equal(WithoutRunSets(rerunL2), WithoutRunSets(torn));

        var members = torn.Members(KeySet).ToHashSet(StringComparer.Ordinal);
        var prefix = L2ProjectionKeys.Cache(W, Root) + ":";
        foreach (var key in torn.Keys().Where(k => k.StartsWith(prefix, StringComparison.Ordinal)))
        {
            Assert.Contains(key[prefix.Length..], members);
        }
    }

    [Fact]
    public async Task ATornBatchNeverLeavesAnUnrecordedEntry()
    {
        // A pipelined batch torn part-way: the fake applies each command as it is queued, so a fault that
        // starts at the 2nd page's ":c" SET and then matches every later write models "prefix applied, the
        // rest dropped". Were the entry SETs queued before the SADDs, the applied prefix would hold the new
        // entry "b" with its name in no set.
        var l2 = await SeededAsync(new() { ["a"] = "1" });
        var torn = false;
        l2.FailWrites(k => torn |= k == Entry("c"), new RedisConnectionException(ConnectionFailureType.SocketClosed, "torn"));

        await Assert.ThrowsAsync<RedisConnectionException>(() => Writer(l2).WriteCachePagedAsync(W, Root,
            Pages(new Dictionary<string, string> { ["a"] = "11" }, new() { ["b"] = "2", ["c"] = "3" }), Ct));

        var members = l2.Members(KeySet).ToHashSet(StringComparer.Ordinal);
        var prefix = L2ProjectionKeys.Cache(W, Root) + ":";
        var entries = l2.Keys().Where(k => k.StartsWith(prefix, StringComparison.Ordinal)).ToList();
        Assert.NotEmpty(entries);
        foreach (var key in entries)
        {
            Assert.Contains(key[prefix.Length..], members);
        }
    }

    [Fact]
    public async Task ARefusedNameMeansNoEntryOfThatPageIsWritten()
    {
        // With noeviction Redis judges each command on its own: a refused SADD can be followed by an
        // accepted SET. Only the live key set's SADD of page 2 is refused here; the run-set SADD and the
        // entry SETs would be accepted. Were they all in one pipeline, "c" would be written and recorded nowhere.
        var l2 = new InMemoryL2();
        var keySetAdds = 0;
        l2.FailWrites(k => k == KeySet && ++keySetAdds == 2, new RedisServerException("OOM command not allowed"));

        await Assert.ThrowsAsync<RedisServerException>(() => Writer(l2).WriteCachePagedAsync(W, Root,
            Pages(new Dictionary<string, string> { ["a"] = "1" }, new() { ["b"] = "2", ["c"] = "3" }), Ct));

        Assert.Equal("1", l2.Value(Entry("a")));
        Assert.False(l2.Has(Entry("b")));
        Assert.False(l2.Has(Entry("c")));
        AssertEveryEntryRecorded(l2);
    }

    [Fact]
    public async Task EachPageWritesItsEntriesInOneMsetAllOrNothing()
    {
        // One command per page, not one per entry (a 1M-row start spent most of its 11.7 s on per-entry SETs).
        // A refused MSET writes none of its page: "b" is refused, so "c", in the same page, is not written either.
        var l2 = new InMemoryL2();
        l2.FailWrites(k => k == Entry("b"), new RedisServerException("OOM command not allowed"));

        await Assert.ThrowsAsync<RedisServerException>(() => Writer(l2).WriteCachePagedAsync(W, Root,
            Pages(new Dictionary<string, string> { ["a"] = "1" }, new() { ["b"] = "2", ["c"] = "3" }), Ct));

        await l2.Db.Received(2).StringSetAsync(
            Arg.Any<KeyValuePair<RedisKey, RedisValue>[]>(), When.Always, Arg.Any<CommandFlags>());
        Assert.Equal("1", l2.Value(Entry("a")));
        Assert.False(l2.Has(Entry("b")));
        Assert.False(l2.Has(Entry("c")));
        AssertEveryEntryRecorded(l2);
    }

    [Fact]
    public async Task ARunSetGoneBeforeTheDiffStopsTheRunBeforeItDeletesAnything()
    {
        // Deleted once every page is in, before the stale diff: without the guard every live name would
        // count as stale and every entry would be deleted.
        var l2 = await SeededAsync(new() { ["a"] = "1", ["b"] = "2" });

        async IAsyncEnumerable<IReadOnlyList<KeyValuePair<string, string>>> DropsRunSetAfterLast()
        {
            await Task.Yield();
            yield return new Dictionary<string, string> { ["a"] = "11" }.ToList();
            await Task.Yield();
            yield return new Dictionary<string, string> { ["b"] = "22" }.ToList();
            await l2.Db.KeyDeleteAsync(RunKey(l2));
        }

        var ex = await Assert.ThrowsAsync<InvalidOperationException>(
            () => Writer(l2).WriteCachePagedAsync(W, Root, DropsRunSetAfterLast(), Ct));

        Assert.Equal("run set expired", ex.Message);
        Assert.Equal("11", l2.Value(Entry("a")));
        Assert.Equal("22", l2.Value(Entry("b")));
        Assert.Equal(new[] { "a", "b" }, l2.Members(KeySet));
    }

    [Fact]
    public async Task ARunSetGoneBeforeTheLastPageStopsTheRunBeforeItDeletesAnything()
    {
        // Deleted before the last page: that page's SADD recreates the run set holding only its own names,
        // so a bare EXISTS would pass and the diff would delete page 1's live entry.
        var l2 = await SeededAsync(new() { ["a"] = "1", ["b"] = "2" });

        async IAsyncEnumerable<IReadOnlyList<KeyValuePair<string, string>>> DropsRunSetBeforeLast()
        {
            await Task.Yield();
            yield return new Dictionary<string, string> { ["a"] = "11" }.ToList();
            await l2.Db.KeyDeleteAsync(RunKey(l2));
            yield return new Dictionary<string, string> { ["b"] = "22" }.ToList();
        }

        var ex = await Assert.ThrowsAsync<InvalidOperationException>(
            () => Writer(l2).WriteCachePagedAsync(W, Root, DropsRunSetBeforeLast(), Ct));

        Assert.Equal("run set expired", ex.Message);
        Assert.Equal("11", l2.Value(Entry("a")));
        Assert.Equal(new[] { "a", "b" }, l2.Members(KeySet));
    }

    /// <summary>The one run set in the store (its run id is fresh per run).</summary>
    private static string RunKey(InMemoryL2 l2)
    {
        var line = l2.Snapshot().Split('\n').Single(l => l.Contains(":run:"));
        return line["set ".Length..line.IndexOf(" = ", StringComparison.Ordinal)];
    }

    private static void AssertEveryEntryRecorded(InMemoryL2 l2)
    {
        var members = l2.Members(KeySet).ToHashSet(StringComparer.Ordinal);
        var prefix = L2ProjectionKeys.Cache(W, Root) + ":";
        foreach (var key in l2.Keys().Where(k => k.StartsWith(prefix, StringComparison.Ordinal)))
        {
            Assert.Contains(key[prefix.Length..], members);
        }
    }

    [Fact]
    public async Task AKeptKeyIsNeverMissingBetweenBatches()
    {
        var l2 = await SeededAsync(new() { ["a"] = "1", ["b"] = "2" });

        async IAsyncEnumerable<IReadOnlyList<KeyValuePair<string, string>>> Checked(
            [EnumeratorCancellation] CancellationToken ct = default)
        {
            foreach (var page in new[] { new Dictionary<string, string> { ["b"] = "22" }, new() { ["c"] = "3" } })
            {
                await Task.Yield();
                Assert.True(l2.Has(Entry("a")) && l2.Has(Entry("b")));
                yield return page.ToList();
            }
        }

        await Writer(l2).WriteCachePagedAsync(W, Root, Checked(Ct), Ct);

        Assert.False(l2.Has(Entry("a")));
        Assert.Equal("22", l2.Value(Entry("b")));
    }

    [Fact]
    public async Task RunAndStaleSetsAreGoneAfterwards()
    {
        var l2 = await SeededAsync(new() { ["a"] = "1", ["gone"] = "x" });

        await Writer(l2).WriteCachePagedAsync(W, Root, Pages(new Dictionary<string, string> { ["a"] = "1" }, new() { ["b"] = "2" }), Ct);

        Assert.DoesNotContain(":run:", l2.Snapshot());
        Assert.DoesNotContain(":stale:", l2.Snapshot());
    }

    [Fact]
    public async Task TheRunSetCarriesATtl()
    {
        var l2 = new InMemoryL2();
        l2.FailWrites(k => k.EndsWith(":c", StringComparison.Ordinal),
            new RedisServerException("OOM command not allowed"));

        await Assert.ThrowsAsync<RedisServerException>(() => Writer(l2).WriteCachePagedAsync(W, Root,
            Pages(new Dictionary<string, string> { ["a"] = "1" }, new() { ["c"] = "3" }), Ct));

        var runLine = l2.Snapshot().Split('\n').Single(l => l.Contains(":run:"));
        var runKey = runLine["set ".Length..runLine.IndexOf(" = ", StringComparison.Ordinal)];
        Assert.Equal(L2CacheRoot.RunSetTtl, l2.Ttl(runKey));
        Assert.Equal(TimeSpan.FromMinutes(15), l2.Ttl(runKey));
    }

    [Fact]
    public async Task AnEmptyCacheLeavesTheMarkerAndNoEntries()
    {
        var l2 = await SeededAsync(new() { ["a"] = "1" });

        var written = await Writer(l2).WriteCachePagedAsync(W, Root, Pages(), Ct);

        Assert.Equal(0, written);
        Assert.Equal("[]", l2.Value(L2ProjectionKeys.Cache(W, Root)));
        Assert.False(l2.Has(Entry("a")));
        Assert.Empty(l2.Members(KeySet));
    }

    [Fact]
    public async Task ALegacyListRootLosesItsStaleNames()
    {
        var l2 = new InMemoryL2();
        await l2.Db.StringSetAsync(L2ProjectionKeys.Cache(W, Root), JsonSerializer.Serialize(new[] { "a", "old" }));
        await l2.Db.StringSetAsync(Entry("a"), "1");
        await l2.Db.StringSetAsync(Entry("old"), "o");

        await Writer(l2).WriteCachePagedAsync(W, Root, Pages(new Dictionary<string, string> { ["a"] = "11" }), Ct);

        Assert.False(l2.Has(Entry("old")));
        Assert.Equal("11", l2.Value(Entry("a")));
        Assert.Equal("[]", l2.Value(L2ProjectionKeys.Cache(W, Root)));
        Assert.Equal(new[] { "a" }, l2.Members(KeySet));
    }

    [Fact]
    public async Task RewriteSkipsARootTheStartDidNotRecord()
    {
        var l2 = new InMemoryL2();
        await l2.Db.HashSetAsync(L2ProjectionKeys.Workflow(W),
            [new HashEntry(L2ProjectionKeys.RootsField, JsonSerializer.Serialize(new[] { "other" }))]);
        var before = l2.Snapshot();

        var written = await Writer(l2).RewriteRecordedCacheAsync(W, Root, Pages(new Dictionary<string, string> { ["a"] = "1" }), Ct);

        Assert.False(written);
        Assert.Equal(before, l2.Snapshot());
    }

    [Fact]
    public async Task RewriteWritesARecordedRoot()
    {
        var l2 = new InMemoryL2();
        await l2.Db.HashSetAsync(L2ProjectionKeys.Workflow(W),
            [new HashEntry(L2ProjectionKeys.RootsField, JsonSerializer.Serialize(new[] { Root }))]);

        var written = await Writer(l2).RewriteRecordedCacheAsync(W, Root, Pages(new Dictionary<string, string> { ["a"] = "1" }), Ct);

        Assert.True(written);
        Assert.Equal("1", l2.Value(Entry("a")));
        Assert.Equal(new[] { "a" }, l2.Members(KeySet));
    }

    [Fact]
    public async Task AnOomBatchThrowsTheServerError()
    {
        var l2 = new InMemoryL2();
        l2.FailWrites(_ => true, new RedisServerException("OOM command not allowed"));

        await Assert.ThrowsAsync<RedisServerException>(() => Writer(l2).WriteCachePagedAsync(W, Root,
            Pages(new Dictionary<string, string> { ["a"] = "1" }), Ct));
    }

    [Fact]
    public async Task AnEmptyKeyIsWrittenButNotRecordedOrCounted()
    {
        var l2 = new InMemoryL2();

        var written = await Writer(l2).WriteCachePagedAsync(W, Root,
            Pages(new Dictionary<string, string> { [""] = "blank", ["a"] = "1" }, new() { ["a"] = "1" }), Ct);

        Assert.Equal(1, written);
        Assert.Equal(new[] { "a" }, l2.Members(KeySet));
    }
}
