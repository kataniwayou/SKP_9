using BaseApi.Core.Mapping;
using Riok.Mapperly.Abstractions;

namespace BaseApi.Service.Features.Step;

/// <summary>
/// Source-generated mapper for <see cref="StepEntity"/>. That this partial compiles, with the
/// Mapperly diagnostics promoted to errors, is itself the drift check.
/// <para>
/// The attribute coverage is asymmetric, because the next-step collection lives on the DTOs but not
/// on the entity:
/// </para>
/// <list type="bullet">
///   <item><see cref="ToEntity"/> and <see cref="Update"/> ignore the five server-side targets, plus
///     the collection on the source — otherwise the generator reports a source member the target
///     has no home for.</item>
///   <item><see cref="ToRead"/> maps the collection to null explicitly. The read DTO is a positional
///     record, so the collection is a required constructor parameter and cannot simply be ignored;
///     mapping a value is what satisfies it. The null is a placeholder, not the response:
///     <c>StepService.EnrichReadAsync</c> replaces it from the junction rows, which stay the source
///     of truth, before the DTO reaches a caller.</item>
/// </list>
/// </summary>
[Mapper]
public sealed partial class StepEntityMapper :
    IEntityMapper<StepEntity, StepCreateDto, StepUpdateDto, StepReadDto>
{
    [MapperIgnoreTarget(nameof(StepEntity.Id))]
    [MapperIgnoreTarget(nameof(StepEntity.CreatedAt))]
    [MapperIgnoreTarget(nameof(StepEntity.UpdatedAt))]
    [MapperIgnoreTarget(nameof(StepEntity.CreatedBy))]
    [MapperIgnoreTarget(nameof(StepEntity.UpdatedBy))]
    [MapperIgnoreSource(nameof(StepCreateDto.NextStepIds))]
    [MapperIgnoreSource(nameof(StepCreateDto.WireBends))]
    [MapperIgnoreSource(nameof(StepCreateDto.WirePoints))]
    public partial StepEntity ToEntity(StepCreateDto dto);

    [MapperIgnoreTarget(nameof(StepEntity.Id))]
    [MapperIgnoreTarget(nameof(StepEntity.CreatedAt))]
    [MapperIgnoreTarget(nameof(StepEntity.UpdatedAt))]
    [MapperIgnoreTarget(nameof(StepEntity.CreatedBy))]
    [MapperIgnoreTarget(nameof(StepEntity.UpdatedBy))]
    [MapperIgnoreSource(nameof(StepUpdateDto.NextStepIds))]
    [MapperIgnoreSource(nameof(StepUpdateDto.WireBends))]
    [MapperIgnoreSource(nameof(StepUpdateDto.WirePoints))]
    [MapperIgnoreTarget(nameof(StepEntity.BoardX))]
    [MapperIgnoreTarget(nameof(StepEntity.BoardY))]
    [MapperIgnoreSource(nameof(StepUpdateDto.BoardX))]
    [MapperIgnoreSource(nameof(StepUpdateDto.BoardY))]
    [MapperIgnoreTarget(nameof(StepEntity.Rotation))]
    [MapperIgnoreSource(nameof(StepUpdateDto.Rotation))]
    private partial void UpdateFields(StepUpdateDto dto, StepEntity target);

    /// <summary>
    /// The generated field copy, then the location: BoardX and BoardY are each written only when the DTO
    /// carries them, so a caller that does not know locations (a design save, Valence) never erases them.
    /// </summary>
    public void Update(StepUpdateDto dto, StepEntity target)
    {
        UpdateFields(dto, target);
        if (dto.BoardX is { } x) target.BoardX = x;
        if (dto.BoardY is { } y) target.BoardY = y;
        if (dto.Rotation is { } r) target.Rotation = r;
    }

    [MapValue(nameof(StepReadDto.NextStepIds), null)]
    [MapValue(nameof(StepReadDto.WireBends), null)]
    [MapValue(nameof(StepReadDto.WirePoints), null)]
    public partial StepReadDto ToRead(StepEntity entity);
}
