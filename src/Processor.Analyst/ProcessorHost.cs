using BaseConsole.Core.DependencyInjection;
using BaseProcessor.Core.Boot;
using BaseProcessor.Core.DependencyInjection;
using BaseProcessor.Core.Observability;
using Messaging.Contracts;
using Microsoft.Extensions.Configuration;
using Microsoft.Extensions.DependencyInjection;
using Microsoft.Extensions.Hosting;
using Microsoft.Extensions.Logging;
using Microsoft.Extensions.Options;
using OpenTelemetry.Metrics;

namespace Processor.Analyst;

/// <summary>
/// The composition root, as methods rather than inline in <c>Program</c> so that the one thing worth
/// asserting about a shell — that its service graph actually resolves — can be asserted without
/// starting a process.
/// </summary>
public static class ProcessorHost
{
    /// <summary>
    /// The production entry point: probes, then identity, then a host built around the answer.
    /// </summary>
    /// <param name="args">
    /// The process arguments, forwarded to the host builder so the standard configuration providers
    /// that read them keep working.
    /// </param>
    /// <param name="ct">
    /// Cancels the identity wait. Stage 1 retries forever by design -- an unregistered processor is
    /// waiting correctly, not failing -- so this is the only thing that ends it early.
    /// </param>
    /// <param name="configure">
    /// Extra configuration applied before the host is built. Null in production; a test uses it to
    /// point the shell at its own broker and Redis.
    /// </param>
    /// <param name="bootstrap">
    /// Stage 1. Null uses the real broker; a test passes its own so the sequence can be exercised
    /// without one.
    /// </param>
    public static async Task<IHost> StartAsync(
        string[] args,
        CancellationToken ct,
        Action<IConfigurationBuilder>? configure = null,
        IIdentityBootstrap? bootstrap = null)
    {
        // Configuration is read twice — once for the boot, once by the host builder — because the boot
        // has to know where the broker is before a host exists to tell it.
        var bootConfig = new ConfigurationBuilder()
            .AddJsonFile("appsettings.json", optional: true)
            .AddEnvironmentVariables()
            .Build();

        // Console only. This is the whole logging surface for the identity window, which is exactly
        // where an operator is already looking: kubectl logs on a pod that is not ready yet.
        using var bootLogs = LoggerFactory.Create(b => b.AddConsole());

        var owned = bootstrap is null;
        var resolver = bootstrap ?? new BrokerIdentityBootstrap(
            bootConfig, bootLogs, TimeProvider.System);

        try
        {
            return await ProcessorBoot.StartAsync(
                bootConfig.GetValue<int?>("ConsoleHealth:Port") ?? 8081,
                resolver,
                identity => Create(args, identity, configure),
                bootLogs,
                ct).ConfigureAwait(false);
        }
        finally
        {
            if (owned && resolver is IAsyncDisposable disposable)
            {
                await disposable.DisposeAsync().ConfigureAwait(false);
            }
        }
    }

    /// <summary>
    /// Builds the host around an identity that is already known. Separate from
    /// <see cref="StartAsync"/> so a test can assert the graph resolves without a broker.
    /// </summary>
    /// <param name="configureServices">
    /// Extra service registrations applied after this shell's own, before the host is built. Null in
    /// production. Both <c>IAnalystModel</c> and <c>IPanelReader</c> now have real registrations
    /// below, so a test only needs this to substitute a fake in their place — e.g. a scripted model
    /// or a <c>FixturePanelReader</c> — not to complete an otherwise-unsatisfiable graph.
    /// </param>
    public static IHost Create(
        string[] args,
        ProcessorIdentityFound identity,
        Action<IConfigurationBuilder>? configure = null,
        Action<IServiceCollection>? configureServices = null)
    {
        ArgumentNullException.ThrowIfNull(identity);

        var builder = Host.CreateApplicationBuilder(args);
        configure?.Invoke(builder.Configuration);

        // The identity from the database row, not from configuration. It reaches the OTel resource
        // only because it was resolved before this line ran: a resource is materialised when its
        // provider is built and is immutable afterwards, so there is no later opportunity.
        //
        // ProcessorId rides alongside because it is the only exact identifier — name and version are
        // unconstrained columns, and two different builds can carry the same pair.
        builder.AddBaseConsoleObservability(
            builder.Configuration,
            source: "worker",
            // Declared for symmetry with the other two services, and unreachable in practice: the
            // identity below is a resolved database row and is never blank, so it wins every time.
            // Stating it anyway keeps all three call sites answering the same question the same way.
            defaultServiceName: "processor",
            defaultServiceVersion: "1.0.0",
            serviceName: identity.Name,
            serviceVersion: identity.Version,
            resourceAttributes: [new ResourceAttribute("ProcessorId", "processorId", identity.Id.ToString())]);

        // A second WithMetrics on the same OpenTelemetryBuilder adds to the provider the shared
        // call configured rather than replacing it.
        builder.Services.AddOpenTelemetry()
            .WithMetrics(m => m
                .AddMeter(ProcessorPipelineMeter.Name));

        // Everything else: broker, Redis, health probes, the schema loop and the liveness loop.
        builder.Services.AddBaseProcessor(builder.Configuration, identity);

        // The Analyst's own graph. Every source below has its real, live implementation, so the
        // whole-graph ValidateOnBuild form resolves on its own; configureServices exists for a test to
        // substitute fakes. The agent loop and the reading ledger are per run, built inside the
        // processor, not registered here.
        //
        // The target's running graph, from the projection its last start wrote to L2, and each of
        // its processors' replica liveness (both Redis).
        builder.Services.AddSingleton<Graph.IWorkflowGraphSource, Graph.L2WorkflowGraphSource>();
        builder.Services.AddSingleton<Health.IHealthSource>(sp => new Health.RedisHealthSource(
            sp.GetRequiredService<StackExchange.Redis.IConnectionMultiplexer>(),
            sp.GetRequiredService<TimeProvider>()));

        // Lineage reads the same Elasticsearch as the panels. Memory defaults to it too:
        // Analyst:Memory:ElasticBaseUrl, when blank, falls back to Analyst:Panels:ElasticBaseUrl. Both
        // take a bare HttpClient, so the address is set here; a blank or malformed value leaves it
        // unset and every call reports Elasticsearch unavailable (memory: the run starts fresh).
        // Captured by the singleton processor for the process lifetime, hence PooledConnectionLifetime,
        // as for the panel sources below.
        builder.Services.AddHttpClient<Lineage.ElasticLineageSource>((sp, client) =>
            {
                client.Timeout = TimeSpan.FromSeconds(20);
                SetBaseAddress(client, sp.GetRequiredService<IOptions<Panels.PanelSourceOptions>>().Value.ElasticBaseUrl);
            })
            .ConfigurePrimaryHttpMessageHandler(() => new SocketsHttpHandler
            {
                PooledConnectionLifetime = TimeSpan.FromMinutes(5),
            });
        builder.Services.AddSingleton<Lineage.ILineageSource>(sp => sp.GetRequiredService<Lineage.ElasticLineageSource>());

        var memoryUrl = builder.Configuration["Analyst:Memory:ElasticBaseUrl"];
        builder.Services.AddHttpClient<Memory.ElasticMemoryStore>((sp, client) =>
            {
                client.Timeout = TimeSpan.FromSeconds(20);
                SetBaseAddress(client, string.IsNullOrWhiteSpace(memoryUrl)
                    ? sp.GetRequiredService<IOptions<Panels.PanelSourceOptions>>().Value.ElasticBaseUrl
                    : memoryUrl);
            })
            .ConfigurePrimaryHttpMessageHandler(() => new SocketsHttpHandler
            {
                PooledConnectionLifetime = TimeSpan.FromMinutes(5),
            });
        builder.Services.AddSingleton<Memory.IMemoryStore>(sp => sp.GetRequiredService<Memory.ElasticMemoryStore>());

        builder.Services.Configure<Model.AnalystModelOptions>(builder.Configuration.GetSection("Analyst:Model"));
        // Timeout.InfiniteTimeSpan is deliberate, not an oversight. Thinking is always on for this
        // model and cannot be disabled, so a single call at `high` effort can legitimately run for
        // minutes -- far past HttpClient's 100s default, which would abort healthy investigations. The
        // real bound is the wall-clock token AgentLoop links into every model call (240 s); that
        // is the only thing that should end a call early, and it reports as a cancellation rather than
        // a backend fault. PooledConnectionLifetime matches the panel sources: this typed client is
        // captured for the process lifetime by a singleton, which defeats IHttpClientFactory's own
        // handler rotation, and recycling sockets periodically is the documented fix.
        builder.Services.AddHttpClient<Model.KimiAnalystModel>((serviceProvider, client) =>
            {
                var options = serviceProvider
                    .GetRequiredService<IOptions<Model.AnalystModelOptions>>().Value;

                client.BaseAddress = Model.KimiAnalystModel.NormaliseBaseAddress(options.BaseUrl);
                Model.KimiAnalystModel.ValidateReasoningEffort(options.ReasoningEffort);
                client.Timeout = Timeout.InfiniteTimeSpan;
                client.DefaultRequestHeaders.Authorization =
                    new System.Net.Http.Headers.AuthenticationHeaderValue("Bearer", options.ApiKey);
            })
            .ConfigurePrimaryHttpMessageHandler(() => new SocketsHttpHandler
            {
                PooledConnectionLifetime = TimeSpan.FromMinutes(5),
            });

        // Every model call goes through this decorator, so what a dispatch spent is counted without the
        // loop knowing.
        builder.Services.AddSingleton<Model.TokenMeter>();
        builder.Services.AddSingleton<Model.IAnalystModel>(serviceProvider =>
            new Model.MeteredAnalystModel(
                serviceProvider.GetRequiredService<Model.KimiAnalystModel>(),
                serviceProvider.GetRequiredService<Model.TokenMeter>()));

        builder.Services.Configure<Panels.PanelSourceOptions>(builder.Configuration.GetSection("Analyst:Panels"));

        // LivePanelReader below is a singleton, and it captures ElasticPanelSource/PrometheusPanelSource
        // for the process lifetime through constructor injection -- a captive dependency that defeats
        // IHttpClientFactory's own handler rotation (the transient typed client is only ever resolved
        // once, at LivePanelReader's own construction). PooledConnectionLifetime is the documented fix
        // for exactly this shape: it recycles the underlying sockets periodically regardless of how
        // long the HttpClient wrapper itself lives, so a Service IP change (e.g. Elasticsearch's pod
        // moving behind the same cluster DNS name) is still picked up without needing a new handler.
        // Timeout is set explicitly because the .NET default (100s) would otherwise let a hung source
        // block a panel read for far longer than the agent's 240 s wall clock allows.
        builder.Services.AddHttpClient<Panels.ElasticPanelSource>(client => client.Timeout = TimeSpan.FromSeconds(20))
            .ConfigurePrimaryHttpMessageHandler(() => new SocketsHttpHandler
            {
                PooledConnectionLifetime = TimeSpan.FromMinutes(5),
            });
        builder.Services.AddHttpClient<Panels.PrometheusPanelSource>(client => client.Timeout = TimeSpan.FromSeconds(20))
            .ConfigurePrimaryHttpMessageHandler(() => new SocketsHttpHandler
            {
                PooledConnectionLifetime = TimeSpan.FromMinutes(5),
            });
        builder.Services.AddSingleton<Panels.IPanelReader, Panels.LivePanelReader>();

        // The concrete processor the pre/post handlers resolve as BaseProcessor. AddBaseProcessor
        // deliberately does not register an author's implementation, so this exact form -- against
        // the base type, not AddSingleton<AnalystProcessor>() alone -- is what makes the framework
        // see it. Matches Processor.SKNormalizer/ProcessorHost.cs.
        builder.Services.AddSingleton<BaseProcessor.Core.Processing.BaseProcessor, AnalystProcessor>();

        configureServices?.Invoke(builder.Services);

        return builder.Build();
    }

    private static void SetBaseAddress(HttpClient client, string? baseUrl)
    {
        if (Uri.TryCreate(baseUrl, UriKind.Absolute, out var uri))
        {
            client.BaseAddress = uri;
        }
    }
}
