using BaseApi.Service.Features.Orchestration;
using BaseApi.Service.Features.Workflow.Delete;
using BaseApi.Tests.Support;
using Messaging.Contracts.Projections;
using Microsoft.AspNetCore.Http;
using Microsoft.AspNetCore.Mvc;
using Microsoft.AspNetCore.Mvc.Abstractions;
using Microsoft.AspNetCore.Mvc.Filters;
using Microsoft.AspNetCore.Routing;
using StackExchange.Redis;
using Xunit;

namespace BaseApi.Tests.Orchestration;

/// <summary>
/// The CRUD <c>DELETE /workflows/{id}</c> is refused while a start of the workflow holds the starting marker: deleted
/// during the start's cache upload, the start message would put it live with no row behind it.
/// </summary>
public sealed class WorkflowDeleteGuardFilterTests
{
    private readonly InMemoryL2 _l2 = new();
    private readonly Guid _workflow = Guid.NewGuid();

    private static CancellationToken Ct => TestContext.Current.CancellationToken;

    private RedisWorkflowRunGuard Guard() => new(_l2.Multiplexer);

    /// <summary>
    /// Runs the filter over a DELETE of the workflow; true when the action ran. The action answers 204 (the row was
    /// deleted) unless <paramref name="failure"/> is given, which it throws as the service's exception would surface.
    /// </summary>
    private async Task<bool> DeleteAsync(Exception? failure = null)
    {
        var http = new DefaultHttpContext();
        http.Request.Method = HttpMethods.Delete;
        var action = new ActionContext(http, new RouteData(), new ActionDescriptor());
        var context = new ActionExecutingContext(action, [], new Dictionary<string, object?> { ["id"] = _workflow }, new object());
        var ran = false;
        await new WorkflowDeleteGuardFilter(Guard()).OnActionExecutionAsync(context, () =>
        {
            ran = true;
            var executed = new ActionExecutedContext(action, [], new object());
            if (failure is null) executed.Result = new NoContentResult();
            else executed.Exception = failure;
            return Task.FromResult(executed);
        });
        return ran;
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
    public async Task ADeleteThatRanRemovesWhatTheWorkflowProjectedAndLeavesItsTombstone()
    {
        await SeedProjectionAsync();

        Assert.True(await DeleteAsync());

        Assert.False(_l2.HasHash(L2ProjectionKeys.Workflow(_workflow)));
        Assert.Equal([RedisWorkflowRunGuard.Deleted(_workflow)], KeysOfTheWorkflow());
        Assert.True(await Guard().IsDeletingAsync(_workflow, Ct));
        Assert.False(await Guard().IsDeletionRunningAsync(_workflow, Ct));
    }

    [Fact]
    public async Task ADeleteThatFailedLeavesTheProjectionAndReleasesTheMarker()
    {
        await SeedProjectionAsync();

        Assert.True(await DeleteAsync(new InvalidOperationException("the row could not be deleted")));

        Assert.True(_l2.HasHash(L2ProjectionKeys.Workflow(_workflow)));
        Assert.Equal("Acme", _l2.Value(L2ProjectionKeys.CacheEntry(_workflow, "artists", "acme")));
        Assert.False(await Guard().IsDeletingAsync(_workflow, Ct));
    }

    [Fact]
    public async Task ARefusedDeleteReleasesTheMarker()
    {
        await _l2.Db.SetAddAsync(L2ProjectionKeys.Live(), _workflow.ToString("D"));

        var ex = await Assert.ThrowsAsync<OrchestrationValidationException>(() => DeleteAsync());

        Assert.Equal("workflowRunning", ex.Gate);
        Assert.False(await Guard().IsDeletingAsync(_workflow, Ct));
    }

    [Fact]
    public async Task WhileTheDeleteRunsAStartIsRefused()
    {
        var seen = false;
        var http = new DefaultHttpContext();
        http.Request.Method = HttpMethods.Delete;
        var action = new ActionContext(http, new RouteData(), new ActionDescriptor());
        var context = new ActionExecutingContext(action, [], new Dictionary<string, object?> { ["id"] = _workflow }, new object());

        await new WorkflowDeleteGuardFilter(Guard()).OnActionExecutionAsync(context, async () =>
        {
            seen = await Guard().IsDeletionRunningAsync(_workflow, Ct);
            return new ActionExecutedContext(action, [], new object()) { Result = new NoContentResult() };
        });

        Assert.True(seen);
    }

    [Fact]
    public async Task ADeleteWhileTheWorkflowIsBeingStartedIsRefused()
    {
        Assert.True(await Guard().TryBeginStartAsync(_workflow, Ct));

        var ex = await Assert.ThrowsAsync<OrchestrationValidationException>(() => DeleteAsync());

        Assert.Equal("workflowRunning", ex.Gate);
        Assert.Equal($"Workflow '{_workflow}' is being started already.", ex.Message);
    }

    [Fact]
    public async Task ADeleteAfterTheStartReleasedTheMarkerRuns()
    {
        Assert.True(await Guard().TryBeginStartAsync(_workflow, Ct));
        await Guard().EndStartAsync(_workflow, Ct);

        Assert.True(await DeleteAsync());
    }
}
