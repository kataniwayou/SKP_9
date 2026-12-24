using BaseApi.Core.Persistence;
using Microsoft.EntityFrameworkCore;

namespace BaseApi.Service.Features.Step;

/// <summary>
/// The next-step junction sync, shared by <see cref="StepService"/> and the graph saver so a graph
/// save and a plain step PUT write wires the same way. Stages changes only; the caller saves.
/// </summary>
internal static class StepJunctions
{
    /// <summary>
    /// Stages the step's outgoing wires. With <paramref name="replaceExisting"/> every stored wire of
    /// the step is removed first (remove-and-replace, as on update); without it the new wires are
    /// only added (as on create, where none exist yet).
    /// <para>
    /// <b>Bends.</b> <paramref name="wireBends"/> null keeps each surviving wire's stored bend, so a caller
    /// that does not know bends never straightens a wire. A list is the whole set: a wire it names takes
    /// that bend, a wire it leaves out is straight.
    /// </para>
    /// <para>
    /// <b>Points.</b> <paramref name="wirePoints"/> is the same for each wire's connection points (optional and last so existing callers stay unchanged): null keeps the stored
    /// points, a list is the whole set (a wire it leaves out has none).
    /// </para>
    /// </summary>
    internal static async Task SyncNextStepsAsync(
        BaseDbContext db,
        Guid stepId,
        IReadOnlyCollection<Guid>? nextStepIds,
        IReadOnlyCollection<WireBendDto>? wireBends,
        bool replaceExisting,
        CancellationToken ct,
        IReadOnlyCollection<WirePointDto>? wirePoints = null)
    {
        var set = db.Set<StepNextSteps>();
        var kept = new Dictionary<Guid, (double? X, double? Y, short? From, short? To)>();

        if (replaceExisting)
        {
            var existing = await set.Where(j => j.StepId == stepId).ToListAsync(ct);
            if (existing.Count > 0)
            {
                foreach (var row in existing) kept[row.NextStepId] = (row.BendX, row.BendY, row.FromPoint, row.ToPoint);
                set.RemoveRange(existing);
            }
        }

        if (nextStepIds is { Count: > 0 })
        {
            var given = wireBends?.ToDictionary(b => b.NextStepId);
            var givenPoints = wirePoints?.ToDictionary(b => b.NextStepId);
            await set.AddRangeAsync(nextStepIds.Select(nextId =>
            {
                var row = new StepNextSteps { StepId = stepId, NextStepId = nextId };
                if (given is not null)
                {
                    if (given.TryGetValue(nextId, out var b)) (row.BendX, row.BendY) = (b.X, b.Y);
                }
                else if (kept.TryGetValue(nextId, out var k))
                {
                    (row.BendX, row.BendY) = (k.X, k.Y);
                }

                if (givenPoints is not null)
                {
                    if (givenPoints.TryGetValue(nextId, out var p)) (row.FromPoint, row.ToPoint) = (p.From, p.To);
                }
                else if (kept.TryGetValue(nextId, out var k))
                {
                    (row.FromPoint, row.ToPoint) = (k.From, k.To);
                }
                return row;
            }), ct);
        }
    }
}
