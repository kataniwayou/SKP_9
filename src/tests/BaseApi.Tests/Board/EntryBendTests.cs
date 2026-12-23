using BaseApi.Core.Persistence.Repositories;
using BaseApi.Service;
using BaseApi.Service.Features.Workflow;
using FluentValidation;
using Microsoft.EntityFrameworkCore;
using Xunit;

namespace BaseApi.Tests.Board;

/// <summary>
/// An entry arrow's bend (Acto) lives on its workflow-entry-step link, by the same rules as a cache line's bend: a
/// write with <c>EntryBends</c> sets the whole set for the workflow; a write without it keeps the stored bends of the
/// entry steps that stay, so a caller that does not know bends never straightens an arrow. An entry removed and added
/// again comes back straight. The entry's cron lives on the same row and is untouched by the bend.
/// </summary>
public sealed class EntryBendTests : IAsyncLifetime
{
    private AppDbContext _db = null!;
    private WorkflowService _workflows = null!;
    private readonly Guid _a = Guid.NewGuid(), _b = Guid.NewGuid();
    private static CancellationToken Ct => TestContext.Current.CancellationToken;

    public ValueTask InitializeAsync()
    {
        _db = new AppDbContext(new DbContextOptionsBuilder<AppDbContext>()
            .UseInMemoryDatabase($"entry-bends-{Guid.NewGuid():N}").Options);
        _workflows = new WorkflowService(new WorkflowCreateDtoValidator(), new WorkflowUpdateDtoValidator(),
            new WorkflowEntityMapper(), new Repository<WorkflowEntity>(_db), _db);
        return ValueTask.CompletedTask;
    }

    public async ValueTask DisposeAsync() => await _db.DisposeAsync();

    [Fact]
    public async Task ACreateStoresTheBendsItCarries()
    {
        var w = await _workflows.CreateAsync(Create([_a, _b], [new(_a, 12.5, -40)]), Ct);

        Assert.Equal([new EntryBendDto(_a, 12.5, -40)], (await _workflows.GetByIdAsync(w.Id, Ct)).EntryBends);
    }

    [Fact]
    public async Task AWorkflowWithNoBentArrowReadsAnEmptyList()
    {
        var w = await _workflows.CreateAsync(Create([_a], null), Ct);

        Assert.Empty((await _workflows.GetByIdAsync(w.Id, Ct)).EntryBends!);
    }

    [Fact]
    public async Task AnUpdateWithoutBendsKeepsTheStoredOnes()
    {
        var w = (await _workflows.CreateAsync(Create([_a, _b], [new(_a, 12.5, -40), new(_b, 3, 4)]), Ct)).Id;

        await _workflows.UpdateAsync(w, Update([_a, _b], null), Ct);

        Assert.Equal([new EntryBendDto(_a, 12.5, -40), new EntryBendDto(_b, 3, 4)],
            (await _workflows.GetByIdAsync(w, Ct)).EntryBends!.OrderBy(e => e.StepId == _b).ToList());
    }

    [Fact]
    public async Task AnUpdateWithBendsSetsTheWholeSet()
    {
        var w = (await _workflows.CreateAsync(Create([_a, _b], [new(_a, 12.5, -40)]), Ct)).Id;

        await _workflows.UpdateAsync(w, Update([_a, _b], [new(_b, 7, 8)]), Ct);

        Assert.Equal([new EntryBendDto(_b, 7, 8)], (await _workflows.GetByIdAsync(w, Ct)).EntryBends);
    }

    [Fact]
    public async Task AnEmptyListStraightensEveryArrow()
    {
        var w = (await _workflows.CreateAsync(Create([_a], [new(_a, 12.5, -40)]), Ct)).Id;

        await _workflows.UpdateAsync(w, Update([_a], []), Ct);

        Assert.Empty((await _workflows.GetByIdAsync(w, Ct)).EntryBends!);
    }

    [Fact]
    public async Task ABendOnAStepThatIsNotAnEntryIsDropped()
    {
        var w = (await _workflows.CreateAsync(Create([_a, _b], [new(_a, 1, 1), new(_b, 2, 2)]), Ct)).Id;

        await _workflows.UpdateAsync(w, Update([_b], [new(_a, 1, 1), new(_b, 2, 2)]), Ct);

        Assert.Equal([new EntryBendDto(_b, 2, 2)], (await _workflows.GetByIdAsync(w, Ct)).EntryBends);
    }

    [Fact]
    public async Task RemovingAnEntryRemovesItsBend()
    {
        var w = (await _workflows.CreateAsync(Create([_a, _b], [new(_a, 12.5, -40)]), Ct)).Id;

        await _workflows.UpdateAsync(w, Update([_b], null), Ct);
        Assert.Empty((await _workflows.GetByIdAsync(w, Ct)).EntryBends!);

        await _workflows.UpdateAsync(w, Update([_a, _b], null), Ct);
        Assert.Empty((await _workflows.GetByIdAsync(w, Ct)).EntryBends!);
    }

    [Fact]
    public async Task TheCronIsKeptAlongsideTheBend()
    {
        var w = (await _workflows.CreateAsync(
            Create([_a], [new(_a, 5, 5)]) with { EntryCrons = new() { [_a] = "*/10 * * * * *" } }, Ct)).Id;

        var read = await _workflows.GetByIdAsync(w, Ct);
        Assert.Equal("*/10 * * * * *", read.EntryCrons![_a]);
        Assert.Equal([new EntryBendDto(_a, 5, 5)], read.EntryBends);

        // Neither given: both kept.
        await _workflows.UpdateAsync(w, Update([_a], null) with { EntryCrons = null }, Ct);
        read = await _workflows.GetByIdAsync(w, Ct);
        Assert.Equal("*/10 * * * * *", read.EntryCrons![_a]);
        Assert.Equal([new EntryBendDto(_a, 5, 5)], read.EntryBends);

        // Only the bend given: the cron is kept.
        await _workflows.UpdateAsync(w, Update([_a], [new(_a, 6, 6)]) with { EntryCrons = null }, Ct);
        read = await _workflows.GetByIdAsync(w, Ct);
        Assert.Equal("*/10 * * * * *", read.EntryCrons![_a]);
        Assert.Equal([new EntryBendDto(_a, 6, 6)], read.EntryBends);

        // Only the cron given: the bend is kept.
        await _workflows.UpdateAsync(w, Update([_a], null) with { EntryCrons = new() { [_a] = "*/30 * * * * *" } }, Ct);
        read = await _workflows.GetByIdAsync(w, Ct);
        Assert.Equal("*/30 * * * * *", read.EntryCrons![_a]);
        Assert.Equal([new EntryBendDto(_a, 6, 6)], read.EntryBends);
    }

    [Fact]
    public async Task AnArrowBentTwiceIsRefused()
    {
        var ex = await Assert.ThrowsAsync<ValidationException>(() =>
            _workflows.CreateAsync(Create([_a], [new(_a, 1, 1), new(_a, 2, 2)]), Ct));
        Assert.Contains(ex.Errors, e => e.ErrorMessage == "EntryBends must name each entry step at most once.");
    }

    [Fact]
    public async Task ABendThatIsNotANumberIsRefused()
    {
        var ex = await Assert.ThrowsAsync<ValidationException>(() =>
            _workflows.CreateAsync(Create([_a], [new(_a, 1, double.NaN)]), Ct));
        Assert.Contains(ex.Errors, e => e.ErrorMessage == "EntryBends must carry finite numbers.");
    }

    [Fact]
    public async Task AnUpdateWithANonFiniteBendIsRefused()
    {
        var w = (await _workflows.CreateAsync(Create([_a], null), Ct)).Id;

        await Assert.ThrowsAsync<ValidationException>(() =>
            _workflows.UpdateAsync(w, Update([_a], [new(_a, double.PositiveInfinity, 0)]), Ct));
    }

    private static WorkflowCreateDto Create(List<Guid> entries, List<EntryBendDto>? bends) =>
        new("w", "1.0.0", null, entries, null, null, EntryBends: bends);

    private static WorkflowUpdateDto Update(List<Guid> entries, List<EntryBendDto>? bends) =>
        new("w", "1.0.0", null, entries, null, null, EntryBends: bends);
}
