using BaseApi.Service.Features.Step;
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
/// The CRUD <c>DELETE /steps/{id}</c> drops the step's name key (<c>skp:step:{id}</c>) once the row is gone: nothing
/// else ever would, since only a start of a workflow that still records the step clears it.
/// </summary>
public sealed class StepDeleteFilterTests
{
    private readonly InMemoryL2 _l2 = new();
    private readonly Guid _step = Guid.NewGuid();
    private readonly Guid _other = Guid.NewGuid();

    private async Task SeedNamesAsync()
    {
        await _l2.Db.HashSetAsync(L2ProjectionKeys.StepEntity(_step), [new HashEntry("name", "deleted step")]);
        await _l2.Db.HashSetAsync(L2ProjectionKeys.StepEntity(_other), [new HashEntry("name", "other step")]);
    }

    /// <summary>Runs the filter over a DELETE of the step; the action answers 204 unless <paramref name="failure"/> is given.</summary>
    private async Task DeleteAsync(Exception? failure = null)
    {
        var http = new DefaultHttpContext();
        http.Request.Method = HttpMethods.Delete;
        var action = new ActionContext(http, new RouteData(), new ActionDescriptor());
        var context = new ActionExecutingContext(action, [], new Dictionary<string, object?> { ["id"] = _step }, new object());
        await new StepDeleteFilter(new L2StepNames(_l2.Multiplexer)).OnActionExecutionAsync(context, () =>
        {
            var executed = new ActionExecutedContext(action, [], new object());
            if (failure is null) executed.Result = new NoContentResult();
            else executed.Exception = failure;
            return Task.FromResult(executed);
        });
    }

    [Fact]
    public async Task ADeletedStepLosesItsNameKeyAndNoOtherStepDoes()
    {
        await SeedNamesAsync();

        await DeleteAsync();

        Assert.False(_l2.HasHash(L2ProjectionKeys.StepEntity(_step)));
        Assert.True(_l2.HasHash(L2ProjectionKeys.StepEntity(_other)));
    }

    [Fact]
    public async Task AStepDeleteThatFailedKeepsItsNameKey()
    {
        await SeedNamesAsync();

        await DeleteAsync(new InvalidOperationException("still referenced"));

        Assert.True(_l2.HasHash(L2ProjectionKeys.StepEntity(_step)));
    }
}
