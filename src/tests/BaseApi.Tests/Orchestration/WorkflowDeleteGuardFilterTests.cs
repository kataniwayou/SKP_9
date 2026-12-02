using BaseApi.Service.Features.Orchestration;
using BaseApi.Service.Features.Workflow.Delete;
using BaseApi.Tests.Support;
using Microsoft.AspNetCore.Http;
using Microsoft.AspNetCore.Mvc;
using Microsoft.AspNetCore.Mvc.Abstractions;
using Microsoft.AspNetCore.Mvc.Filters;
using Microsoft.AspNetCore.Routing;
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

    /// <summary>Runs the filter over a DELETE of the workflow; true when the action ran.</summary>
    private async Task<bool> DeleteAsync()
    {
        var http = new DefaultHttpContext();
        http.Request.Method = HttpMethods.Delete;
        var action = new ActionContext(http, new RouteData(), new ActionDescriptor());
        var context = new ActionExecutingContext(action, [], new Dictionary<string, object?> { ["id"] = _workflow }, new object());
        var ran = false;
        await new WorkflowDeleteGuardFilter(Guard()).OnActionExecutionAsync(context, () =>
        {
            ran = true;
            return Task.FromResult(new ActionExecutedContext(action, [], new object()));
        });
        return ran;
    }

    [Fact]
    public async Task ADeleteWhileTheWorkflowIsBeingStartedIsRefused()
    {
        Assert.True(await Guard().TryBeginStartAsync(_workflow, Ct));

        var ex = await Assert.ThrowsAsync<OrchestrationValidationException>(DeleteAsync);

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
