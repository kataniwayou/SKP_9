using System.Text.Json;
using BaseProcessor.Core.Configuration;
using Processor.SKNormalizer;
using Xunit;

namespace BaseApi.Tests.SKNormalizer;

/// <summary>
/// The whitelist seam: a map of role to cache root.
/// <para>
/// <c>ProcessorConfig.SerializerOptions</c> leaves <c>UnmappedMemberHandling</c> at its default of
/// Skip, so a payload carrying a property the record does not declare is silently discarded — the
/// exact failure that looks like a whitelist matching nothing. These pin what binds and, as
/// importantly, what quietly does not.
/// </para>
/// </summary>
public sealed class SKNormalizerConfigTests
{
    private static SKNormalizerConfig? Bind(string payload) =>
        JsonSerializer.Deserialize<SKNormalizerConfig>(payload, ProcessorConfig.SerializerOptions);

    [Fact]
    public void APayloadCarryingWhitelistsBindsEveryRole()
    {
        var config = Bind("""{"handler":"Acme","whitelists":{"artist":"a","album":"b"}}""");

        Assert.NotNull(config!.Whitelists);
        Assert.Equal(2, config.Whitelists.Count);
        Assert.Equal("a", config.Whitelists["artist"]);
        Assert.Equal("b", config.Whitelists["album"]);
    }

    [Fact]
    public void AnOldCacheRootPayloadBindsNothing()
    {
        // THE RENAME'S ONE QUIET FAILURE, pinned so nobody has to rediscover it during a deploy.
        // UnmappedMemberHandling is Skip, so a payload left at the pre-roles shape does not throw --
        // cacheRoot binds to nothing and Whitelists is null, which the processor then treats as a
        // handler that names no roots. For Acme that surfaces at the first lookup as a payload defect
        // naming the 'artist' role, not at startup, which is why the schema row and the assignment
        // have to move together.
        var config = Bind("""{"handler":"Acme","cacheRoot":"x"}""");

        Assert.Null(config!.Whitelists);
    }

    [Fact]
    public void APayloadOmittingItLeavesItNull()
    {
        // Null is what a handler that checks nothing runs with, and what a handler that does check a
        // field reports as a payload defect on its first lookup rather than a cache miss.
        var config = Bind("""{"handler":"Acme"}""");

        Assert.Null(config!.Whitelists);
    }

    [Fact]
    public void TheHandlerStillBinds()
    {
        Assert.Equal("Acme", Bind("""{"handler":"Acme"}""")!.Handler);
    }
}
