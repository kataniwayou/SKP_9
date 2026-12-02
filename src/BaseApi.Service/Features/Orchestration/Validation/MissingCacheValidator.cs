namespace BaseApi.Service.Features.Orchestration.Validation;

/// <summary>
/// Missing-cache gate (2026-12-02): a workflow bound to a cache that no longer exists cannot upload it at start.
/// One exception lists every missing id; none when all bound caches are in the snapshot.
/// </summary>
internal sealed class MissingCacheValidator
{
    public void Validate(WorkflowGraphSnapshot snapshot, Guid workflowId)
    {
        foreach (var problem in Collect(snapshot, workflowId))
        {
            throw problem;
        }
    }

    public IEnumerable<OrchestrationValidationException> Collect(WorkflowGraphSnapshot snapshot, Guid workflowId)
    {
        if (!snapshot.Workflows.TryGetValue(workflowId, out var workflow)) yield break;

        var missing = (workflow.CacheIds ?? []).Where(id => !snapshot.Caches.ContainsKey(id)).ToList();
        if (missing.Count > 0)
        {
            yield return OrchestrationValidationException.MissingCache(workflowId, missing);
        }
    }
}
