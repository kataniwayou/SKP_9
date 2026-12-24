using BaseApi.Core.Persistence.Repositories;
using BaseApi.Service;
using BaseApi.Service.Features.Step;
using BaseApi.Service.Features.Workflow;
using FluentValidation;
using Microsoft.EntityFrameworkCore;
using Xunit;

namespace BaseApi.Tests.Board;

/// <summary>
/// A line's connection points (Acto) live on its link row, by the same rules as bends: a write with a point list sets
/// the whole set; a write without it keeps the stored points of the lines that stay; a point naming a missing line is
/// dropped; a line is named at most once. A card side is 0-3, a point of a workflow's circle 0-11.
/// </summary>
public sealed class PointTests : IAsyncLifetime
{
    private AppDbContext _db = null!;
    private StepService _steps = null!;
    private WorkflowService _workflows = null!;
    private Guid _b;
    private readonly Guid _c = Guid.NewGuid();
    private static CancellationToken Ct => TestContext.Current.CancellationToken;

    public async ValueTask InitializeAsync()
    {
        _db = new AppDbContext(new DbContextOptionsBuilder<AppDbContext>()
            .UseInMemoryDatabase($"points-{Guid.NewGuid():N}").Options);
        _steps = new StepService(new StepCreateDtoValidator(), new StepUpdateDtoValidator(),
            new StepEntityMapper(), new Repository<StepEntity>(_db), _db);
        _workflows = new WorkflowService(new WorkflowCreateDtoValidator(), new WorkflowUpdateDtoValidator(),
            new WorkflowEntityMapper(), new Repository<WorkflowEntity>(_db), _db);
        _b = (await _steps.CreateAsync(StepCreate("b", null, null), Ct)).Id;
    }

    public async ValueTask DisposeAsync() => await _db.DisposeAsync();

    [Fact]
    public async Task ACreateStoresThePointsItCarries()
    {
        var a = await _steps.CreateAsync(StepCreate("a", [_b], [new(_b, 1, 3)]), Ct);

        Assert.Equal([new WirePointDto(_b, 1, 3)], (await _steps.GetByIdAsync(a.Id, Ct)).WirePoints);
    }

    [Fact]
    public async Task AnUpdateWithoutPointsKeepsThem()
    {
        var a = (await _steps.CreateAsync(StepCreate("a", [_b], [new(_b, 1, 3)]), Ct)).Id;

        await _steps.UpdateAsync(a, StepUpdate([_b], null), Ct);

        Assert.Equal([new WirePointDto(_b, 1, 3)], (await _steps.GetByIdAsync(a, Ct)).WirePoints);
    }

    [Fact]
    public async Task AListIsTheWholeSet()
    {
        var a = (await _steps.CreateAsync(StepCreate("a", [_b], [new(_b, 1, 3)]), Ct)).Id;

        await _steps.UpdateAsync(a, StepUpdate([_b], []), Ct);

        Assert.Empty((await _steps.GetByIdAsync(a, Ct)).WirePoints!);
    }

    [Fact]
    public async Task APointForAMissingWireIsDropped()
    {
        var a = await _steps.CreateAsync(StepCreate("a", [_b], [new(Guid.NewGuid(), 0, 2)]), Ct);

        Assert.Empty((await _steps.GetByIdAsync(a.Id, Ct)).WirePoints!);
    }

    [Fact]
    public async Task ASideOutOfRangeIsRefused()
    {
        await Assert.ThrowsAsync<ValidationException>(() =>
            _steps.CreateAsync(StepCreate("a", [_b], [new(_b, 4, 2)]), Ct));
    }

    [Fact]
    public async Task EachLineAtMostOnce()
    {
        var ex = await Assert.ThrowsAsync<ValidationException>(() =>
            _steps.CreateAsync(StepCreate("a", [_b], [new(_b, 0, 1), new(_b, 2, 3)]), Ct));
        Assert.Contains(ex.Errors, e => e.ErrorMessage == "WirePoints must name each wire at most once.");
    }

    [Fact]
    public async Task EntryAndCachePointsRoundTrip()
    {
        var w = await _workflows.CreateAsync(
            new("w", "1.0.0", null, [_b], null, [_c], EntryPoints: [new(_b, 11, 3)], CachePoints: [new(_c, 9, 0)]), Ct);

        var read = await _workflows.GetByIdAsync(w.Id, Ct);
        Assert.Equal([new EntryPointDto(_b, 11, 3)], read.EntryPoints);
        Assert.Equal([new CachePointDto(_c, 9, 0)], read.CachePoints);

        await _workflows.UpdateAsync(w.Id, new("w", "1.0.0", null, [_b], null, [_c]), Ct);

        read = await _workflows.GetByIdAsync(w.Id, Ct);
        Assert.Equal([new EntryPointDto(_b, 11, 3)], read.EntryPoints);
        Assert.Equal([new CachePointDto(_c, 9, 0)], read.CachePoints);
    }

    [Fact]
    public async Task ACirclePointOutOfRangeIsRefused()
    {
        await Assert.ThrowsAsync<ValidationException>(() =>
            _workflows.CreateAsync(new("w", "1.0.0", null, [_b], null, [_c], EntryPoints: [new(_b, 12, 2)]), Ct));
        await Assert.ThrowsAsync<ValidationException>(() =>
            _workflows.CreateAsync(new("w", "1.0.0", null, [_b], null, [_c], CachePoints: [new(_c, 6, 4)]), Ct));
    }

    private static StepCreateDto StepCreate(string name, List<Guid>? next, List<WirePointDto>? points) =>
        new(name, "1.0.0", null, Guid.NewGuid(), next, StepEntryCondition.Always, WirePoints: points);

    private static StepUpdateDto StepUpdate(List<Guid>? next, List<WirePointDto>? points) =>
        new("a", "1.0.0", null, Guid.NewGuid(), next, StepEntryCondition.Always, WirePoints: points);
}
