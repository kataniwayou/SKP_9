using BaseProcessor.Core.Configuration;
using BaseProcessor.Core.Identity;
using Messaging.Contracts;
using Microsoft.Extensions.Configuration;
using Microsoft.Extensions.DependencyInjection;
using Microsoft.Extensions.Options;
using Microsoft.Extensions.Hosting;
using Processor.Analyst;
using Processor.Analyst.Graph;
using Processor.Analyst.Health;
using Processor.Analyst.Lineage;
using Processor.Analyst.Memory;
using Xunit;

namespace BaseApi.Tests.Analyst;

public sealed class AnalystHostTests
{
    private static readonly ProcessorIdentityFound Identity = new(
        Guid.Parse("88888888-8888-8888-8888-888888888888"),
        InputSchemaId: null, OutputSchemaId: null, ConfigSchemaId: null,
        Name: "analyst", Version: "1.0.0");

    private static readonly Dictionary<string, string?> Configuration = new()
    {
        ["Service:Name"]            = "processor",
        ["Service:Version"]         = "0.0.0",
        ["ConnectionStrings:Redis"] = "localhost:6379,abortConnect=false",
        ["RabbitMq:Host"]           = "localhost",
        ["RabbitMq:Username"]       = "guest",
        ["RabbitMq:Password"]       = "guest",
        ["Analyst:Model:BaseUrl"]   = "https://example.invalid/v1",
        // ReasoningEffort is validated at DI resolution (KimiAnalystModel.ValidateReasoningEffort,
        // called from the AddHttpClient configure callback), and appsettings.json is not loaded by
        // this in-memory host, so a value must be supplied here or the whole-graph resolution below
        // throws for a reason that has nothing to do with what this test proves.
        ["Analyst:Model:ReasoningEffort"] = "high",
    };

    // No "--environment", "Development" here: that turns on ServiceProviderOptions.ValidateOnBuild,
    // which validates the WHOLE graph, including AddProcessorExecution's ProcessDispatchHandler.
    // TheServiceGraphResolves, below, is the whole-graph form; this one exercises the narrower,
    // partial-resolution path on purpose so both shapes stay covered.
    internal static Microsoft.Extensions.Hosting.IHost Host()
        => ProcessorHost.Create([], Identity, cfg => cfg.AddInMemoryCollection(Configuration));

    [Fact]
    public void TheHostBuildsAndItsRegisteredServicesResolve()
    {
        // The host builds, and the services this shell registers -- via AddBaseConsoleObservability
        // and AddBaseProcessor(cfg, identity) -- resolve without throwing. That catches a throwing
        // constructor, a bad options binding or a missing configuration key, but (with ValidateOnBuild
        // off) not a missing registration elsewhere in the container.
        //
        // The whole-graph form -- ["--environment", "Development"], which turns on ValidateOnBuild and
        // proves every registration in the container resolves, not just the ones asserted below -- is
        // the same shape src/tests/BaseApi.Tests/PathImporter's host-wiring fact takes (see commit
        // 58959c2, "the host wiring fact validates the whole graph, not two registrations").
        // TheServiceGraphResolves, below, is that form.
        using var host = Host();

        // IProcessorContext is seeded with the identity Create() was handed -- proves the identity
        // this shell was given is the identity the container actually publishes, not silently dropped.
        var context = host.Services.GetRequiredService<IProcessorContext>();
        Assert.Equal(Identity.Id, context.Identity?.Id);
        Assert.Equal(Identity.Name, context.Identity?.Name);

        // Resolved, not invoked: .Get() reads Assembly.GetEntryAssembly(), which inside this test
        // process is BaseApi.Tests.dll -- deliberately not SourceHash-stamped (BaseApi.Tests.csproj
        // sets EmitProcessorSourceHash=false) -- not Processor.Analyst.dll, so calling it here would
        // fail for a reason that has nothing to do with this shell. Resolving it still proves
        // AddBaseProcessor's registration constructs cleanly, matching
        // ProcessorHostWiringTests.TheSourceHashProviderIsHereBecauseSomethingNowReadsIt.
        Assert.NotNull(host.Services.GetRequiredService<ISourceHashProvider>());

        // Configure<ProcessorLivenessOptions> binds without throwing.
        Assert.NotNull(host.Services.GetRequiredService<IOptions<ProcessorLivenessOptions>>().Value);
    }

    [Fact]
    public void TheServiceGraphResolves()
    {
        // The whole-graph form. "--environment", "Development" turns on
        // ServiceProviderOptions.ValidateOnBuild/ValidateScopes, matching ProcessorSampleTests.Build()
        // and the PathImporter host-wiring fact (commit 58959c2) -- it proves every registration in
        // the container resolves, not just the ones a caller happens to ask for. That includes
        // AddProcessorExecution's ProcessDispatchHandler, which needs
        // BaseProcessor.Core.Processing.BaseProcessor -- satisfied now that ProcessorHost.Create
        // registers AddSingleton<BaseProcessor.Core.Processing.BaseProcessor, AnalystProcessor>().
        //
        // IAnalystModel resolves to the real KimiAnalystModel and IPanelReader resolves to the
        // real LivePanelReader, both registered by ProcessorHost.Create -- no configureServices
        // override is needed for either.
        using var host = ProcessorHost.Create(
            ["--environment", "Development"],
            Identity,
            cfg => cfg.AddInMemoryCollection(Configuration));

        // IsType, not NotNull: the registration this test exists to prove is that the base type
        // resolves to THIS AUTHOR'S implementation specifically -- AddSingleton<AnalystProcessor>()
        // alone would leave BaseProcessor unsatisfied and every other registration here could still
        // pass with a stub. This is the single fact standing between a healthy-looking pod and one
        // that processes nothing.
        Assert.IsType<AnalystProcessor>(host.Services.GetRequiredService<BaseProcessor.Core.Processing.BaseProcessor>());
    }

    private static IHost HostWith(params (string Key, string? Value)[] extra)
    {
        var config = new Dictionary<string, string?>(Configuration);
        foreach (var (k, v) in extra)
        {
            config[k] = v;
        }

        return ProcessorHost.Create(["--environment", "Development"], Identity, cfg => cfg.AddInMemoryCollection(config));
    }

    [Fact]
    public void TheAgentsSourcesResolve()
    {
        using var host = HostWith(("Analyst:Panels:ElasticBaseUrl", "http://es.example:9200"));

        Assert.IsType<ElasticMemoryStore>(host.Services.GetRequiredService<IMemoryStore>());
        Assert.IsType<ElasticLineageSource>(host.Services.GetRequiredService<ILineageSource>());
        Assert.IsType<RedisHealthSource>(host.Services.GetRequiredService<IHealthSource>());
        Assert.IsType<L2WorkflowGraphSource>(host.Services.GetRequiredService<IWorkflowGraphSource>());
    }

    [Fact]
    public void MemoryFallsBackToThePanelsElasticsearchWhenItsOwnUrlIsBlank()
    {
        using var host = HostWith(("Analyst:Panels:ElasticBaseUrl", "http://es.example:9200"), ("Analyst:Memory:ElasticBaseUrl", ""));
        var factory = host.Services.GetRequiredService<IHttpClientFactory>();

        Assert.Equal(new Uri("http://es.example:9200"), factory.CreateClient(nameof(ElasticMemoryStore)).BaseAddress);
        Assert.Equal(new Uri("http://es.example:9200"), factory.CreateClient(nameof(ElasticLineageSource)).BaseAddress);
    }

    [Fact]
    public void MemoryUsesItsOwnElasticsearchWhenSet()
    {
        using var host = HostWith(("Analyst:Panels:ElasticBaseUrl", "http://es.example:9200"), ("Analyst:Memory:ElasticBaseUrl", "http://memory.example:9200"));
        var client = host.Services.GetRequiredService<IHttpClientFactory>().CreateClient(nameof(ElasticMemoryStore));

        Assert.Equal(new Uri("http://memory.example:9200"), client.BaseAddress);
        Assert.Equal(TimeSpan.FromSeconds(20), client.Timeout);
    }
}
