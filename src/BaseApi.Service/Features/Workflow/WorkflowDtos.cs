using BaseApi.Core.Contracts;
using BaseApi.Core.Validation;

namespace BaseApi.Service.Features.Workflow;

/// <summary>
/// Create-side DTO. Server-controlled fields are deliberately absent. All three collections live on
/// the DTOs only, never on <see cref="WorkflowEntity"/>: the <c>WorkflowEntrySteps</c>,
/// <c>WorkflowAssignments</c> and <c>WorkflowCaches</c> junctions are the source of truth, written by
/// <c>WorkflowService.SyncJunctionsAsync</c> between the add and the save.
/// <para>
/// <c>EntryStepIds</c> is required and must be non-empty. <c>AssignmentIds</c> and <c>CacheIds</c> are
/// nullable, since a workflow may name neither. A workflow has no cron of its own: <c>EntryCrons</c> maps
/// an entry step to its schedule, and every value must parse as a five- or six-field cron expression.
/// </para>
/// </summary>
public sealed record WorkflowCreateDto(
    string Name,
    string Version,
    string? Description,
    List<Guid> EntryStepIds,
    List<Guid>? AssignmentIds,
    List<Guid>? CacheIds,
    double? BoardX = null,
    double? BoardY = null,
    Dictionary<Guid, string>? EntryCrons = null,
    List<EntryPointDto>? EntryPoints = null,
    List<CachePointDto>? CachePoints = null) : IBaseDto;

/// <summary>
/// Update-side DTO. On update the existing rows in <i>all three</i> junctions for this workflow are
/// removed before the new collection values are inserted — a remove-and-replace, handled in the
/// service's junction-sync override.
/// </summary>
public sealed record WorkflowUpdateDto(
    string Name,
    string Version,
    string? Description,
    List<Guid> EntryStepIds,
    List<Guid>? AssignmentIds,
    List<Guid>? CacheIds,
    double? BoardX = null,
    double? BoardY = null,
    Dictionary<Guid, string>? EntryCrons = null,
    List<EntryPointDto>? EntryPoints = null,
    List<CachePointDto>? CachePoints = null) : IBaseDto;

/// <summary>
/// Read-side DTO returned to clients, carrying the id and the audit fields.
/// <para>
/// <b>All three collections are populated after the mapper has run, not by it.</b> The mapper
/// projects from the entity, which deliberately has none of the three properties, so it hard-codes
/// null for each; <c>WorkflowService.EnrichReadAsync</c> then fills all three from the junction rows,
/// which remain the source of truth. Every read verb goes through that enrichment, so a client sees
/// the bindings it wrote, and a workflow with no assignments or no caches reads as an empty list
/// rather than null. The properties stay nullable only because the mapper's strict-mapping analyzer
/// rejects a non-nullable collection it has no source for.
/// </para>
/// </summary>
public sealed record WorkflowReadDto(
    Guid Id,
    string Name,
    string Version,
    string? Description,
    List<Guid>? EntryStepIds,
    List<Guid>? AssignmentIds,
    List<Guid>? CacheIds,
    DateTime CreatedAt,
    DateTime UpdatedAt,
    string? CreatedBy,
    string? UpdatedBy,
    double? BoardX = null,
    double? BoardY = null,
    Dictionary<Guid, string>? EntryCrons = null,
    List<EntryPointDto>? EntryPoints = null,
    List<CachePointDto>? CachePoints = null) : IBaseDto, IHasId;

/// <summary>
/// The connection points of one entry arrow of a workflow: the point of the workflow's circle it leaves from (0-11) and
/// the side of the entry step's card it enters by (0 right, 1 bottom, 2 left, 3 top). Either may be null, meaning Acto
/// picks. Layout only.
/// <para>
/// On a write, null <c>EntryPoints</c> keeps the points stored, so a caller that does not know points never clears them;
/// a list, even an empty one, is the whole set for the workflow, and a point naming a step that is not an entry step is
/// dropped. On a read it lists only the arrows with a point, empty when none has.
/// </para>
/// </summary>
public sealed record EntryPointDto(Guid StepId, short? From, short? To);

/// <summary>
/// The connection points of one cache line of a workflow: the point of the workflow's circle it leaves from (0-11) and
/// the side of the cache's card it enters by (0-3). Either may be null, meaning Acto picks. Layout only. The same rules
/// as <c>EntryPoints</c>, for <c>CachePoints</c>.
/// </summary>
public sealed record CachePointDto(Guid CacheId, short? From, short? To);
