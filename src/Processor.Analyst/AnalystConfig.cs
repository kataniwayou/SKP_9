using BaseProcessor.Core.Configuration;

namespace Processor.Analyst;

/// <summary>
/// The step payload this processor binds (config schema v3, spec §9): the workflow to watch, nothing
/// else. How often the agent runs is the entry step's cron; the turn, token and wall-clock limits are
/// compiled (<see cref="AgentLimits"/>); the time spans it reads are the model's choice.
/// <para>
/// <b>Frozen on the first POST.</b> This record's shape is compared against the config schema row by
/// <c>ConfigSchemaConformance.Check</c>, in <c>AnalystConfigSchemaTests</c> and again in
/// <c>ProcessorStartupOrchestrator</c> against the live row. A referenced schema definition cannot be
/// edited, so adding a property later needs a new schema row, the processor's <c>configSchemaId</c>
/// re-pointed at it, and a restart.
/// </para>
/// </summary>
/// <param name="TargetWorkflowId">
/// The workflow to investigate. It scopes every business-layer (Elasticsearch) query and the memory.
/// The Analyst's own records carry the MONITOR workflow's id, not this one, so a query scoped to this
/// id cannot see them. Ops-layer (Prometheus) panels are narrowed to the processors of this
/// workflow's graph, which other workflows may share.
/// </param>
public sealed record AnalystConfig(Guid TargetWorkflowId) : ProcessorConfig;
