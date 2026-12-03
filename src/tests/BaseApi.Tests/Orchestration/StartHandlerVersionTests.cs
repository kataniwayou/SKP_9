using System.Text.Json;
using BaseApi.Service;
using BaseApi.Service.Features.Cache;
using BaseApi.Service.Features.Orchestration.Messaging;
using BaseApi.Service.Features.Orchestration.Projection;
using BaseApi.Service.Features.Workflow;
using BaseApi.Service.Features.Workflow.Delete;
using BaseApi.Tests.Support;
using Messaging.Contracts;
using Messaging.Contracts.Projections;
using Messaging.Transport;
using Microsoft.AspNetCore.Http;
using Microsoft.EntityFrameworkCore;
using Microsoft.Extensions.Logging;
using Microsoft.Extensions.Logging.Abstractions;
using NSubstitute;
using StackExchange.Redis;
using Xunit;

namespace BaseApi.Tests.Orchestration;

/// <summary>
/// The start's HTTP request uploaded the caches and stamped each ref with its row's version; the queue
/// handler writes only the definition, catches up any cache whose version moved since the upload
/// (before the workflow goes live), and always releases the starting marker.
/// </summary>
[Collection("Postgres")]
public sealed class StartHandlerVersionTests(PostgresFixture fixture) : IAsyncLifetime
{
    private static readonly Guid S = Guid.Parse("22222222-2222-2222-2222-222222222222");
    private static readonly Guid P = Guid.Parse("33333333-3333-3333-3333-333333333333");

    private readonly InMemoryL2 _l2 = new();
    private readonly Guid _workflow = Guid.NewGuid();
    private AppDbContext _db = null!;

    private static CancellationToken Ct => TestContext.Current.CancellationToken;

    public async ValueTask InitializeAsync()
    {
        PostgresFixture.SkipUnlessEnabled();
        _db = fixture.NewContext();
        _db.Set<WorkflowEntity>().Add(new WorkflowEntity { Id = _workflow, Name = $"w{_workflow:N}", Version = "1.0.0" });
        await _db.SaveChangesAsync(Ct);
    }

    /// <summary>The workflow's row deleted, as a delete that slipped in during the upload would leave it.</summary>
    private async Task DeleteWorkflowRowAsync()
        => Assert.Equal(1, await _db.Set<WorkflowEntity>().Where(w => w.Id == _workflow).ExecuteDeleteAsync(Ct));

    public async ValueTask DisposeAsync()
    {
        if (_db is not null) await _db.DisposeAsync();
    }

    private CacheItemsStore Store() => new(_db, TimeProvider.System, new HttpContextAccessor());

    private L2ProjectionWriter Writer() => new(_l2.Multiplexer, FakeStepRows.Everything());

    private IWorkflowRunGuard Guard() => new RedisWorkflowRunGuard(_l2.Multiplexer);

    private async Task<CacheRefL1> CacheAsync(params string[] keys)
    {
        var id = Guid.NewGuid();
        var root = $"r{Guid.NewGuid():N}";
        _db.Set<CacheEntity>().Add(new CacheEntity { Id = id, Name = $"c{Guid.NewGuid():N}", Version = "1.0.0", Root = root });
        await _db.SaveChangesAsync(Ct);
        if (keys.Length > 0)
        {
            await Store().AppendAsync(id, keys.Select(k => new CacheItemDto(k, k.ToUpperInvariant())).ToList(), Ct);
        }

        return new CacheRefL1(id, root);
    }

    /// <summary>What the start request does before it sends: take the marker, upload, stamp versions.</summary>
    private async Task<List<CacheRefL1>> UploadAsync(params CacheRefL1[] refs)
    {
        Assert.True(await Guard().TryBeginStartAsync(_workflow, Ct));
        return await new StartCacheUploader(_db, Store(), Writer(), StartCacheUploadOptions.Default, NullLogger<StartCacheUploader>.Instance)
            .UploadAsync(_workflow, refs, Ct);
    }

    private WorkflowL1 Definition(IEnumerable<CacheRefL1> refs) => new(
        WorkflowId: _workflow,
        EntryStepIds: [S],
        Steps: [new StepL1(S, EntryCondition: 0, ProcessorId: P, Payload: "{}", NextStepIds: [])],
        Caches: [],
        CacheRefs: refs.ToList());

    private Task HandleAsync(
        WorkflowL1 definition, L2ProjectionWriter? writer = null, RecordingLogger<StartOrchestrationHandler>? logger = null) =>
        new StartOrchestrationHandler(
                writer ?? Writer(), new L2LiveSet(_l2.Multiplexer), Substitute.For<IQueueFanoutPublisher>(),
                (ILogger<StartOrchestrationHandler>?)logger ?? NullLogger<StartOrchestrationHandler>.Instance,
                Guard(), db: _db, items: Store())
            .HandleAsync(JsonSerializer.SerializeToUtf8Bytes(new StartOrchestration(definition), MessagingJson.Options), Ct);

    private bool IsLive => _l2.Members(L2ProjectionKeys.Live()).Contains(_workflow.ToString("D"));

    private bool MarkerHeld => _l2.Has(RedisWorkflowRunGuard.Starting(_workflow));

    [Fact]
    public async Task AnUnchangedCacheIsNotRewritten()
    {
        var a = await CacheAsync("k1", "k2");
        var refs = await UploadAsync(a);
        var entry = L2ProjectionKeys.CacheEntry(_workflow, a.Root, "k1");
        var keysBefore = _l2.Members(L2ProjectionKeys.CacheKeySet(_workflow, a.Root));

        // Changed behind the handler's back: a rewrite from the rows would put "K1" back.
        await _l2.Db.StringSetAsync(entry, "mine");

        await HandleAsync(Definition(refs));

        Assert.Equal("mine", _l2.Value(entry));
        Assert.Equal(keysBefore, _l2.Members(L2ProjectionKeys.CacheKeySet(_workflow, a.Root)));
        Assert.True(IsLive);
        Assert.False(MarkerHeld);
        Assert.NotNull(_l2.HashValue(L2ProjectionKeys.Workflow(_workflow), L2ProjectionKeys.StoreField));
    }

    [Fact]
    public async Task AnItemEditBeforeGoingLiveIsApplied()
    {
        var a = await CacheAsync("k1");
        var refs = await UploadAsync(a);

        await Store().AppendAsync(a.CacheId, [new CacheItemDto("late", "Late")], Ct);
        await HandleAsync(Definition(refs));

        Assert.Equal("Late", _l2.Value(L2ProjectionKeys.CacheEntry(_workflow, a.Root, "late")));
        Assert.Equal("K1", _l2.Value(L2ProjectionKeys.CacheEntry(_workflow, a.Root, "k1")));
        Assert.True(IsLive);
        Assert.False(MarkerHeld);
    }

    [Fact]
    public async Task ACatchUpFaultLeavesTheWorkflowNotLive()
    {
        var a = await CacheAsync("k1");
        var refs = await UploadAsync(a);
        await Store().AppendAsync(a.CacheId, [new CacheItemDto("late", "Late")], Ct);

        var root = L2ProjectionKeys.Cache(_workflow, a.Root);
        _l2.FailWrites(k => k == root || k.StartsWith(root + ":", StringComparison.Ordinal),
            new RedisServerException("OOM command not allowed when used memory > 'maxmemory'."));

        await Assert.ThrowsAsync<RedisServerException>(() => HandleAsync(Definition(refs)));

        Assert.False(IsLive);
        Assert.False(MarkerHeld);
    }

    [Fact]
    public async Task TheDeletingGuardStillClearsTheMarker()
    {
        var a = await CacheAsync("k1");
        var refs = await UploadAsync(a);
        await Guard().BeginDeleteAsync(_workflow, Ct);

        await HandleAsync(Definition(refs));

        Assert.False(IsLive);
        Assert.False(MarkerHeld);
    }

    [Fact]
    public async Task AnEditedCacheIsCaughtUpPageByPage()
    {
        var a = await CacheAsync("k1", "k2");
        var refs = await UploadAsync(a);
        await Store().AppendAsync(a.CacheId, [new CacheItemDto("late", "Late")], Ct);
        await Store().RemoveAsync(a.CacheId, ["k2"], Ct);
        var writer = new PagedWriteRecorder(_l2.Multiplexer);

        await HandleAsync(Definition(refs), writer);

        Assert.Equal((_workflow, a.Root, 1), Assert.Single(writer.Writes));
        Assert.Equal(new[] { "k1", "late" }, _l2.Members(L2ProjectionKeys.CacheKeySet(_workflow, a.Root)));
        Assert.Equal("K1", _l2.Value(L2ProjectionKeys.CacheEntry(_workflow, a.Root, "k1")));
        Assert.Equal("Late", _l2.Value(L2ProjectionKeys.CacheEntry(_workflow, a.Root, "late")));
        Assert.False(_l2.Has(L2ProjectionKeys.CacheEntry(_workflow, a.Root, "k2")));
        Assert.True(IsLive);
    }

    /// <summary>
    /// A start message from before 2026-12-02 (inline caches, or refs without versions) is logged as an error and
    /// acknowledged: not projected, not live, the marker released.
    /// </summary>
    [Theory]
    [InlineData(true)]
    [InlineData(false)]
    public async Task AStartMessageWithoutVersionsIsNotProjected(bool inline)
    {
        var a = await CacheAsync("k1", "k2");
        Assert.True(await Guard().TryBeginStartAsync(_workflow, Ct));
        var logger = new RecordingLogger<StartOrchestrationHandler>();

        // No upload, no versions: a message from a pod that predates the upload.
        var definition = inline
            ? Definition([]) with { Caches = [new CacheL1(a.Root, new() { ["k1"] = "K1" })] }
            : Definition([a]);
        await HandleAsync(definition, logger: logger);

        Assert.False(IsLive);
        Assert.False(MarkerHeld);
        Assert.False(_l2.HasHash(L2ProjectionKeys.Workflow(_workflow)));
        Assert.DoesNotContain(_l2.Keys(), k => k.Contains(_workflow.ToString("D"), StringComparison.Ordinal));
        Assert.Contains(logger.Records, r => r.Level == LogLevel.Error && r.Message.Contains("press Start again", StringComparison.Ordinal));
    }

    [Fact]
    public async Task AWorkflowDeletedDuringTheUploadIsNotProjected()
    {
        var a = await CacheAsync("k1");
        var refs = await UploadAsync(a);
        await DeleteWorkflowRowAsync();

        await HandleAsync(Definition(refs));

        Assert.False(IsLive);
        Assert.False(MarkerHeld);
        Assert.Null(_l2.HashValue(L2ProjectionKeys.Workflow(_workflow), L2ProjectionKeys.StoreField));
    }

    [Fact]
    public async Task AnOldMessageForADeletedWorkflowIsNotProjected()
    {
        var a = await CacheAsync("k1");
        Assert.True(await Guard().TryBeginStartAsync(_workflow, Ct));
        await DeleteWorkflowRowAsync();

        await HandleAsync(Definition([a]));

        Assert.False(IsLive);
        Assert.False(MarkerHeld);
        Assert.False(_l2.HasHash(L2ProjectionKeys.Workflow(_workflow)));
        Assert.False(_l2.Has(L2ProjectionKeys.CacheEntry(_workflow, a.Root, "k1")));
    }
}
