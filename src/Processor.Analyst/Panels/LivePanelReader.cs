namespace Processor.Analyst.Panels;

/// <summary>
/// The real <see cref="IPanelReader"/>: dispatches each panel to Elasticsearch or Prometheus by its
/// registered <see cref="PanelKind"/> and translates any transport failure into
/// <see cref="PanelUnavailableException"/>. A source that cannot be reached means the analysis could
/// not run -- both <see cref="ElasticPanelSource"/> and <see cref="PrometheusPanelSource"/> already
/// throw that exception for their own transport failures, so this class adds nothing beyond routing
/// and the case a caller asks for a panel id the registry does not have.
/// </summary>
internal sealed class LivePanelReader(ElasticPanelSource elastic, PrometheusPanelSource prometheus) : IPanelReader
{
    public PanelDescriptor Describe(string panelId)
    {
        var definition = Find(panelId);
        return new PanelDescriptor(definition.PanelId, definition.Layer, definition.Description);
    }

    public IReadOnlyList<PanelDescriptor> All { get; } =
        PanelRegistry.All.Select(p => new PanelDescriptor(p.PanelId, p.Layer, p.Description)).ToArray();

    /// <summary>
    /// Any failure but cancellation and out-of-memory comes out as <see cref="PanelUnavailableException"/>:
    /// a parser meeting an answer of an unexpected shape (a <c>GetProperty</c> on a missing key) is the
    /// panel not read, never a failed run.
    /// </summary>
    public async Task<PanelReading> ReadAsync(string panelId, PanelScope scope, TimeRange range, CancellationToken ct)
    {
        var definition = Find(panelId);

        try
        {
            return await (definition.Kind switch
            {
                PanelKind.Elastic => elastic.ReadAsync(definition, scope, range, ct),
                PanelKind.Prometheus => prometheus.ReadAsync(definition, scope, range, ct),
                PanelKind.Esql => elastic.ReadEsqlAsync(definition, scope, range, ct),
                _ => throw new PanelUnavailableException(panelId, $"panel kind {definition.Kind} has no source"),
            }).ConfigureAwait(false);
        }
        catch (Exception ex) when (ex is not (PanelUnavailableException or OperationCanceledException or OutOfMemoryException))
        {
            throw new PanelUnavailableException(panelId, $"unexpected answer: {ex.GetType().Name}: {ex.Message}");
        }
    }

    /// <summary>
    /// F3: an unknown panel id is the same class of problem as an unreachable source -- the
    /// investigation cannot proceed on it -- so it throws the same domain exception as everything
    /// else in this file, not a raw <see cref="ArgumentException"/>, which would land in the
    /// framework's generic fault branch. <c>AgentLoop</c> refuses an unknown panel id before it gets
    /// here, so this is defence in depth.
    /// </summary>
    private static PanelDefinition Find(string panelId)
        => PanelRegistry.All.FirstOrDefault(p => p.PanelId == panelId)
           ?? throw new PanelUnavailableException(panelId, "panel is not in the panel registry");
}
