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
    List<CacheBendDto>? CacheBends = null,
    int? Rotation = null,
    List<EntryBendDto>? EntryBends = null,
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
    List<CacheBendDto>? CacheBends = null,
    int? Rotation = null,
    List<EntryBendDto>? EntryBends = null,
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
    List<CacheBendDto>? CacheBends = null,
    int? Rotation = null,
    List<EntryBendDto>? EntryBends = null,
    List<EntryPointDto>? EntryPoints = null,
    List<CachePointDto>? CachePoints = null) : IBaseDto, IHasId;

/// <summary>
/// One bent cache line of a workflow (the dashed line from its back to a cache): how far Acto's user pulled the
/// line's middle from its natural curve, in board units. Layout only: orchestration never reads it.
/// <para>
/// On a write, <c>CacheBends</c> null means "keep the bends stored", so a caller that does not know bends never
/// straightens a line. A list, even an empty one, is the whole set for the workflow: lines it leaves out are
/// straight, and a bend naming a cache the workflow does not use is dropped. On a read it lists only the bent
/// lines, empty when none is. The same rules as a step's <c>WireBends</c>.
/// </para>
/// </summary>
public sealed record CacheBendDto(Guid CacheId, double X, double Y);

/// <summary>
/// One bent entry arrow of a workflow (the arrow from its triangle to an entry step): how far Acto's user pulled the
/// arrow's middle from its natural curve, in board units. Layout only: orchestration never reads it.
/// <para>
/// On a write, <c>EntryBends</c> null means "keep the bends stored", so a caller that does not know bends never
/// straightens an arrow. A list, even an empty one, is the whole set for the workflow: arrows it leaves out are
/// straight, and a bend naming a step that is not one of the workflow's entry steps is dropped. On a read it lists
/// only the bent arrows, empty when none is. The same rules as <c>CacheBends</c>.
/// </para>
/// </summary>
public sealed record EntryBendDto(Guid StepId, double X, double Y);

/// <summary>
/// The connection points of one entry arrow of a workflow: the point of the workflow's circle it leaves from (0-11) and
/// the side of the entry step's card it enters by (0 right, 1 bottom, 2 left, 3 top). Either may be null, meaning Acto
/// picks. Layout only.
/// <para>
/// The same rules as <c>EntryBends</c>: on a write, null <c>EntryPoints</c> keeps the points stored; a list, even an
/// empty one, is the whole set for the workflow, and a point naming a step that is not an entry step is dropped. On a
/// read it lists only the arrows with a point, empty when none has.
/// </para>
/// </summary>
public sealed record EntryPointDto(Guid StepId, short? From, short? To);

/// <summary>
/// The connection points of one cache line of a workflow: the point of the workflow's circle it leaves from (0-11) and
/// the side of the cache's card it enters by (0-3). Either may be null, meaning Acto picks. Layout only. The same rules
/// as <c>EntryPoints</c>, for <c>CachePoints</c>.
/// </summary>
public sealed record CachePointDto(Guid CacheId, short? From, short? To);
