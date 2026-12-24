namespace BaseApi.Service.Features.Step;

/// <summary>
/// Junction entity for the step-to-step self reference: a row means step <c>StepId</c> may flow into
/// step <c>NextStepId</c>. <b>Deliberately not derived from <c>BaseEntity</c></b> — junction rows
/// have no id, no audit fields and no concurrency token, and the model-building loop that adds the
/// token filters on that base type, so junctions are excluded naturally.
/// <para>
/// The composite key and the two self-referencing foreign keys, both restricting deletes, are
/// configured in <c>StepNextStepsConfiguration</c>.
/// </para>
/// </summary>
public sealed class StepNextSteps
{
    public Guid StepId { get; set; }
    public Guid NextStepId { get; set; }

    /// <summary>
    /// How far the wire's middle is pulled from its natural curve on Acto's board, in board units. Null
    /// (both) means the wire is not bent. Layout only: orchestration never reads it.
    /// </summary>
    public double? BendX { get; set; }

    /// <summary>See <see cref="BendX"/>.</summary>
    public double? BendY { get; set; }

    /// <summary>
    /// Which side of the card (0 right, 1 bottom, 2 left, 3 top) the wire leaves step <c>StepId</c> from on
    /// Acto's board. Null means Acto picks the nearest side. Layout only.
    /// </summary>
    public short? FromPoint { get; set; }

    /// <summary>Which side of step <c>NextStepId</c>'s card the wire enters by (0-3); null lets Acto pick. Layout only.</summary>
    public short? ToPoint { get; set; }
}
