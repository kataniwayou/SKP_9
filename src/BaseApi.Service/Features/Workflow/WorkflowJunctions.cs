using BaseApi.Core.Persistence;
using Microsoft.EntityFrameworkCore;

namespace BaseApi.Service.Features.Workflow;

/// <summary>
/// The sync of a workflow's three junctions (entry steps, assignments, caches), shared by
/// <see cref="WorkflowService"/> and the graph saver. Stages changes only; the caller saves.
/// </summary>
internal static class WorkflowJunctions
{
    /// <summary>
    /// Stages the workflow's junction rows. With <paramref name="replaceExisting"/> every stored row
    /// on all three junctions is removed first, so the arguments are the complete final state.
    /// <para>
    /// <paramref name="entryCrons"/> sets each entry row's own cron: a map is written exactly (a step not in it
    /// gets none), and null keeps the cron of the removed row with the same step id, if any.
    /// </para>
    /// <para>
    /// <paramref name="entryPoints"/> and <paramref name="cachePoints"/> hold each line's connection points (layout only,
    /// optional and last): a list is the whole set (a line not in it has none, a point on a line not in the final set is
    /// dropped), and null keeps the points of the removed row with the same id.
    /// </para>
    /// </summary>
    internal static async Task SyncAsync(
        BaseDbContext db,
        Guid workflowId,
        IReadOnlyCollection<Guid> entryStepIds,
        IReadOnlyDictionary<Guid, string>? entryCrons,
        IReadOnlyCollection<Guid>? assignmentIds,
        IReadOnlyCollection<Guid>? cacheIds,
        bool replaceExisting,
        CancellationToken ct,
        IReadOnlyCollection<EntryPointDto>? entryPoints = null,
        IReadOnlyCollection<CachePointDto>? cachePoints = null)
    {
        var entryStepsSet = db.Set<WorkflowEntrySteps>();
        var assignmentsSet = db.Set<WorkflowAssignments>();
        var cachesSet = db.Set<WorkflowCaches>();

        Dictionary<Guid, string?> keptCrons = [];
        Dictionary<Guid, (short? From, short? To)> keptEntryPoints = [];
        Dictionary<Guid, (short? From, short? To)> keptCachePoints = [];

        if (replaceExisting)
        {
            var existingEntrySteps = await entryStepsSet.Where(j => j.WorkflowId == workflowId).ToListAsync(ct);
            if (entryCrons is null)
            {
                foreach (var row in existingEntrySteps)
                {
                    keptCrons[row.StepId] = row.CronExpression;
                }
            }

            if (entryPoints is null)
            {
                foreach (var row in existingEntrySteps)
                {
                    keptEntryPoints[row.StepId] = (row.FromPoint, row.ToPoint);
                }
            }

            if (existingEntrySteps.Count > 0)
            {
                entryStepsSet.RemoveRange(existingEntrySteps);
            }

            var existingAssignments = await assignmentsSet.Where(j => j.WorkflowId == workflowId).ToListAsync(ct);
            if (existingAssignments.Count > 0)
            {
                assignmentsSet.RemoveRange(existingAssignments);
            }

            var existingCaches = await cachesSet.Where(j => j.WorkflowId == workflowId).ToListAsync(ct);
            if (existingCaches.Count > 0)
            {
                foreach (var row in existingCaches)
                {
                    keptCachePoints[row.CacheId] = (row.FromPoint, row.ToPoint);
                }

                cachesSet.RemoveRange(existingCaches);
            }
        }

        if (entryStepIds.Count > 0)
        {
            var givenEntryPoints = entryPoints?.ToDictionary(b => b.StepId);
            await entryStepsSet.AddRangeAsync(
                entryStepIds.Select(stepId =>
                {
                    var row = new WorkflowEntrySteps
                    {
                        WorkflowId = workflowId,
                        StepId = stepId,
                        CronExpression = entryCrons is null
                            ? keptCrons.GetValueOrDefault(stepId)
                            : entryCrons.GetValueOrDefault(stepId),
                    };
                    if (givenEntryPoints is not null)
                    {
                        if (givenEntryPoints.TryGetValue(stepId, out var p)) (row.FromPoint, row.ToPoint) = (p.From, p.To);
                    }
                    else if (keptEntryPoints.TryGetValue(stepId, out var kp))
                    {
                        (row.FromPoint, row.ToPoint) = kp;
                    }

                    return row;
                }), ct);
        }

        if (assignmentIds is { Count: > 0 })
        {
            await assignmentsSet.AddRangeAsync(
                assignmentIds.Select(id => new WorkflowAssignments { WorkflowId = workflowId, AssignmentId = id }), ct);
        }

        if (cacheIds is { Count: > 0 })
        {
            var givenPoints = cachePoints?.ToDictionary(b => b.CacheId);
            await cachesSet.AddRangeAsync(
                cacheIds.Select(id =>
                {
                    var row = new WorkflowCaches { WorkflowId = workflowId, CacheId = id };
                    if (givenPoints is not null)
                    {
                        if (givenPoints.TryGetValue(id, out var p)) (row.FromPoint, row.ToPoint) = (p.From, p.To);
                    }
                    else if (keptCachePoints.TryGetValue(id, out var kp))
                    {
                        (row.FromPoint, row.ToPoint) = kp;
                    }

                    return row;
                }), ct);
        }
    }
}
