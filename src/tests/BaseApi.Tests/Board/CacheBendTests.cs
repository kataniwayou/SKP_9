using BaseApi.Core.Persistence.Repositories;
using BaseApi.Service;
using BaseApi.Service.Features.Workflow;
using FluentValidation;
using Microsoft.EntityFrameworkCore;
using Xunit;

namespace BaseApi.Tests.Board;

/// <summary>
/// A cache line's bend (Acto) lives on its workflow-cache link, by the same rules as a step's wire bends: a write
/// with <c>CacheBends</c> sets the whole set for the workflow; a write without it keeps the stored bends of the
/// caches that stay, so a caller that does not know bends never straightens a line. A cache removed and joined
/// again comes back straight.
/// </summary>
public sealed class CacheBendTests : IAsyncLifetime
{
    private AppDbContext _db = null!;
    private WorkflowService _workflows = null!;
    private readonly Guid _entry = Guid.NewGuid(), _x = Guid.NewGuid(), _y = Guid.NewGuid();
    private static CancellationToken Ct => TestContext.Current.CancellationToken;

    public ValueTask InitializeAsync()
    {
        _db = new AppDbContext(new DbContextOptionsBuilder<AppDbContext>()
            .UseInMemoryDatabase($"cache-bends-{Guid.NewGuid():N}").Options);
        _workflows = new WorkflowService(new WorkflowCreateDtoValidator(), new WorkflowUpdateDtoValidator(),
            new WorkflowEntityMapper(), new Repository<WorkflowEntity>(_db), _db);
        return ValueTask.CompletedTask;
    }

    public async ValueTask DisposeAsync() => await _db.DisposeAsync();

    [Fact]
    public async Task ACreateStoresTheBendsItCarries()
    {
        var w = await _workflows.CreateAsync(Create([_x, _y], [new(_x, 12.5, -40)]), Ct);

        Assert.Equal([new CacheBendDto(_x, 12.5, -40)], (await _workflows.GetByIdAsync(w.Id, Ct)).CacheBends);
    }

    [Fact]
    public async Task AWorkflowWithNoBentLineReadsAnEmptyList()
    {
        var w = await _workflows.CreateAsync(Create([_x], null), Ct);

        Assert.Empty((await _workflows.GetByIdAsync(w.Id, Ct)).CacheBends!);
    }

    [Fact]
    public async Task AnUpdateWithoutBendsKeepsTheStoredOnes()
    {
        var w = (await _workflows.CreateAsync(Create([_x, _y], [new(_x, 12.5, -40), new(_y, 3, 4)]), Ct)).Id;

        await _workflows.UpdateAsync(w, Update([_x, _y], null), Ct);

        Assert.Equal([new CacheBendDto(_x, 12.5, -40), new CacheBendDto(_y, 3, 4)],
            (await _workflows.GetByIdAsync(w, Ct)).CacheBends!.OrderBy(c => c.CacheId == _y).ToList());
    }

    [Fact]
    public async Task AnUpdateWithBendsSetsTheWholeSet()
    {
        var w = (await _workflows.CreateAsync(Create([_x, _y], [new(_x, 12.5, -40)]), Ct)).Id;

        await _workflows.UpdateAsync(w, Update([_x, _y], [new(_y, 7, 8)]), Ct);

        Assert.Equal([new CacheBendDto(_y, 7, 8)], (await _workflows.GetByIdAsync(w, Ct)).CacheBends);
    }

    [Fact]
    public async Task AnEmptyListStraightensEveryLine()
    {
        var w = (await _workflows.CreateAsync(Create([_x], [new(_x, 12.5, -40)]), Ct)).Id;

        await _workflows.UpdateAsync(w, Update([_x], []), Ct);

        Assert.Empty((await _workflows.GetByIdAsync(w, Ct)).CacheBends!);
    }

    [Fact]
    public async Task ACacheRemovedAndJoinedAgainComesBackStraight()
    {
        var w = (await _workflows.CreateAsync(Create([_x, _y], [new(_x, 12.5, -40)]), Ct)).Id;

        await _workflows.UpdateAsync(w, Update([_y], null), Ct);
        await _workflows.UpdateAsync(w, Update([_x, _y], null), Ct);

        Assert.Empty((await _workflows.GetByIdAsync(w, Ct)).CacheBends!);
    }

    [Fact]
    public async Task ABendOnACacheTheWorkflowDoesNotUseIsDropped()
    {
        var w = (await _workflows.CreateAsync(Create([_x, _y], [new(_x, 1, 1), new(_y, 2, 2)]), Ct)).Id;

        await _workflows.UpdateAsync(w, Update([_y], [new(_x, 1, 1), new(_y, 2, 2)]), Ct);

        Assert.Equal([new CacheBendDto(_y, 2, 2)], (await _workflows.GetByIdAsync(w, Ct)).CacheBends);
    }

    [Fact]
    public async Task AnUpdateWithoutBendsLeavesTheCronsAndEntriesAlone()
    {
        var w = (await _workflows.CreateAsync(Create([_x], [new(_x, 5, 5)]) with { EntryCrons = new() { [_entry] = "*/10 * * * * *" } }, Ct)).Id;

        await _workflows.UpdateAsync(w, Update([_x], [new(_x, 6, 6)]) with { EntryCrons = null }, Ct);

        var read = await _workflows.GetByIdAsync(w, Ct);
        Assert.Equal([_entry], read.EntryStepIds);
        Assert.Equal("*/10 * * * * *", read.EntryCrons![_entry]);
        Assert.Equal([new CacheBendDto(_x, 6, 6)], read.CacheBends);
    }

    [Fact]
    public async Task ALineBentTwiceIsRefused()
    {
        await Assert.ThrowsAsync<ValidationException>(() =>
            _workflows.CreateAsync(Create([_x], [new(_x, 1, 1), new(_x, 2, 2)]), Ct));
    }

    [Fact]
    public async Task ABendThatIsNotANumberIsRefused()
    {
        await Assert.ThrowsAsync<ValidationException>(() =>
            _workflows.CreateAsync(Create([_x], [new(_x, 1, double.PositiveInfinity)]), Ct));
    }

    private WorkflowCreateDto Create(List<Guid>? caches, List<CacheBendDto>? bends) =>
        new("w", "1.0.0", null, [_entry], null, caches, CacheBends: bends);

    private WorkflowUpdateDto Update(List<Guid>? caches, List<CacheBendDto>? bends) =>
        new("w", "1.0.0", null, [_entry], null, caches, CacheBends: bends);
}
