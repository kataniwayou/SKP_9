using BaseApi.Service.Features.Orchestration;
using Microsoft.AspNetCore.Http;
using Microsoft.AspNetCore.Mvc.Filters;
using Microsoft.AspNetCore.Mvc.Infrastructure;

namespace BaseApi.Service.Features.Workflow.Delete;

/// <summary>
/// The plain CRUD <c>DELETE /workflows/{id}</c>, refused (422) while the workflow runs or its deletion runs
/// (2026-10-10): deleted while running, its running copy could never be stopped by an id that is gone. A filter, because
/// the CRUD verb is inherited from the base controller. Its steps and assignments stay.
/// <para>
/// <b>It also holds the deletion marker and clears what the workflow projected (2026-12-03).</b> The marker is taken
/// before the live check, as the removed <c>WorkflowDeleter</c> took it, so a start cannot slip in between the check and
/// the delete. Once the action answered a success, <see cref="IWorkflowRunGuard.EndDeleteAsync"/> sets the tombstone and
/// deletes the workflow's L2 keys (its hash and its cache dictionaries); on a refusal or a failure it only releases the
/// marker, leaving L2 as it was.
/// </para>
/// </summary>
internal sealed class WorkflowDeleteGuardFilter : IAsyncActionFilter
{
    private readonly IWorkflowRunGuard _guard;

    public WorkflowDeleteGuardFilter(IWorkflowRunGuard guard) => _guard = guard;

    public async Task OnActionExecutionAsync(ActionExecutingContext context, ActionExecutionDelegate next)
    {
        if (!HttpMethods.IsDelete(context.HttpContext.Request.Method)
            || !context.ActionArguments.TryGetValue("id", out var value) || value is not Guid id)
        {
            await next();
            return;
        }

        var ct = context.HttpContext.RequestAborted;
        // a deletion running now (an id already deleted is simply not found); read before this one takes the marker
        if (await _guard.IsDeletionRunningAsync(id, ct)) throw OrchestrationValidationException.WorkflowDeleting(id, "deleted again");

        await _guard.BeginDeleteAsync(id, ct);
        var deleted = false;
        try
        {
            if (await _guard.IsLiveAsync(id, ct)) throw OrchestrationValidationException.WorkflowRunning(id);
            // a start uploading its caches now: deleted under it, it would go live with no row behind it
            if (await _guard.IsStartingAsync(id, ct)) throw OrchestrationValidationException.WorkflowRunningOnStart(id, starting: true);

            var executed = await next();
            deleted = executed.Exception is null
                      && executed.Result is IStatusCodeActionResult { StatusCode: >= 200 and < 300 };
        }
        finally
        {
            // not the request's token: an aborted request must still release the marker (and clear a committed delete)
            await _guard.EndDeleteAsync(id, deleted, [], CancellationToken.None);
        }
    }
}
