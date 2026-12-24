using BaseApi.Core.Mapping;
using BaseApi.Core.Persistence;
using BaseApi.Core.Persistence.Repositories;
using BaseApi.Core.Services;
using FluentValidation;
using Microsoft.EntityFrameworkCore;

namespace BaseApi.Service.Features.Workflow;

/// <summary>
/// Workflow service. Unlike the step service, which has one junction, the workflow has three — its
/// entry steps, its assignments and its caches — and the override syncs all three within a single
/// save.
/// <para>
/// The override runs between the add and the save in the locked create order, so every staged change
/// commits in the same transaction.
/// </para>
/// <para>
/// On create it inserts one row per entry-step id, which the validator requires to be non-empty, and
/// one row per assignment id or cache id when that collection is present. On update it first removes
/// every existing row for this workflow from <i>all three</i> junctions, then inserts the new sets —
/// remove-and-replace, so clients submit the desired final state for every collection.
/// </para>
/// </summary>
public sealed class WorkflowService :
    BaseService<WorkflowEntity, WorkflowCreateDto, WorkflowUpdateDto, WorkflowReadDto>
{
    public WorkflowService(
        IValidator<WorkflowCreateDto> createValidator,
        IValidator<WorkflowUpdateDto> updateValidator,
        IEntityMapper<WorkflowEntity, WorkflowCreateDto, WorkflowUpdateDto, WorkflowReadDto> mapper,
        IRepository<WorkflowEntity> repo,
        BaseDbContext dbContext)
        : base(createValidator, updateValidator, mapper, repo, dbContext) { }

    /// <summary>
    /// Synchronizes all three junctions with the entry-step, assignment and cache collections on
    /// whichever DTO was supplied. Called between the add or update and the save, inside the locked
    /// verb order.
    /// </summary>
    protected override Task SyncJunctionsAsync(
        WorkflowEntity entity,
        WorkflowCreateDto? createDto,
        WorkflowUpdateDto? updateDto,
        CancellationToken ct)
        => WorkflowJunctions.SyncAsync(
            DbContext,
            entity.Id,
            createDto?.EntryStepIds ?? updateDto?.EntryStepIds ?? new List<Guid>(),
            createDto?.EntryCrons ?? updateDto?.EntryCrons,
            createDto?.AssignmentIds ?? updateDto?.AssignmentIds,
            createDto?.CacheIds ?? updateDto?.CacheIds,
            createDto is not null ? createDto.CacheBends : updateDto?.CacheBends,
            replaceExisting: updateDto is not null,
            ct,
            createDto is not null ? createDto.EntryBends : updateDto?.EntryBends,
            createDto is not null ? createDto.EntryPoints : updateDto?.EntryPoints,
            createDto is not null ? createDto.CachePoints : updateDto?.CachePoints);

    /// <summary>
    /// Populates <see cref="WorkflowReadDto.EntryStepIds"/>, <see cref="WorkflowReadDto.AssignmentIds"/>
    /// and <see cref="WorkflowReadDto.CacheIds"/> from the three junction tables — the same enrichment
    /// technique <c>WorkflowGraphLoader</c> uses for the orchestration path, applied to the read path
    /// so a client can see the bindings it wrote.
    /// <para>
    /// One query per junction for the whole batch, keyed by workflow id, rather than one pair per row.
    /// A workflow with no assignments (or no caches) gets an empty list rather than null: null used to
    /// mean "not populated", and leaving it would keep the field ambiguous exactly where it is now
    /// meaningful.
    /// </para>
    /// </summary>
    protected override async Task<IReadOnlyList<WorkflowReadDto>> EnrichReadAsync(
        IReadOnlyList<WorkflowReadDto> dtos, CancellationToken ct)
    {
        if (dtos.Count == 0)
        {
            return dtos;
        }

        var ids = dtos.Select(d => d.Id).ToList();

        var entryRows = await DbContext.Set<WorkflowEntrySteps>().AsNoTracking()
            .Where(j => ids.Contains(j.WorkflowId))
            .ToListAsync(ct);
        var entryLookup = entryRows.GroupBy(j => j.WorkflowId)
            .ToDictionary(g => g.Key, g => g.Select(j => j.StepId).ToList());
        var cronLookup = entryRows.Where(j => j.CronExpression is not null).GroupBy(j => j.WorkflowId)
            .ToDictionary(g => g.Key, g => g.ToDictionary(j => j.StepId, j => j.CronExpression!));
        var entryBendLookup = entryRows.Where(j => j.BendX is not null && j.BendY is not null).GroupBy(j => j.WorkflowId)
            .ToDictionary(g => g.Key, g => g.Select(j => new EntryBendDto(j.StepId, j.BendX!.Value, j.BendY!.Value)).ToList());
        var entryPointLookup = entryRows.Where(j => j.FromPoint is not null || j.ToPoint is not null).GroupBy(j => j.WorkflowId)
            .ToDictionary(g => g.Key, g => g.Select(j => new EntryPointDto(j.StepId, j.FromPoint, j.ToPoint)).ToList());

        var assignmentRows = await DbContext.Set<WorkflowAssignments>().AsNoTracking()
            .Where(j => ids.Contains(j.WorkflowId))
            .ToListAsync(ct);
        var assignmentLookup = assignmentRows.GroupBy(j => j.WorkflowId)
            .ToDictionary(g => g.Key, g => g.Select(j => j.AssignmentId).ToList());

        var cacheRows = await DbContext.Set<WorkflowCaches>().AsNoTracking()
            .Where(j => ids.Contains(j.WorkflowId))
            .ToListAsync(ct);

        var cacheLookup = cacheRows.GroupBy(j => j.WorkflowId)
            .ToDictionary(g => g.Key, g => g.Select(j => j.CacheId).ToList());
        var bendLookup = cacheRows.Where(j => j.BendX is not null && j.BendY is not null).GroupBy(j => j.WorkflowId)
            .ToDictionary(g => g.Key, g => g.Select(j => new CacheBendDto(j.CacheId, j.BendX!.Value, j.BendY!.Value)).ToList());
        var cachePointLookup = cacheRows.Where(j => j.FromPoint is not null || j.ToPoint is not null).GroupBy(j => j.WorkflowId)
            .ToDictionary(g => g.Key, g => g.Select(j => new CachePointDto(j.CacheId, j.FromPoint, j.ToPoint)).ToList());

        return dtos
            .Select(d => d with
            {
                EntryStepIds = entryLookup.GetValueOrDefault(d.Id) ?? new List<Guid>(),
                AssignmentIds = assignmentLookup.GetValueOrDefault(d.Id) ?? new List<Guid>(),
                CacheIds = cacheLookup.GetValueOrDefault(d.Id) ?? new List<Guid>(),
                EntryCrons = cronLookup.GetValueOrDefault(d.Id) ?? new Dictionary<Guid, string>(),
                CacheBends = bendLookup.GetValueOrDefault(d.Id) ?? new List<CacheBendDto>(),
                EntryBends = entryBendLookup.GetValueOrDefault(d.Id) ?? new List<EntryBendDto>(),
                EntryPoints = entryPointLookup.GetValueOrDefault(d.Id) ?? new List<EntryPointDto>(),
                CachePoints = cachePointLookup.GetValueOrDefault(d.Id) ?? new List<CachePointDto>(),
            })
            .ToList();
    }
}
