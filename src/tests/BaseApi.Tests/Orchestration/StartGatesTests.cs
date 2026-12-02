using BaseApi.Service.Features.Cache;
using BaseApi.Service.Features.Orchestration;
using BaseApi.Service.Features.Orchestration.Validation;
using BaseApi.Service.Features.Workflow;
using BaseApi.Service.Features.Workflow.Delete;
using BaseApi.Tests.Support;
using Microsoft.Extensions.Logging.Abstractions;
using Xunit;

namespace BaseApi.Tests.Orchestration;

/// <summary>The gates of the start that uploads caches (2026-12-02): missingCache, cacheUpload, the start-side workflowRunning, and the starting marker.</summary>
public sealed class StartGatesTests
{
    private static readonly DateTime T = new(2026, 12, 2, 12, 0, 0, DateTimeKind.Utc);

    private static (WorkflowGraphSnapshot Snapshot, Guid Workflow) Snapshot(Guid[]? bound, params Guid[] existing)
    {
        var s = new WorkflowGraphSnapshot(NullLogger<WorkflowGraphSnapshot>.Instance);
        var wf = Guid.NewGuid();
        s.Workflows[wf] = new WorkflowReadDto(wf, "wf", "1.0.0", null, [], [], bound?.ToList(), T, T, null, null);
        foreach (var c in existing)
        {
            s.Caches[c] = new CacheReadDto(c, "c", "1.0.0", null, "root", 1, T, T, null, null);
        }

        return (s, wf);
    }

    [Fact]
    public void MissingCacheListsEveryMissingId()
    {
        Guid c1 = Guid.NewGuid(), c2 = Guid.NewGuid(), c3 = Guid.NewGuid();
        var (s, wf) = Snapshot([c1, c2, c3], c2);

        var ex = Assert.Single(new MissingCacheValidator().Collect(s, wf));

        Assert.Equal("missingCache", ex.Gate);
        Assert.Equal([c1, c3], ((MissingCacheOffending)ex.Offending).cacheIds);
        Assert.Contains(c1.ToString(), ex.Message);
        Assert.Contains(c3.ToString(), ex.Message);
        Assert.Contains("2 caches that do not exist", ex.Message);
        Assert.Same(ex.GetType(), Assert.Throws<OrchestrationValidationException>(() => new MissingCacheValidator().Validate(s, wf)).GetType());
    }

    [Fact]
    public void MissingCacheIsSilentWhenAllExist()
    {
        Guid c1 = Guid.NewGuid(), c2 = Guid.NewGuid();
        var (s, wf) = Snapshot([c1, c2], c1, c2);

        Assert.Empty(new MissingCacheValidator().Collect(s, wf));
        new MissingCacheValidator().Validate(s, wf);
    }

    [Fact]
    public void MissingCacheIsSilentWhenNoneBound()
    {
        var (s, wf) = Snapshot(null);

        Assert.Empty(new MissingCacheValidator().Collect(s, wf));
    }

    [Fact]
    public void MissingCacheDetailSaysOneForOne()
    {
        var c = Guid.NewGuid();
        var (s, wf) = Snapshot([c]);

        var ex = Assert.Single(new MissingCacheValidator().Collect(s, wf));

        Assert.Contains("1 cache that does not exist", ex.Message);
    }

    [Fact]
    public void CacheUploadDetailCountsFailedOfTotal()
    {
        var w = Guid.NewGuid();
        static CacheUploadFailure F(string root) => new(Guid.NewGuid(), root, 10, 4, CacheUploadReasons.CountMismatch);

        var ex = OrchestrationValidationException.CacheUpload(w, 3, [F("blocked-ips"), F("geo-map")]);

        Assert.Equal("cacheUpload", ex.Gate);
        Assert.Equal("Caches were not uploaded to L2", ex.Title);
        Assert.Equal($"2 of 3 caches of workflow '{w}' were not uploaded to L2: 'blocked-ips', 'geo-map'.", ex.Message);
        Assert.Equal(2, ((CacheUploadOffending)ex.Offending).caches.Count);
    }

    [Fact]
    public void TheStartSideRunningGateSaysWhichCase()
    {
        var w = Guid.NewGuid();

        var running = OrchestrationValidationException.WorkflowRunningOnStart(w, starting: false);
        var starting = OrchestrationValidationException.WorkflowRunningOnStart(w, starting: true);

        Assert.Equal("workflowRunning", running.Gate);
        Assert.Equal($"Workflow '{w}' is running: stop it first, then start it again.", running.Message);
        Assert.Equal($"Workflow '{w}' is being started already.", starting.Message);
        Assert.Equal(w, ((WorkflowOffending)starting.Offending).workflowId);
    }

    [Fact]
    public async Task StartingMarkerIsTakenOnceAndReleased()
    {
        var l2 = new InMemoryL2();
        var guard = new RedisWorkflowRunGuard(l2.Multiplexer);
        var id = Guid.NewGuid();
        var ct = TestContext.Current.CancellationToken;

        Assert.True(await guard.TryBeginStartAsync(id, ct));
        Assert.False(await guard.TryBeginStartAsync(id, ct));
        Assert.Equal(TimeSpan.FromMinutes(5), l2.Ttl($"skp:starting:{id:D}"));

        await guard.EndStartAsync(id, ct);

        Assert.True(await guard.TryBeginStartAsync(id, ct));
    }
}
