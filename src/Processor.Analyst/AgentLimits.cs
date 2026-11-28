namespace Processor.Analyst;

/// <summary>
/// The agent loop's compiled ceilings (spec §6, §9: constants rather than payload, so the payload stays
/// one field). Reaching one closes the run normally with every unresolved suspicion reported as open;
/// it is never a failed step. <see cref="WallClock"/> stays below the monitor's cron interval (300 s)
/// so two runs for one target overlap only as the exception.
/// </summary>
internal static class AgentLimits
{
    /// <summary>Model calls per run, a reply without a tool call included.</summary>
    internal const int MaxTurns = 30;

    /// <summary>Input plus output tokens per run, as the backend reports them.</summary>
    internal const int MaxTokens = 300_000;

    internal static readonly TimeSpan WallClock = TimeSpan.FromSeconds(240);

    /// <summary>Accepted conclusions per run; past it a conclude is a tool error.</summary>
    internal const int MaxConclusionsPerRun = 20;

    /// <summary>Accepted remember calls (behaviours and trends) per run; past it a remember is a tool error.</summary>
    internal const int MaxRemembersPerRun = 10;
}
