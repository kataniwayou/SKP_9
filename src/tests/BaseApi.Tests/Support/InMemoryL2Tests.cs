using StackExchange.Redis;
using Xunit;

namespace BaseApi.Tests.Support;

public sealed class InMemoryL2Tests
{
    [Fact]
    public async Task AHashFieldIsStoredAndReadBack()
    {
        var l2 = new InMemoryL2();

        await l2.Db.HashSetAsync("skp:wf:a", "name", "chain");
        await l2.Db.HashSetAsync("skp:wf:a", [new HashEntry("store", "{}"), new HashEntry("roots", "[]")]);

        Assert.Equal("chain", (string?)await l2.Db.HashGetAsync("skp:wf:a", "name"));
        Assert.Equal("{}", l2.HashValue("skp:wf:a", "store"));
        Assert.True(l2.HasHash("skp:wf:a"));
        Assert.True((await l2.Db.HashGetAsync("skp:wf:a", "missing")).IsNull);
    }

    [Fact]
    public async Task ExpireIsRecordedForAnExistingKeyOnly()
    {
        var l2 = new InMemoryL2();
        await l2.Db.SetAddAsync("skp:proc:p:instances", "pod-0");

        Assert.True(await l2.Db.KeyExpireAsync("skp:proc:p:instances", TimeSpan.FromSeconds(40), ExpireWhen.Always, CommandFlags.None));
        Assert.False(await l2.Db.KeyExpireAsync("skp:absent", TimeSpan.FromSeconds(40), ExpireWhen.Always, CommandFlags.None));
        Assert.Equal(TimeSpan.FromSeconds(40), l2.Ttl("skp:proc:p:instances"));
        Assert.Null(l2.Ttl("skp:absent"));
    }

    [Fact]
    public async Task AStringWrittenWithAnExpiryRecordsItsTtl()
    {
        var l2 = new InMemoryL2();

        await l2.Db.StringSetAsync("skp:proc:p:pod-0", "{}", TimeSpan.FromSeconds(40), When.Always, CommandFlags.None);

        Assert.Equal(TimeSpan.FromSeconds(40), l2.Ttl("skp:proc:p:pod-0"));
    }

    [Fact]
    public async Task SetContainsAnswersMembership()
    {
        var l2 = new InMemoryL2();
        await l2.Db.SetAddAsync("skp:live", "w1");

        Assert.True(await l2.Db.SetContainsAsync("skp:live", "w1"));
        Assert.False(await l2.Db.SetContainsAsync("skp:live", "w2"));
    }

    [Fact]
    public async Task ExistsAndDeleteCoverEveryType()
    {
        var l2 = new InMemoryL2();
        await l2.Db.StringSetAsync("s", "v");
        await l2.Db.HashSetAsync("h", "f", "v");
        await l2.Db.SetAddAsync("set", "m");

        Assert.True(await l2.Db.KeyExistsAsync("h"));
        Assert.True(await l2.Db.KeyExistsAsync("set"));
        Assert.Equal(3, await l2.Db.KeyDeleteAsync(["s", "h", "set"]));
        Assert.False(await l2.Db.KeyExistsAsync("h"));
        Assert.Empty(l2.Members("set"));
    }

    [Fact]
    public async Task TheSnapshotIncludesHashes()
    {
        var l2 = new InMemoryL2();
        await l2.Db.HashSetAsync("skp:step:s", "name", "step-a");

        Assert.Contains("hash skp:step:s.name = step-a", l2.Snapshot());
    }

    [Fact]
    public async Task CopyWithoutReplaceCopiesOnceAndNeverOverwrites()
    {
        var l2 = new InMemoryL2();
        await l2.Db.StringSetAsync("skp:data:a", "bytes");

        Assert.True(await l2.Db.KeyCopyAsync("skp:data:a", "skp:data:b"));
        await l2.Db.StringSetAsync("skp:data:a", "changed");
        Assert.False(await l2.Db.KeyCopyAsync("skp:data:a", "skp:data:b"));
        Assert.False(await l2.Db.KeyCopyAsync("skp:data:absent", "skp:data:c"));

        Assert.Equal("bytes", l2.Value("skp:data:b"));
        Assert.False(l2.Has("skp:data:c"));
    }

    [Fact]
    public async Task SetLengthCountsMembers()
    {
        var l2 = new InMemoryL2();
        await l2.Db.SetAddAsync("skp:set", ["a", "b", "c"]);

        Assert.Equal(3, await l2.Db.SetLengthAsync("skp:set"));
        Assert.Equal(0, await l2.Db.SetLengthAsync("skp:absent"));
    }

    [Fact]
    public async Task FailWritesFaultsMatchingKeysOnly()
    {
        var l2 = new InMemoryL2();
        var oom = new RedisServerException("OOM command not allowed");
        l2.FailWrites(k => k.StartsWith("bad:", StringComparison.Ordinal), oom);

        Assert.Same(oom, await Assert.ThrowsAsync<RedisServerException>(() => l2.Db.StringSetAsync("bad:s", "v")));
        await Assert.ThrowsAsync<RedisServerException>(() => l2.Db.SetAddAsync("bad:set", "m"));
        await Assert.ThrowsAsync<RedisServerException>(() => l2.Db.SetAddAsync("bad:set", ["m"]));
        await Assert.ThrowsAsync<RedisServerException>(() => l2.Db.HashSetAsync("bad:h", "f", "v"));
        await Assert.ThrowsAsync<RedisServerException>(() => l2.Db.HashSetAsync("bad:h", [new HashEntry("f", "v")]));
        await Assert.ThrowsAsync<RedisServerException>(() => l2.Db.CreateBatch().StringSetAsync("bad:b", "v"));

        Assert.False(l2.Has("bad:s"));
        Assert.Empty(l2.Members("bad:set"));
        Assert.False(l2.HasHash("bad:h"));
        Assert.False(l2.Has("bad:b"));

        Assert.True(await l2.Db.StringSetAsync("good:s", "v"));
        Assert.Equal("v", l2.Value("good:s"));
    }

    [Fact]
    public async Task SetNotExistsWritesOnlyAnAbsentKey()
    {
        var l2 = new InMemoryL2();

        Assert.True(await l2.Db.StringSetAsync("skp:data:a", "", null, When.NotExists, CommandFlags.None));
        Assert.False(await l2.Db.StringSetAsync("skp:data:a", "x", null, When.NotExists, CommandFlags.None));

        Assert.Equal("", l2.Value("skp:data:a"));
        Assert.True((await l2.Db.StringGetAsync("skp:data:a")).IsNullOrEmpty);
        Assert.False((await l2.Db.StringGetAsync("skp:data:a")).IsNull);
    }

    [Fact]
    public async Task SetScanYieldsEveryMember()
    {
        var l2 = new InMemoryL2();
        await l2.Db.SetAddAsync("s", ["a", "b", "c"]);
        var seen = new List<string>();
        await foreach (var m in l2.Db.SetScanAsync("s", default, 1000, 0, 0, CommandFlags.None))
        {
            seen.Add(m!);
        }

        Assert.Equal(["a", "b", "c"], seen.Order());
    }

    [Fact]
    public async Task SetDifferenceIsStoredAndCounted()
    {
        var l2 = new InMemoryL2();
        await l2.Db.SetAddAsync("live", ["a", "b", "c"]);
        await l2.Db.SetAddAsync("run", ["a"]);
        var n = await l2.Db.SetCombineAndStoreAsync(SetOperation.Difference, "stale", "live", "run", CommandFlags.None);
        Assert.Equal(2, n);
        Assert.Equal(["b", "c"], l2.Members("stale").Order());
    }

    [Fact]
    public async Task AnEmptyDifferenceLeavesNoKey()
    {
        var l2 = new InMemoryL2();
        await l2.Db.SetAddAsync("live", ["a"]);
        await l2.Db.SetAddAsync("run", ["a"]);
        await l2.Db.SetAddAsync("stale", ["x"]);
        await l2.Db.SetCombineAndStoreAsync(SetOperation.Difference, "stale", "live", "run", CommandFlags.None);
        Assert.Empty(l2.Members("stale"));
    }

    [Fact]
    public async Task FailWritesFaultsSetCombineOnTheDestinationOnly()
    {
        var l2 = new InMemoryL2();
        await l2.Db.SetAddAsync("live", ["a", "b"]);
        await l2.Db.SetAddAsync("run", ["a"]);
        l2.FailWrites(k => k == "stale", new RedisServerException("OOM command not allowed"));

        await Assert.ThrowsAsync<RedisServerException>(
            () => l2.Db.SetCombineAndStoreAsync(SetOperation.Difference, "stale", "live", "run", CommandFlags.None));

        var n = await l2.Db.SetCombineAndStoreAsync(SetOperation.Difference, "other", "live", "run", CommandFlags.None);
        Assert.Equal(1, n);
    }
}
