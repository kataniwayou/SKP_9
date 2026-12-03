using BaseApi.Core.Mapping;
using BaseApi.Core.Persistence.Repositories;
using BaseApi.Core.Services;
using BaseApi.Service;
using BaseApi.Service.Features.Molecule;
using BaseApi.Service.Features.Orchestration;
using BaseApi.Service.Features.Processor;
using BaseApi.Service.Features.Step;
using BaseApi.Service.Features.Workflow;
using BaseApi.Service.Features.Workflow.Delete;
using BaseApi.Tests.Support;
using FluentValidation;
using Messaging.Contracts.Projections;
using StackExchange.Redis;
using Microsoft.AspNetCore.Diagnostics;
using Microsoft.AspNetCore.Http;
using Microsoft.AspNetCore.Mvc;
using Microsoft.EntityFrameworkCore;
using Microsoft.Extensions.DependencyInjection;
using Microsoft.Extensions.Options;
using NSubstitute;
using Xunit;

namespace BaseApi.Tests.Molecule;

/// <summary>
/// A <c>workflows</c> delete in <c>POST /model/apply</c> is refused (422) while a start of the workflow holds the
/// starting marker, as the CRUD DELETE is: deleted during the start's cache upload, the start message would put it
/// live with no row behind it.
/// </summary>
[Collection("Postgres")]
public sealed class ModelChangesWorkflowDeleteTests(PostgresFixture fixture) : IAsyncLifetime
{
    private readonly InMemoryL2 _l2 = new();
    private readonly Guid _workflow = Guid.NewGuid();
    private AppDbContext _db = null!;
    private ModelChangeRunner _runner = null!;
    private HttpContext _http = null!;

    private static CancellationToken Ct => TestContext.Current.CancellationToken;

    public async ValueTask InitializeAsync()
    {
        PostgresFixture.SkipUnlessEnabled();
        _db = fixture.NewContext();
        _db.Set<WorkflowEntity>().Add(new WorkflowEntity { Id = _workflow, Name = $"w{_workflow:N}", Version = "1.0.0" });
        await _db.SaveChangesAsync(Ct);
        _db.ChangeTracker.Clear();

        var services = new ServiceCollection();
        services.AddLogging();
        services.AddProblemDetails();
        services.AddSingleton<BaseService<WorkflowEntity, WorkflowCreateDto, WorkflowUpdateDto, WorkflowReadDto>>(
            new WorkflowService(
                Substitute.For<IValidator<WorkflowCreateDto>>(), Substitute.For<IValidator<WorkflowUpdateDto>>(),
                Substitute.For<IEntityMapper<WorkflowEntity, WorkflowCreateDto, WorkflowUpdateDto, WorkflowReadDto>>(),
                new Repository<WorkflowEntity>(_db), _db));
        services.AddSingleton<BaseService<StepEntity, StepCreateDto, StepUpdateDto, StepReadDto>>(
            new StepService(new StepCreateDtoValidator(), new StepUpdateDtoValidator(), new StepEntityMapper(), new Repository<StepEntity>(_db), _db));
        services.AddSingleton(new L2StepNames(_l2.Multiplexer));
        services.AddSingleton<IExceptionHandler, OrchestrationValidationExceptionHandler>();
        var provider = services.BuildServiceProvider();
        _http = new DefaultHttpContext { RequestServices = provider };

        _runner = new ModelChangeRunner(_db, provider, Guard(), provider.GetServices<IExceptionHandler>(), Options.Create(new JsonOptions()));
    }

    public async ValueTask DisposeAsync()
    {
        if (_db is not null) await _db.DisposeAsync();
    }

    private RedisWorkflowRunGuard Guard() => new(_l2.Multiplexer);

    private Task<ModelApplyResultDto> DeleteAsync()
        => _runner.ApplyAsync([new ModelChangeDto("delete", "workflows", _workflow, null)], _http, Ct);

    private Task<bool> RowExistsAsync()
        => _db.Set<WorkflowEntity>().AsNoTracking().AnyAsync(w => w.Id == _workflow, Ct);

    [Fact]
    public async Task ADeleteWhileTheWorkflowIsBeingStartedIsRefused()
    {
        Assert.True(await Guard().TryBeginStartAsync(_workflow, Ct));

        var result = await DeleteAsync();

        Assert.False(result.Applied);
        var change = Assert.Single(result.Results);
        Assert.False(change.Ok);
        Assert.Equal(StatusCodes.Status422UnprocessableEntity, change.Status);
        Assert.Contains($"Workflow '{_workflow}' is being started already.", change.Problem!.Value.GetRawText());
        Assert.True(await RowExistsAsync());
    }

    /// <summary>What a start of the workflow projected: its hash recording one cache root, that root's marker, key set and entry.</summary>
    private async Task SeedProjectionAsync()
    {
        await _l2.Db.HashSetAsync(L2ProjectionKeys.Workflow(_workflow), [new HashEntry(L2ProjectionKeys.RootsField, "[\"artists\"]")]);
        await _l2.Db.StringSetAsync(L2ProjectionKeys.Cache(_workflow, "artists"), "[]");
        await _l2.Db.SetAddAsync(L2ProjectionKeys.CacheKeySet(_workflow, "artists"), "acme");
        await _l2.Db.StringSetAsync(L2ProjectionKeys.CacheEntry(_workflow, "artists", "acme"), "Acme");
    }

    private IReadOnlyList<string> KeysOfTheWorkflow()
        => _l2.Keys().Where(k => k.Contains(_workflow.ToString("D"), StringComparison.Ordinal)).ToList();

    [Fact]
    public async Task AnAppliedDeleteRemovesWhatTheWorkflowProjectedAndLeavesItsTombstone()
    {
        await SeedProjectionAsync();

        var result = await DeleteAsync();

        Assert.True(result.Applied, string.Join("; ", result.Results.Select(r => r.Problem?.GetRawText())));
        Assert.False(_l2.HasHash(L2ProjectionKeys.Workflow(_workflow)));
        Assert.Equal([RedisWorkflowRunGuard.Deleted(_workflow)], KeysOfTheWorkflow());
        Assert.False(await Guard().IsDeletionRunningAsync(_workflow, Ct));
    }

    /// <summary>A step row (on a new processor) and the name key a start would have written for it.</summary>
    private async Task<Guid> SeedStepAsync()
    {
        var processor = Guid.NewGuid();
        var step = Guid.NewGuid();
        _db.Set<ProcessorEntity>().Add(new ProcessorEntity { Id = processor, Name = $"p{processor:N}", Version = "1.0.0", SourceHash = $"h{processor:N}" });
        _db.Set<StepEntity>().Add(new StepEntity { Id = step, Name = $"s{step:N}", Version = "1.0.0", ProcessorId = processor });
        await _db.SaveChangesAsync(Ct);
        _db.ChangeTracker.Clear();
        await _l2.Db.HashSetAsync(L2ProjectionKeys.StepEntity(step), [new HashEntry("name", "s")]);
        return step;
    }

    [Fact]
    public async Task AStepDeletedOnItsOwnLosesItsNameKey()
    {
        var step = await SeedStepAsync();

        var result = await _runner.ApplyAsync([new ModelChangeDto("delete", "steps", step, null)], _http, Ct);

        Assert.True(result.Applied, string.Join("; ", result.Results.Select(r => r.Problem?.GetRawText())));
        Assert.False(_l2.HasHash(L2ProjectionKeys.StepEntity(step)));
    }

    [Fact]
    public async Task AStepDeleteInASaveThatIsRolledBackKeepsItsNameKey()
    {
        var step = await SeedStepAsync();

        var result = await _runner.ApplyAsync(
            [new ModelChangeDto("delete", "steps", step, null), new ModelChangeDto("delete", "workflows", Guid.NewGuid(), null)], _http, Ct);

        Assert.False(result.Applied);
        Assert.True(_l2.HasHash(L2ProjectionKeys.StepEntity(step)));
    }

    [Fact]
    public async Task AStepDeletedInTheSameSaveLosesItsNameKey()
    {
        var step = await SeedStepAsync();

        var result = await _runner.ApplyAsync(
            [new ModelChangeDto("delete", "steps", step, null), new ModelChangeDto("delete", "workflows", _workflow, null)], _http, Ct);

        Assert.True(result.Applied, string.Join("; ", result.Results.Select(r => r.Problem?.GetRawText())));
        Assert.False(_l2.HasHash(L2ProjectionKeys.StepEntity(step)));
    }

    [Fact]
    public async Task ASaveThatIsRolledBackLeavesTheProjectionAndReleasesTheMarker()
    {
        await SeedProjectionAsync();

        // the second change fails (no such workflow), so the whole Save rolls back
        var result = await _runner.ApplyAsync(
            [new ModelChangeDto("delete", "workflows", _workflow, null), new ModelChangeDto("delete", "workflows", Guid.NewGuid(), null)], _http, Ct);

        Assert.False(result.Applied);
        Assert.True(await RowExistsAsync());
        Assert.True(_l2.HasHash(L2ProjectionKeys.Workflow(_workflow)));
        Assert.Equal("Acme", _l2.Value(L2ProjectionKeys.CacheEntry(_workflow, "artists", "acme")));
        Assert.False(await Guard().IsDeletingAsync(_workflow, Ct));
    }

    [Fact]
    public async Task ADryRunTouchesNothingInL2()
    {
        await SeedProjectionAsync();
        var before = _l2.Snapshot();

        var result = await _runner.DryRunAsync([new ModelChangeDto("delete", "workflows", _workflow, null)], _http, Ct);

        Assert.True(result.Ok);
        Assert.Equal(before, _l2.Snapshot());
    }

    [Fact]
    public async Task ADeleteAfterTheStartReleasedTheMarkerRuns()
    {
        Assert.True(await Guard().TryBeginStartAsync(_workflow, Ct));
        await Guard().EndStartAsync(_workflow, Ct);

        var result = await DeleteAsync();

        Assert.True(result.Applied, string.Join("; ", result.Results.Select(r => r.Problem?.GetRawText())));
        Assert.False(await RowExistsAsync());
    }
}
