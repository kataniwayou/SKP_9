namespace BaseApi.Service.Features.Workflow;

/// <summary>
/// Junction entity naming the steps a workflow starts at. <b>Deliberately not derived from
/// <c>BaseEntity</c></b> — junction rows have no id, no audit fields and no concurrency token, and
/// the model-building loop that adds the token filters on that base type, so junctions are excluded
/// naturally.
/// <para>
/// The composite key, the cascading foreign key to the workflow, and the restricting foreign key to
/// the step are configured in <c>WorkflowEntryStepsConfiguration</c>. The restrict on the step side
/// is load-bearing: it is what stops a step being deleted while a workflow still enters at it.
/// </para>
/// </summary>
public sealed class WorkflowEntrySteps
{
    public Guid WorkflowId { get; set; }
    public Guid StepId { get; set; }

    /// <summary>
    /// This entry step's schedule; null means it is not scheduled. A workflow has no cron of its own: its entry steps carry the whole schedule.
    /// </summary>
    public string? CronExpression { get; set; }

    /// <summary>How far Acto's user pulled the entry arrow's middle (triangle to this step) from its natural curve (board units); null is straight. Layout only.</summary>
    public double? BendX { get; set; }

    /// <summary>See <see cref="BendX"/>.</summary>
    public double? BendY { get; set; }

    /// <summary>Which point of the workflow's circle (0-11) the entry arrow leaves from; null lets Acto pick. Layout only.</summary>
    public short? FromPoint { get; set; }

    /// <summary>Which side of the entry step's card (0 right, 1 bottom, 2 left, 3 top) the arrow enters by; null lets Acto pick. Layout only.</summary>
    public short? ToPoint { get; set; }
}
