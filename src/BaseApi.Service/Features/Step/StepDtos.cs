using BaseApi.Core.Contracts;
using BaseApi.Core.Validation;

namespace BaseApi.Service.Features.Step;

/// <summary>
/// Create-side DTO. Server-controlled fields are deliberately absent. <c>NextStepIds</c> lives on the
/// DTOs only, never on <see cref="StepEntity"/>: the <c>StepNextSteps</c> junction is the source of
/// truth, written by <c>StepService.SyncJunctionsAsync</c> between the add and the save.
/// </summary>
public sealed record StepCreateDto(
    string Name,
    string Version,
    string? Description,
    Guid ProcessorId,
    List<Guid>? NextStepIds,
    StepEntryCondition EntryCondition,
    double? BoardX = null,
    double? BoardY = null,
    List<WireBendDto>? WireBends = null,
    int? Rotation = null,
    List<WirePointDto>? WirePoints = null) : IBaseDto;

/// <summary>
/// Update-side DTO. On update the existing junction rows for this step are removed before the new
/// <c>NextStepIds</c> are inserted — a remove-and-replace, handled in the service's junction-sync
/// override.
/// </summary>
public sealed record StepUpdateDto(
    string Name,
    string Version,
    string? Description,
    Guid ProcessorId,
    List<Guid>? NextStepIds,
    StepEntryCondition EntryCondition,
    double? BoardX = null,
    double? BoardY = null,
    List<WireBendDto>? WireBends = null,
    int? Rotation = null,
    List<WirePointDto>? WirePoints = null) : IBaseDto;

/// <summary>
/// Read-side DTO returned to clients, carrying the id and the audit fields.
/// <para>
/// <b><c>NextStepIds</c> is populated after the mapper has run, not by it.</b> The mapper projects
/// from the entity, which deliberately has no such property, so it hard-codes null;
/// <c>StepService.EnrichReadAsync</c> then fills it from the junction rows, which remain the source
/// of truth. Every read verb goes through that enrichment, so a client sees the edges it wrote, and
/// a sink reads as an empty list rather than null. The property stays nullable only because the
/// mapper's strict-mapping analyzer rejects a non-nullable collection it has no source for.
/// </para>
/// </summary>
public sealed record StepReadDto(
    Guid Id,
    string Name,
    string Version,
    string? Description,
    Guid ProcessorId,
    List<Guid>? NextStepIds,
    StepEntryCondition EntryCondition,
    DateTime CreatedAt,
    DateTime UpdatedAt,
    string? CreatedBy,
    string? UpdatedBy,
    double? BoardX = null,
    double? BoardY = null,
    List<WireBendDto>? WireBends = null,
    int? Rotation = null,
    List<WirePointDto>? WirePoints = null) : IBaseDto, IHasId;

/// <summary>
/// One bent outgoing wire of a step: how far Acto's user pulled the wire's middle from its natural curve,
/// in board units. Layout only: orchestration never reads it.
/// <para>
/// On a write, <c>WireBends</c> null means "keep the bends stored", so a caller that does not know bends
/// (a chat tool, an older client) never straightens wires. A list, even an empty one, is the whole set for
/// the step: wires it leaves out are straight, and a bend naming a wire the step does not have is dropped. On a
/// read it lists only the bent wires, empty when none is.
/// </para>
/// </summary>
public sealed record WireBendDto(Guid NextStepId, double X, double Y);

/// <summary>
/// The connection points of one outgoing wire of a step: the card side it leaves this step from and the side it enters
/// the next step by (0 right, 1 bottom, 2 left, 3 top). Either may be null, meaning Acto picks. Layout only.
/// <para>
/// The same rules as <c>WireBends</c>: on a write, null <c>WirePoints</c> keeps the points stored; a list, even an empty
/// one, is the whole set for the step, and a point naming a wire the step does not have is dropped. On a read it lists
/// only the wires with a point, empty when none has.
/// </para>
/// </summary>
public sealed record WirePointDto(Guid NextStepId, short? From, short? To);
