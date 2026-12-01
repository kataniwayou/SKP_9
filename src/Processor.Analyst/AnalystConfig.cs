using BaseProcessor.Core.Configuration;

namespace Processor.Analyst;

/// <summary>
/// The Analyst takes no step payload (user ruling 2026-12-01): it watches the workflow it is dispatched
/// in, read from the dispatched message (<c>WorkflowId</c>), so an Analyst step is placed inside the
/// workflow it should watch. The processor row carries no config schema; any payload a step still has
/// is ignored. How often it runs is the entry step's cron; the turn, token and wall-clock limits are
/// compiled (<see cref="AgentLimits"/>); the time spans it reads are the model's choice.
/// </summary>
public sealed record AnalystConfig : ProcessorConfig;
