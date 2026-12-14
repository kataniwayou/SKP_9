namespace Processor.Napole;

/// <summary>
/// One tick's counts for a section, as Elasticsearch answers them in one row (2026-12-14: counted there, so a busy
/// window has no row limit and Napole holds no per-execution rows). Every execution whose first <c>fromStepId</c>
/// outcome is in the window is <see cref="Selected"/> once, and sorted by <see cref="ReachRules.Classify"/>.
/// </summary>
/// <param name="Selected">executions traced in the window.</param>
/// <param name="ReImported">of them, re-imports (more than one root): in no count.</param>
/// <param name="Reached">of them, executions that reached <c>toStepId</c>.</param>
/// <param name="EndedOnTheWay">of them, executions that failed or were cancelled on the way instead.</param>
/// <param name="AnyReached">executions with any run of <c>toStepId</c>, re-imports included (the step-id typo warning).</param>
/// <param name="Input">the report's input: <see cref="Reached"/> + <see cref="EndedOnTheWay"/>.</param>
/// <param name="Output">Completed outcomes at <c>toStepId</c> of the executions that reached it.</param>
/// <param name="Failed">Failed outcomes: at <c>toStepId</c> when reached, else on the way.</param>
/// <param name="Discarded">Cancelled outcomes, the same way.</param>
public sealed record SectionTally(
    long Selected,
    long ReImported,
    long Reached,
    long EndedOnTheWay,
    long AnyReached,
    long Input,
    long Output,
    long Failed,
    long Discarded)
{
    /// <summary>Executions still on their way, or gone by another route without failing: not in this tick's report.</summary>
    public long NoProvenEnd => Selected - ReImported - Reached - EndedOnTheWay;

    /// <summary>
    /// The same tally counted in C# by <see cref="ReachRules"/>: the reference the statement was checked against on the
    /// dev cluster, and what the tests' sources answer.
    /// </summary>
    public static SectionTally Of(IEnumerable<ExecutionTrail> trails)
    {
        ArgumentNullException.ThrowIfNull(trails);
        long selected = 0, reImported = 0, reached = 0, onWay = 0, anyReached = 0, input = 0, output = 0, failed = 0, discarded = 0;
        foreach (var t in trails)
        {
            selected++;
            if (t.Reached > 0)
            {
                anyReached++;
            }

            switch (ReachRules.Classify(t))
            {
                case Reach.ReImported: reImported++; break;
                case Reach.Reached: reached++; break;
                case Reach.EndedOnTheWay: onWay++; break;
            }

            var c = ReachRules.Count(t);
            input += c.Input;
            output += c.Output;
            failed += c.Failed;
            discarded += c.Discarded;
        }

        return new(selected, reImported, reached, onWay, anyReached, input, output, failed, discarded);
    }
}
