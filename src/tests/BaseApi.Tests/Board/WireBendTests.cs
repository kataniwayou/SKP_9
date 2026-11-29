using BaseApi.Core.Persistence.Repositories;
using BaseApi.Service;
using BaseApi.Service.Features.Step;
using FluentValidation;
using Microsoft.EntityFrameworkCore;
using Xunit;

namespace BaseApi.Tests.Board;

/// <summary>
/// A wire's bend (Acto) lives on its step link. A write with <c>WireBends</c> sets the whole set for the step;
/// a write without it keeps the stored bends of the wires that survive, so a caller that does not know bends (a
/// chat tool, an older client) never straightens a wire. A wire removed and drawn again comes back straight.
/// </summary>
public sealed class WireBendTests : IAsyncLifetime
{
    private AppDbContext _db = null!;
    private StepService _steps = null!;
    private Guid _b, _c;
    private static CancellationToken Ct => TestContext.Current.CancellationToken;

    public async ValueTask InitializeAsync()
    {
        _db = new AppDbContext(new DbContextOptionsBuilder<AppDbContext>()
            .UseInMemoryDatabase($"wire-bends-{Guid.NewGuid():N}").Options);
        _steps = new StepService(new StepCreateDtoValidator(), new StepUpdateDtoValidator(),
            new StepEntityMapper(), new Repository<StepEntity>(_db), _db);
        _b = (await _steps.CreateAsync(Create("b", null, null), Ct)).Id;
        _c = (await _steps.CreateAsync(Create("c", null, null), Ct)).Id;
    }

    public async ValueTask DisposeAsync() => await _db.DisposeAsync();

    [Fact]
    public async Task ACreateStoresTheBendsItCarries()
    {
        var a = await _steps.CreateAsync(Create("a", [_b, _c], [new(_b, 12.5, -40)]), Ct);

        var read = await _steps.GetByIdAsync(a.Id, Ct);
        Assert.Equal([new WireBendDto(_b, 12.5, -40)], read.WireBends);
    }

    [Fact]
    public async Task AStepWithNoBentWireReadsAnEmptyList()
    {
        var a = await _steps.CreateAsync(Create("a", [_b], null), Ct);

        Assert.Empty((await _steps.GetByIdAsync(a.Id, Ct)).WireBends!);
    }

    [Fact]
    public async Task AnUpdateWithoutBendsKeepsTheStoredOnes()
    {
        var a = (await _steps.CreateAsync(Create("a", [_b, _c], [new(_b, 12.5, -40), new(_c, 3, 4)]), Ct)).Id;

        await _steps.UpdateAsync(a, Update([_b, _c], null), Ct);

        Assert.Equal([new WireBendDto(_b, 12.5, -40), new WireBendDto(_c, 3, 4)],
            (await _steps.GetByIdAsync(a, Ct)).WireBends!.OrderBy(w => w.NextStepId == _c).ToList());
    }

    [Fact]
    public async Task AnUpdateWithBendsSetsTheWholeSet()
    {
        var a = (await _steps.CreateAsync(Create("a", [_b, _c], [new(_b, 12.5, -40)]), Ct)).Id;

        await _steps.UpdateAsync(a, Update([_b, _c], [new(_c, 7, 8)]), Ct);

        Assert.Equal([new WireBendDto(_c, 7, 8)], (await _steps.GetByIdAsync(a, Ct)).WireBends);
    }

    [Fact]
    public async Task AnEmptyListStraightensEveryWire()
    {
        var a = (await _steps.CreateAsync(Create("a", [_b], [new(_b, 12.5, -40)]), Ct)).Id;

        await _steps.UpdateAsync(a, Update([_b], []), Ct);

        Assert.Empty((await _steps.GetByIdAsync(a, Ct)).WireBends!);
    }

    [Fact]
    public async Task AWireRemovedAndDrawnAgainComesBackStraight()
    {
        var a = (await _steps.CreateAsync(Create("a", [_b, _c], [new(_b, 12.5, -40)]), Ct)).Id;

        await _steps.UpdateAsync(a, Update([_c], null), Ct);
        await _steps.UpdateAsync(a, Update([_b, _c], null), Ct);

        Assert.Empty((await _steps.GetByIdAsync(a, Ct)).WireBends!);
    }

    [Fact]
    public async Task ABendOnAWireTheStepDoesNotHaveIsDropped()
    {
        // what a read-modify-write caller sends after removing a wire: the read bends ride along untouched
        var a = (await _steps.CreateAsync(Create("a", [_b, _c], [new(_b, 1, 1), new(_c, 2, 2)]), Ct)).Id;

        await _steps.UpdateAsync(a, Update([_c], [new(_b, 1, 1), new(_c, 2, 2)]), Ct);

        Assert.Equal([new WireBendDto(_c, 2, 2)], (await _steps.GetByIdAsync(a, Ct)).WireBends);
    }

    [Fact]
    public async Task AWireBentTwiceIsRefused()
    {
        await Assert.ThrowsAsync<ValidationException>(() =>
            _steps.CreateAsync(Create("a", [_b], [new(_b, 1, 1), new(_b, 2, 2)]), Ct));
    }

    [Fact]
    public async Task ABendThatIsNotANumberIsRefused()
    {
        await Assert.ThrowsAsync<ValidationException>(() =>
            _steps.CreateAsync(Create("a", [_b], [new(_b, double.NaN, 1)]), Ct));
    }

    private static StepCreateDto Create(string name, List<Guid>? next, List<WireBendDto>? bends) =>
        new(name, "1.0.0", null, Guid.NewGuid(), next, StepEntryCondition.Always, WireBends: bends);

    private static StepUpdateDto Update(List<Guid>? next, List<WireBendDto>? bends) =>
        new("a", "1.0.0", null, Guid.NewGuid(), next, StepEntryCondition.Always, WireBends: bends);
}
