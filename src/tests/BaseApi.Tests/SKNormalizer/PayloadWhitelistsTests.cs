using BaseApi.Tests.Support;
using BaseProcessor.Core.Processing;
using Messaging.Contracts.Projections;
using NSubstitute;
using Processor.SKNormalizer;
using Xunit;

namespace BaseApi.Tests.SKNormalizer;

/// <summary>
/// The per-dispatch role map: one whitelist per role, each reading the root the payload named for it.
/// <para>
/// <b>Two roles must read two roots.</b> The failure this guards is the quiet one — both roles served
/// from one dictionary, so the album list answers for the artist and every assertion about "a hit"
/// still passes. Seeding the same key with different values under each root is what tells them apart.
/// </para>
/// </summary>
public sealed class PayloadWhitelistsTests
{
    private static readonly Guid W = Guid.Parse("11111111-1111-1111-1111-111111111111");

    private static PayloadWhitelists Build(InMemoryL2 l2, Dictionary<string, string>? roots)
        => new(l2.Multiplexer, W, roots, new RecordingLogger<RedisFieldWhitelist>());

    private static async Task Seed(InMemoryL2 l2, string root, string key, string value)
    {
        await l2.Db.StringSetAsync(L2ProjectionKeys.Cache(W, root), $"""["{key}"]""");
        await l2.Db.StringSetAsync(L2ProjectionKeys.CacheEntry(W, root, key), value);
    }

    [Fact]
    public async Task EachRoleReadsItsOwnRoot()
    {
        var l2 = new InMemoryL2();
        await Seed(l2, "approved-artists", "Same Key", "from the artist list");
        await Seed(l2, "approved-albums", "Same Key", "from the album list");

        var whitelists = Build(l2, new() { ["artist"] = "approved-artists", ["album"] = "approved-albums" });

        Assert.True(whitelists.For("artist").TryGet("Same Key", out var artist));
        Assert.True(whitelists.For("album").TryGet("Same Key", out var album));

        Assert.Equal("from the artist list", artist);
        Assert.Equal("from the album list", album);
    }

    [Fact]
    public async Task ARoleIsBuiltOnceAndOnlyWhenAsked()
    {
        // LAZY, so a document with no items — or a handler that never reaches its lookup — costs no
        // store round trip. And ONCE per role, so the projected-dictionary check (one read) is paid
        // once per dispatch rather than once per item.
        var l2 = new InMemoryL2();
        await Seed(l2, "approved-artists", "A", "A");

        var whitelists = Build(l2, new() { ["artist"] = "approved-artists" });

        var first = whitelists.For("artist");
        var second = whitelists.For("artist");

        Assert.Same(first, second);
        l2.Multiplexer.DidNotReceive().GetDatabase();

        Assert.True(first.TryGet("A", out _));
        l2.Multiplexer.Received().GetDatabase();
    }

    [Fact]
    public void AMissingRoleIsAPayloadDefectNamingTheRole()
    {
        // A role the payload did not name is not a miss: refusing would cancel every document of a
        // step whose root was merely forgotten, which reads exactly like a list approving nobody.
        var whitelists = Build(new InMemoryL2(), new() { ["artist"] = "approved-artists" });

        var ex = Assert.Throws<FailedException>(() => whitelists.For("album").TryGet("x", out _));

        Assert.Contains("'album'", ex.Message, StringComparison.Ordinal);
        Assert.Contains("whitelists.album", ex.Message, StringComparison.Ordinal);
    }

    [Theory]
    [InlineData(null)]
    [InlineData("   ")]
    public void ABlankRootIsTheSameDefectAsAMissingOne(string? root)
    {
        var roots = root is null ? null : new Dictionary<string, string> { ["artist"] = root };
        var whitelists = Build(new InMemoryL2(), roots);

        var ex = Assert.Throws<FailedException>(() => whitelists.For("artist").TryGet("x", out _));

        Assert.Contains("'artist'", ex.Message, StringComparison.Ordinal);
    }

    [Fact]
    public void ARootWithAColonIsAPayloadDefectNamingTheRole()
    {
        // The schema refuses a colon at Start; a payload that slipped past it must surface as the
        // payload defect it is, not as RedisFieldWhitelist's ArgumentException (a programming error).
        var whitelists = Build(new InMemoryL2(), new() { ["artist"] = "a:b" });

        var ex = Assert.Throws<FailedException>(() => whitelists.For("artist").TryGet("x", out _));

        Assert.Contains("'artist'", ex.Message, StringComparison.Ordinal);
        Assert.Contains("':'", ex.Message, StringComparison.Ordinal);
    }
}
