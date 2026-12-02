using BaseApi.Core.Mapping;
using BaseApi.Core.Persistence.Repositories;
using BaseApi.Core.Services;
using BaseApi.Service;
using BaseApi.Service.Features.Molecule;
using BaseApi.Service.Features.Orchestration;
using BaseApi.Service.Features.Workflow;
using BaseApi.Service.Features.Workflow.Delete;
using BaseApi.Tests.Support;
using FluentValidation;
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
