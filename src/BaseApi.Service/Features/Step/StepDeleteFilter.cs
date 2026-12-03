using Microsoft.AspNetCore.Http;
using Microsoft.AspNetCore.Mvc.Filters;
using Microsoft.AspNetCore.Mvc.Infrastructure;

namespace BaseApi.Service.Features.Step;

/// <summary>
/// The CRUD <c>DELETE /steps/{id}</c>: once the action answered a success (the row is deleted and committed), the step's
/// name key goes too (see <see cref="L2StepNames"/>). A refused or failed delete leaves it.
/// </summary>
internal sealed class StepDeleteFilter(L2StepNames names) : IAsyncActionFilter
{
    public async Task OnActionExecutionAsync(ActionExecutingContext context, ActionExecutionDelegate next)
    {
        var executed = await next();

        if (HttpMethods.IsDelete(context.HttpContext.Request.Method)
            && context.ActionArguments.TryGetValue("id", out var value) && value is Guid id
            && executed.Exception is null
            && executed.Result is IStatusCodeActionResult { StatusCode: >= 200 and < 300 })
        {
            await names.ForgetAsync([id]);
        }
    }
}
