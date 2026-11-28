namespace Processor.Analyst.Panels;

/// <summary>
/// The evidence surface. The agent sees exactly what the operator sees — no raw query access — so the
/// tool list is the panel list, inspectable, and widened by registering panels rather than by
/// loosening a permission.
/// <para>
/// <b>The consequence worth stating: the agent inherits every blind spot of the boards.</b> It cannot
/// see what the panels cannot show, and it will report a confident quiet result over exactly those
/// gaps — in prose, which reads more authoritative than an empty chart does. The panel set is a
/// correctness dependency of this processor, not a convenience.
/// </para>
/// </summary>
internal interface IPanelReader
{
    /// <summary>What this panel is, for the system prompt.</summary>
    PanelDescriptor Describe(string panelId);

    /// <summary>Every panel this reader can serve, for the tool description.</summary>
    IReadOnlyList<PanelDescriptor> All { get; }

    /// <summary>
    /// Reads one panel over the range the caller chose, scoped to the workflow under investigation and
    /// the processors its graph uses. Throws <see cref="PanelUnavailableException"/> if the source
    /// cannot be reached.
    /// <para>
    /// <b>The workflow id only narrows a business-layer (Elasticsearch) panel; the processor ids only
    /// narrow an ops-layer (Prometheus) panel.</b> <c>pipeline_*</c> series are labelled by queue,
    /// destination, replica and processor, never by workflow, and a single processor replica
    /// ordinarily serves several workflows -- so an ops panel reads the telemetry of the workflow's
    /// processors, whatever else those processors serve. The step (Prometheus) or bucket
    /// (Elasticsearch) always fits the range within 48 points.
    /// </para>
    /// </summary>
    Task<PanelReading> ReadAsync(string panelId, PanelScope scope, TimeRange range, CancellationToken ct);
}
