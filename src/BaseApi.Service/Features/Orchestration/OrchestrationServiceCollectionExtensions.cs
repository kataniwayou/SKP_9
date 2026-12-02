using BaseApi.Core.Persistence;
using BaseApi.Service.Features.Orchestration.Loading;
using BaseApi.Service.Features.Orchestration.Projection;
using BaseApi.Service.Features.Orchestration.Validation;
using BaseApi.Service.Features.Workflow.Delete;
using Messaging.Transport;
using Microsoft.Extensions.DependencyInjection;
using Microsoft.Extensions.Logging;

namespace BaseApi.Service.Features.Orchestration;

/// <summary>
/// Per-feature registration for the orchestration feature folder, wired by
/// <see cref="BaseApi.Service.Composition.AppFeatures.AddAppFeatures"/> after the entity features.
/// <para>
/// Simpler than the entity feature extensions: no abstract-base service alias is needed, because
/// <see cref="OrchestrationController"/> injects the concrete <see cref="OrchestrationService"/>
/// directly — there is no abstract base for orchestration to inherit from.
/// </para>
/// <para>
/// <b>Registered elsewhere, deliberately not here:</b>
/// <list type="bullet">
///   <item>The entity mappers, discovered by the closed-generic mapper scan.</item>
///   <item>The <see cref="BaseDbContext"/> alias, registered scoped by the persistence wiring.</item>
/// </list>
/// </para>
/// </summary>
internal static class OrchestrationServiceCollectionExtensions
{
    public static IServiceCollection AddOrchestrationFeature(this IServiceCollection services)
    {
        // Scoped, because the loader and the service both depend on the scoped context — a
        // singleton here would be a captive-dependency bug. The snapshot itself is not registered:
        // the loader constructs it directly, and only its logger comes from the container.
        //
        // The service is registered through an explicit factory rather than the typed overload
        // because its constructor is internal: the signature exposes internal seam types, which the
        // compiler forbids on a public constructor, while the class stays public and sealed so the
        // controller can inject the concrete type. A typed registration reflects for a public
        // constructor and would fail at build validation; the factory invokes the internal one
        // directly from inside this assembly.
        services.AddScoped<OrchestrationService>(sp => new OrchestrationService(
            sp.GetRequiredService<BaseDbContext>(),
            sp.GetRequiredService<IWorkflowGraphLoader>(),
            sp.GetRequiredService<CycleDetector>(),
            sp.GetRequiredService<SchemaEdgeValidator>(),
            sp.GetRequiredService<PayloadConfigSchemaValidator>(),
            sp.GetRequiredService<ProcessorLivenessValidator>(),
            sp.GetRequiredService<MissingCacheValidator>(),
            sp.GetRequiredService<StartCacheUploader>(),
            sp.GetRequiredService<IQueueSender>(),
            sp.GetRequiredService<ILogger<OrchestrationService>>(),
            sp.GetRequiredService<IWorkflowRunGuard>()));
        services.AddScoped<IWorkflowGraphLoader, WorkflowGraphLoader>();
        services.AddScoped<CycleDetector>();
        services.AddScoped<SchemaEdgeValidator>();
        services.AddScoped<PayloadConfigSchemaValidator>();
        services.AddScoped<MissingCacheValidator>();
        // The liveness gate's multiplexer and time-provider dependencies are already in the
        // container, registered by the base API wiring.
        services.AddScoped<ProcessorLivenessValidator>();
        // Shared by the liveness endpoint; the gate builds its own from the same two dependencies.
        services.AddScoped<ProcessorLivenessProbe>();

        // The dry run behind POST /workflows/{id}/validate. Scoped, like the context it rolls back.
        services.AddScoped<IGraphDryRun, RelationalGraphDryRun>();
        services.AddScoped<IWorkflowValidator, WorkflowValidator>();

        // The projection read/write pair, used only by the queue handlers. Scoped so a handler
        // resolved per delivery gets its own, matching every other dependency in this folder; both
        // are stateless over an injected multiplexer, so the lifetime costs nothing.
        services.AddScoped<L2LiveSet>();
        // A workflow's deletion and its start never race (2026-10-10): the delete endpoint, the start and the start
        // message's handler share it.
        services.AddScoped<IWorkflowRunGuard, RedisWorkflowRunGuard>();
        // The studio's status read: the same live set, through a public interface the controller can take.
        services.AddScoped<ILiveWorkflowReader>(sp => sp.GetRequiredService<L2LiveSet>());
        services.AddScoped<IStepRowLookup, DbStepRowLookup>();
        services.AddScoped<L2ProjectionWriter>();
        // The start's cache upload and read-back, called by the start request before it sends the
        // start message. Scoped like the context and the item store it reads; its options are fixed.
        services.AddSingleton(StartCacheUploadOptions.Default);
        services.AddScoped<StartCacheUploader>();

        // The instance-index sweep. Singleton rather than scoped, because its only consumer is a
        // hosted service that outlives any request scope; both it and the store are stateless over
        // the multiplexer, which is itself a singleton, so nothing is captured that should not be.
        services.AddSingleton<IL2InstanceIndexStore, RedisL2InstanceIndexStore>();
        services.AddSingleton<L2OrphanSweeper>();
        services.AddHostedService<L2OrphanSweepService>();

        // Registered here so it lands after the core not-found, validation and database handlers
        // and before the split-out catch-all, which the composition root registers last — after
        // this method has run. Reachable, and emits a 422.
        services.AddExceptionHandler<OrchestrationValidationExceptionHandler>();
        return services;
    }
}
