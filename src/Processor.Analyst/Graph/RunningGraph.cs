using Messaging.Contracts;

namespace Processor.Analyst.Graph;

/// <summary>
/// The target workflow as it is actually running: the projection its last start wrote to L2, plus the
/// display names of its steps and processors.
/// <para>
/// <b>The running graph, not the configured one.</b> A started workflow executes the projection taken
/// at its start; an edit to the rows since then is not in effect until the next start. A graph read
/// from the database would describe a workflow that is not the one producing the evidence.
/// </para>
/// </summary>
/// <param name="Live">Whether the workflow is in the live set, i.e. started and not stopped.</param>
/// <param name="Names">Display names by id, for the workflow, its steps and its processors. A missing
/// name is not an error: the id stands in for it.</param>
/// <param name="Cron">A workflow has no cron of its own: the L2 source always passes null. In-memory graphs
/// (rehearsals, replay fixtures) set it instead of <paramref name="EntryCrons"/>, and the renderer then
/// shows it on every entry step; it is ignored whenever <paramref name="EntryCrons"/> is non-null.</param>
/// <param name="EntryCrons">The cron of each scheduled entry step, by step id; an entry step not listed is
/// unscheduled. Null or empty when no entry step is scheduled.</param>
internal sealed record RunningGraph(
    Guid WorkflowId,
    bool Live,
    string? Cron,
    IReadOnlyList<Guid> EntryStepIds,
    IReadOnlyList<StepL1> Steps,
    IReadOnlyDictionary<Guid, string> Names,
    IReadOnlyDictionary<Guid, string>? EntryCrons = null);

/// <summary>
/// What a dispatch knows about the target's graph: the graph itself, or why it could not be read.
/// <paramref name="Faulted"/> tells "Redis could not be read" (the store is down: the workflow's state
/// is unknown) from "there is no projection" (the store answered: the workflow is not running).
/// <paramref name="Live"/> is the workflow's membership of the live set as read alongside the
/// projection; with a graph, <see cref="RunningGraph.Live"/> says the same.
/// </summary>
internal sealed record GraphBriefing(RunningGraph? Graph, string? Unavailable, bool Faulted = false, bool Live = false)
{
    internal static GraphBriefing Of(RunningGraph graph) => new(graph, null, Live: graph.Live);

    internal static GraphBriefing Missing(string why, bool live = false) => new(null, why, Live: live);

    internal static GraphBriefing Fault(string why) => new(null, why, Faulted: true);
}

/// <summary>Where a dispatch gets the target's running graph. Read by the processor, never by the model.</summary>
internal interface IWorkflowGraphSource
{
    Task<GraphBriefing> ReadAsync(Guid workflowId, CancellationToken ct);
}
