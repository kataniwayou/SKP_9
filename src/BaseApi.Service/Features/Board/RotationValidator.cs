using FluentValidation;

namespace BaseApi.Service.Features.Board;

/// <summary>
/// A card's turn on the Acto board (steps, workflows, caches): a quarter turn clockwise, so 0, 90, 180 or 270, or
/// none (null keeps the stored one on an update, and is 0 on a create).
/// </summary>
internal sealed class RotationValidator<T> : AbstractValidator<T>
{
    public RotationValidator(Func<T, int?> rotation)
    {
        RuleFor(x => rotation(x))
            .Must(r => r is null or 0 or 90 or 180 or 270)
            .WithName("Rotation")
            .WithMessage("Rotation must be 0, 90, 180 or 270.");
    }
}
