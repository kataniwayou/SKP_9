using System.Text;
using System.Text.Json;
using BaseProcessor.Core.Startup;
using BaseProcessor.Core.Validation;
using Messaging.Contracts;
using Microsoft.Extensions.Configuration;
using Microsoft.Extensions.DependencyInjection;
using Microsoft.Extensions.Hosting;
using Processor.SKNormalizer;
using Xunit;

namespace BaseApi.Tests.SKNormalizer;

public sealed class SKNormalizerConfigSchemaTests
{
    private static readonly ProcessorIdentityFound Identity = new(
        Guid.Parse("77777777-7777-7777-7777-777777777777"),
        InputSchemaId: null, OutputSchemaId: null, ConfigSchemaId: null,
        Name: "sk-normalizer", Version: "1.0.0");

    private static string Definition()
        => File.ReadAllText(Path.Combine(AppContext.BaseDirectory, "Schemas", "sknormalizer-config.json"));

    private static IReadOnlyList<string> EnumNames()
        => JsonDocument.Parse(Definition())
            .RootElement
            .GetProperty("properties")
            .GetProperty("handler")
            .GetProperty("enum")
            .EnumerateArray()
            .Select(e => e.GetString()!)
            .ToList();

    /// <summary>
    /// The handlers THIS BUILD ACTUALLY REGISTERS, read out of the real composition root.
    /// <para>
    /// <b>Not a literal, and that is the whole point.</b> A hand-written list here would only ever
    /// catch drift between the enum and itself — the mistake this test exists to catch is someone
    /// adding an AddSingleton&lt;IProviderHandler, …&gt; to ProcessorHost and forgetting the enum, and a
    /// literal cannot see that happen.
    /// </para>
    /// </summary>
    private static IReadOnlyList<string> Registered()
    {
        using var host = ProcessorHost.Create(
            ["--environment", "Development"],
            Identity,
            cfg => cfg.AddInMemoryCollection(new Dictionary<string, string?>
            {
                ["Service:Name"]            = "processor",
                ["Service:Version"]         = "0.0.0",
                ["ConnectionStrings:Redis"] = "localhost:6379,abortConnect=false",
                ["RabbitMq:Host"]           = "localhost",
                ["RabbitMq:Username"]       = "guest",
                ["RabbitMq:Password"]       = "guest",
            }));

        return host.Services.GetRequiredService<ProviderHandlerRegistry>().Names;
    }

    [Fact]
    public void TheEnumAndTheRegistryAreTheSameSet()
    {
        // THE CHECK THAT CANNOT BE A STARTUP HOOK. ProcessorStartupOrchestrator hands the config
        // definition to ConfigSchemaConformance.Check and never stores it, and ConfigSchemaConformance
        // does not read enum values — so there is no runtime seam without amending
        // BaseProcessor.Core. This test is the whole defence against adding a handler and forgetting
        // the enum, which is the realistic drift.
        Assert.Equal(Registered().Order().ToArray(), EnumNames().Order().ToArray());
    }

    [Fact]
    public void TheSchemaDescribesTheConfigRecord()
    {
        // The same check ProcessorStartupOrchestrator runs at startup, run here so a mismatch fails
        // the build rather than leaving a replica published UNHEALTHY. camelCase is pinned: the
        // binder is case-insensitive but a JSON Schema property name is not, so only one of
        // {"Handler":...} and {"handler":...} would validate.
        var problems = ConfigSchemaConformance.Check(typeof(SKNormalizerConfig), Definition());

        Assert.Empty(problems);
    }

    [Fact]
    public void APayloadNamingAKnownHandlerValidates()
    {
        var ok = ProcessorJsonSchemaValidator.TryValidate(
            Definition(), Encoding.UTF8.GetBytes("""{"handler":"Sample"}"""), out var errors);

        Assert.True(ok, string.Join("; ", errors));
    }

    [Fact]
    public void APayloadNamingAnAbsentHandlerIsRejected()
    {
        // THE PUBLISH-TIME REJECTION, which is the whole point of the enum:
        // PayloadConfigSchemaValidator runs this in BaseApi's OrchestrationService, so an operator
        // naming a handler that does not exist is refused while they are still at the screen.
        var ok = ProcessorJsonSchemaValidator.TryValidate(
            Definition(), Encoding.UTF8.GetBytes("""{"handler":"NotHere"}"""), out _);

        Assert.False(ok);
    }

    [Fact]
    public void APayloadWithNoHandlerIsRejected()
    {
        var ok = ProcessorJsonSchemaValidator.TryValidate(
            Definition(), Encoding.UTF8.GetBytes("{}"), out _);

        Assert.False(ok);
    }

    [Fact]
    public void APascalCasePayloadIsRejected()
    {
        // The drift this pinning exists to catch. ProcessorConfig.SerializerOptions binds
        // case-insensitively, so {"Handler":"Sample"} would reach the record — but a JSON Schema
        // property name is case-sensitive, so it must not validate.
        var ok = ProcessorJsonSchemaValidator.TryValidate(
            Definition(), Encoding.UTF8.GetBytes("""{"Handler":"Sample"}"""), out _);

        Assert.False(ok);
    }

    private static IReadOnlyList<IProviderHandler> Handlers()
    {
        using var host = ProcessorHost.Create(
            ["--environment", "Development"],
            Identity,
            cfg => cfg.AddInMemoryCollection(new Dictionary<string, string?>
            {
                ["Service:Name"]            = "processor",
                ["Service:Version"]         = "0.0.0",
                ["ConnectionStrings:Redis"] = "localhost:6379,abortConnect=false",
                ["RabbitMq:Host"]           = "localhost",
                ["RabbitMq:Username"]       = "guest",
                ["RabbitMq:Password"]       = "guest",
            }));

        return host.Services.GetServices<IProviderHandler>().ToList();
    }

    [Fact]
    public void EveryHandlersRolesMatchTheSchema()
    {
        var root = JsonDocument.Parse(Definition()).RootElement;
        var allowed = root.GetProperty("properties").GetProperty("whitelists")
            .GetProperty("propertyNames").GetProperty("enum")
            .EnumerateArray().Select(e => e.GetString()!).ToHashSet();

        var required = new Dictionary<string, string[]>();
        foreach (var entry in root.GetProperty("allOf").EnumerateArray())
        {
            var name = entry.GetProperty("if").GetProperty("properties").GetProperty("handler")
                .GetProperty("const").GetString()!;
            required[name] = entry.GetProperty("then").GetProperty("properties").GetProperty("whitelists")
                .GetProperty("required").EnumerateArray().Select(e => e.GetString()!).ToArray();
        }

        var handlers = Handlers();
        Assert.NotEmpty(handlers);

        // A branch for a handler that is not registered would require roles nobody reads.
        Assert.All(required.Keys, name => Assert.Contains(name, handlers.Select(h => h.Name)));
        foreach (var h in handlers)
        {
            var expected = required.TryGetValue(h.Name, out var r) ? r : [];
            Assert.Equal(expected.Order().ToArray(), h.Whitelists.Order().ToArray());
            Assert.All(h.Whitelists, role => Assert.Contains(role, allowed));
        }
    }

    private static bool Valid(string json)
        => ProcessorJsonSchemaValidator.TryValidate(Definition(), Encoding.UTF8.GetBytes(json), out _);

    [Fact]
    public void AnAcmePayloadWithBothRolesValidates()
        => Assert.True(Valid("""{"handler":"Acme","whitelists":{"artist":"artists","album":"albums"}}"""));

    [Fact]
    public void AnAcmePayloadWithoutAlbumIsRejected()
        => Assert.False(Valid("""{"handler":"Acme","whitelists":{"artist":"artists"}}"""));

    [Fact]
    public void AnAcmePayloadWithNullWhitelistsIsRejected()
    {
        // Acto's payload skeleton emits "whitelists": null. The top-level anyOf admits null so the
        // record's nullable dictionary conforms; Acme's own branch must not, or Start accepts a step
        // that fails on its first document.
        Assert.False(Valid("""{"handler":"Acme","whitelists":null}"""));
    }

    [Fact]
    public void AMisspelledRoleIsRejected()
        => Assert.False(Valid("""{"handler":"Acme","whitelists":{"artsit":"artists","album":"albums"}}"""));

    [Fact]
    public void ARootWithAColonIsRejected()
        => Assert.False(Valid("""{"handler":"Acme","whitelists":{"artist":"a:b","album":"albums"}}"""));

    [Fact]
    public void ACacheRootPayloadIsRejected()
        => Assert.False(Valid("""{"handler":"Sample","cacheRoot":"artists"}"""));

    [Fact]
    public void ASamplePayloadWithoutWhitelistsValidates()
        => Assert.True(Valid("""{"handler":"Sample"}"""));
}
