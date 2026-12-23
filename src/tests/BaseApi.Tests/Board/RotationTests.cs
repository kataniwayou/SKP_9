using BaseApi.Core.Persistence.Repositories;
using BaseApi.Service;
using BaseApi.Service.Features.Cache;
using BaseApi.Service.Features.Step;
using BaseApi.Service.Features.Workflow;
using BaseApi.Tests.Support;
using FluentValidation;
using Messaging.Transport;
using Microsoft.EntityFrameworkCore;
using NSubstitute;
using Xunit;

namespace BaseApi.Tests.Board;

/// <summary>
/// Steps, workflows and caches carry an optional card turn (Rotation: 0, 90, 180 or 270, clockwise). A create stores
/// it, an update that carries one turns the card, and an update that carries none keeps the stored one — so a caller
/// that does not know turns (a chat tool, an older client) never straightens a card. A create without one reads null.
/// Any other value is refused and nothing changes.
/// </summary>
public sealed class RotationTests : IAsyncLifetime
{
    private AppDbContext _db = null!;
    private StepService _steps = null!;
    private CacheService _caches = null!;
    private WorkflowService _workflows = null!;
    private readonly Guid _entry = Guid.NewGuid(), _processor = Guid.NewGuid();
    private static CancellationToken Ct => TestContext.Current.CancellationToken;

    public ValueTask InitializeAsync()
    {
        _db = new AppDbContext(new DbContextOptionsBuilder<AppDbContext>()
            .UseInMemoryDatabase($"rotations-{Guid.NewGuid():N}").Options);
        _steps = new StepService(new StepCreateDtoValidator(), new StepUpdateDtoValidator(),
            new StepEntityMapper(), new Repository<StepEntity>(_db), _db);
        _caches = CacheServiceFactory.Create(_db, Substitute.For<IQueueSender>());
        _workflows = new WorkflowService(new WorkflowCreateDtoValidator(), new WorkflowUpdateDtoValidator(),
            new WorkflowEntityMapper(), new Repository<WorkflowEntity>(_db), _db);
        return ValueTask.CompletedTask;
    }

    public async ValueTask DisposeAsync() => await _db.DisposeAsync();

    public static TheoryData<int> Refused => new() { 45, -90, 360, 1, 271 };

    // ---- steps ----

    [Fact]
    public async Task AStepKeepsTheTurnItWasCreatedWith()
    {
        var created = await _steps.CreateAsync(StepCreate(90), Ct);

        Assert.Equal(90, created.Rotation);
        Assert.Equal(90, (await _steps.GetByIdAsync(created.Id, Ct)).Rotation);
    }

    [Fact]
    public async Task AStepUpdateWithoutATurnKeepsIt()
    {
        var id = (await _steps.CreateAsync(StepCreate(90), Ct)).Id;

        await _steps.UpdateAsync(id, StepUpdate(null), Ct);

        Assert.Equal(90, (await _steps.GetByIdAsync(id, Ct)).Rotation);
    }

    [Fact]
    public async Task AStepUpdateWithATurnSetsIt()
    {
        var id = (await _steps.CreateAsync(StepCreate(90), Ct)).Id;

        await _steps.UpdateAsync(id, StepUpdate(270), Ct);
        Assert.Equal(270, (await _steps.GetByIdAsync(id, Ct)).Rotation);

        await _steps.UpdateAsync(id, StepUpdate(0), Ct);
        Assert.Equal(0, (await _steps.GetByIdAsync(id, Ct)).Rotation);
    }

    [Fact]
    public async Task AStepNeverTurnedReadsNull()
    {
        var created = await _steps.CreateAsync(StepCreate(null), Ct);

        Assert.Null((await _steps.GetByIdAsync(created.Id, Ct)).Rotation);
    }

    [Theory]
    [MemberData(nameof(Refused))]
    public async Task AStepTurnOffTheQuarterIsRefusedAndNothingChanges(int bad)
    {
        await Assert.ThrowsAsync<ValidationException>(() => _steps.CreateAsync(StepCreate(bad), Ct));
        Assert.Empty(await _db.Set<StepEntity>().ToListAsync(Ct));

        var id = (await _steps.CreateAsync(StepCreate(180), Ct)).Id;
        await Assert.ThrowsAsync<ValidationException>(() => _steps.UpdateAsync(id, StepUpdate(bad), Ct));
        Assert.Equal(180, (await _steps.GetByIdAsync(id, Ct)).Rotation);
    }

    // ---- workflows ----

    [Fact]
    public async Task AWorkflowKeepsTheTurnItWasCreatedWith()
    {
        var created = await _workflows.CreateAsync(WorkflowCreate(90), Ct);

        Assert.Equal(90, created.Rotation);
        Assert.Equal(90, (await _workflows.GetByIdAsync(created.Id, Ct)).Rotation);
    }

    [Fact]
    public async Task AWorkflowUpdateWithoutATurnKeepsIt()
    {
        var id = (await _workflows.CreateAsync(WorkflowCreate(90), Ct)).Id;

        await _workflows.UpdateAsync(id, WorkflowUpdate(null), Ct);

        Assert.Equal(90, (await _workflows.GetByIdAsync(id, Ct)).Rotation);
    }

    [Fact]
    public async Task AWorkflowUpdateWithATurnSetsIt()
    {
        var id = (await _workflows.CreateAsync(WorkflowCreate(90), Ct)).Id;

        await _workflows.UpdateAsync(id, WorkflowUpdate(270), Ct);

        Assert.Equal(270, (await _workflows.GetByIdAsync(id, Ct)).Rotation);
    }

    [Fact]
    public async Task AWorkflowNeverTurnedReadsNull()
    {
        var created = await _workflows.CreateAsync(WorkflowCreate(null), Ct);

        Assert.Null((await _workflows.GetByIdAsync(created.Id, Ct)).Rotation);
    }

    [Theory]
    [MemberData(nameof(Refused))]
    public async Task AWorkflowTurnOffTheQuarterIsRefusedAndNothingChanges(int bad)
    {
        await Assert.ThrowsAsync<ValidationException>(() => _workflows.CreateAsync(WorkflowCreate(bad), Ct));
        Assert.Empty(await _db.Set<WorkflowEntity>().ToListAsync(Ct));

        var id = (await _workflows.CreateAsync(WorkflowCreate(180), Ct)).Id;
        await Assert.ThrowsAsync<ValidationException>(() => _workflows.UpdateAsync(id, WorkflowUpdate(bad), Ct));
        Assert.Equal(180, (await _workflows.GetByIdAsync(id, Ct)).Rotation);
    }

    [Fact]
    public async Task AWorkflowTurnLeavesItsBendsAndLocationAlone()
    {
        var cache = Guid.NewGuid();
        var id = (await _workflows.CreateAsync(WorkflowCreate(null) with
        {
            CacheIds = [cache], CacheBends = [new(cache, 5, 6)], BoardX = 10, BoardY = 20,
        }, Ct)).Id;

        await _workflows.UpdateAsync(id, WorkflowUpdate(90) with { CacheIds = [cache] }, Ct);

        var read = await _workflows.GetByIdAsync(id, Ct);
        Assert.Equal(90, read.Rotation);
        Assert.Equal((10.0, 20.0), (read.BoardX, read.BoardY));
        Assert.Equal([new CacheBendDto(cache, 5, 6)], read.CacheBends);
    }

    // ---- caches ----

    [Fact]
    public async Task ACacheKeepsTheTurnItWasCreatedWith()
    {
        var created = await _caches.CreateAsync(CacheCreate(90), Ct);

        Assert.Equal(90, created.Rotation);
        Assert.Equal(90, (await _caches.GetByIdAsync(created.Id, Ct)).Rotation);
    }

    [Fact]
    public async Task ACacheUpdateWithoutATurnKeepsIt()
    {
        var id = (await _caches.CreateAsync(CacheCreate(90), Ct)).Id;

        await _caches.UpdateAsync(id, CacheUpdate(null), Ct);

        Assert.Equal(90, (await _caches.GetByIdAsync(id, Ct)).Rotation);
    }

    [Fact]
    public async Task ACacheUpdateWithATurnSetsIt()
    {
        var id = (await _caches.CreateAsync(CacheCreate(90), Ct)).Id;

        await _caches.UpdateAsync(id, CacheUpdate(270), Ct);

        Assert.Equal(270, (await _caches.GetByIdAsync(id, Ct)).Rotation);
    }

    [Fact]
    public async Task ACacheNeverTurnedReadsNull()
    {
        var created = await _caches.CreateAsync(CacheCreate(null), Ct);

        Assert.Null((await _caches.GetByIdAsync(created.Id, Ct)).Rotation);
    }

    [Theory]
    [MemberData(nameof(Refused))]
    public async Task ACacheTurnOffTheQuarterIsRefusedAndNothingChanges(int bad)
    {
        await Assert.ThrowsAsync<ValidationException>(() => _caches.CreateAsync(CacheCreate(bad), Ct));
        Assert.Empty(await _db.Set<CacheEntity>().ToListAsync(Ct));

        var id = (await _caches.CreateAsync(CacheCreate(180), Ct)).Id;
        await Assert.ThrowsAsync<ValidationException>(() => _caches.UpdateAsync(id, CacheUpdate(bad), Ct));
        Assert.Equal(180, (await _caches.GetByIdAsync(id, Ct)).Rotation);
    }

    // ---- validators alone ----

    [Theory]
    [InlineData(null, true)]
    [InlineData(0, true)]
    [InlineData(90, true)]
    [InlineData(180, true)]
    [InlineData(270, true)]
    [InlineData(45, false)]
    [InlineData(-90, false)]
    [InlineData(360, false)]
    public void EveryValidatorAcceptsOnlyQuarterTurns(int? rotation, bool valid)
    {
        Assert.Equal(valid, new StepCreateDtoValidator().Validate(StepCreate(rotation)).IsValid);
        Assert.Equal(valid, new StepUpdateDtoValidator().Validate(StepUpdate(rotation)).IsValid);
        Assert.Equal(valid, new WorkflowCreateDtoValidator().Validate(WorkflowCreate(rotation)).IsValid);
        Assert.Equal(valid, new WorkflowUpdateDtoValidator().Validate(WorkflowUpdate(rotation)).IsValid);
        Assert.Equal(valid, new CacheCreateDtoValidator().Validate(CacheCreate(rotation)).IsValid);
        Assert.Equal(valid, new CacheUpdateDtoValidator().Validate(CacheUpdate(rotation)).IsValid);
    }

    [Fact]
    public void ARefusedTurnNamesRotation()
    {
        var result = new StepCreateDtoValidator().Validate(StepCreate(45));

        var error = Assert.Single(result.Errors);
        Assert.Equal("Rotation must be 0, 90, 180 or 270.", error.ErrorMessage);
    }

    private StepCreateDto StepCreate(int? rotation) =>
        new("s", "1.0.0", null, _processor, null, StepEntryCondition.Always, Rotation: rotation);

    private StepUpdateDto StepUpdate(int? rotation) =>
        new("s", "1.0.0", null, _processor, null, StepEntryCondition.Always, Rotation: rotation);

    private WorkflowCreateDto WorkflowCreate(int? rotation) =>
        new("w", "1.0.0", null, [_entry], null, null, Rotation: rotation);

    private WorkflowUpdateDto WorkflowUpdate(int? rotation) =>
        new("w", "1.0.0", null, [_entry], null, null, Rotation: rotation);

    private static CacheCreateDto CacheCreate(int? rotation) =>
        new("c", "1.0.0", null, "sk-c", Rotation: rotation);

    private static CacheUpdateDto CacheUpdate(int? rotation) =>
        new("c", "1.0.0", null, "sk-c", Rotation: rotation);
}
