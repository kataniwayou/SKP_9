namespace Processor.Napole;

public interface IExecutionTrailSource
{
    /// <summary>
    /// The tally of every execution of <paramref name="section"/>'s workflow whose first outcome at its
    /// <c>FromStepId</c> falls inside <paramref name="window"/>, looked for across
    /// <see cref="ReportWindow.TrailSpan"/>. Any answer that could be short -- unreachable, partial,
    /// non-2xx, not exactly one row -- is a <c>FailedException</c>, never a smaller count.
    /// </summary>
    Task<SectionTally> ReadAsync(
        WatchedSection section, ReportWindow window, TimeSpan trail, CancellationToken ct);
}
