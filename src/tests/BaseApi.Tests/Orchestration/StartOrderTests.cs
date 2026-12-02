using System.Text.Json;
using BaseApi.Service;
using BaseApi.Service.Features.Cache;
using BaseApi.Service.Features.Orchestration;
using BaseApi.Service.Features.Orchestration.Loading;
using BaseApi.Service.Features.Orchestration.Projection;
using BaseApi.Service.Features.Orchestration.Validation;
using BaseApi.Service.Features.Processor;
using BaseApi.Service.Features.Step;
using BaseApi.Service.Features.Workflow;
using BaseApi.Service.Features.Workflow.Delete;
using BaseApi.Tests.Support;
using Messaging.Contracts;
using Messaging.Contracts.Projections;
using Messaging.Transport;
using Microsoft.AspNetCore.Http;
using Microsoft.Extensions.Logging.Abstractions;
using NSubstitute;
using NSubstitute.ExceptionExtensions;
using StackExchange.Redis;
using Xunit;

namespace BaseApi.Tests.Orchestration;

/// <summary>
/// The start's order after the liveness gate (2026-12-02): a running or already-starting workflow is
/// refused, the start marker is taken, the bound caches must exist and are uploaded and verified, and only
/// then is the start message sent. Any failure after the marker was taken releases it; a refusal because
/// another start holds it leaves it alone (the marker has no owner).
/// </summary>
[Collection("Postgres")]
public sealed class StartOrderTests(PostgresFixture fixture) : IAsyncLifetime
{
    private readonly InMemoryL2 _l2 = new();
    private readonly IQueueSender _sender = Substitute.For<IQueueSender>();
    private readonly Guid _workflow = Guid.NewGuid();
    private readonly Guid _step = Guid.NewGuid();
    private readonly Guid _processor = Guid.NewGuid();
    private readonly List<Guid> _bound = [];
    private readonly Dictionary<Guid, CacheReadDto> _caches = [];
    private AppDbContext _db = null!;

    private static CancellationToken Ct => TestContext.Current.CancellationToken;

    public async ValueTask InitializeAsync()
    {
        PostgresFixture.SkipUnlessEnabled();
        _db = fixture.NewContext();
        _db.Set<WorkflowEntity>().Add(new WorkflowEntity { Id = _workflow, Name = $"w{_workflow:N}", Version = "1.0.0" });
        await _db.SaveChangesAsync(Ct);

        // One healthy, fresh replica of the step's processor, so the liveness gate admits it.
        await _l2.Db.SetAddAsync(L2ProjectionKeys.ProcessorInstances(_processor), "i1");
        await _l2.Db.StringSetAsync(
            L2ProjectionKeys.PerInstance(_processor, "i1"),
            JsonSerializer.Serialize(new ProcessorLivenessEntry(
                DateTime.UtcNow, 60, LivenessStatus.Healthy,
                new LivenessSummary(SchemaOutcome.Success, SchemaOutcome.Success, SchemaOutcome.Success))));
    }

    public async ValueTask DisposeAsync()
    {
        if (_db is not null) await _db.DisposeAsync();
    }

    private RedisWorkflowRunGuard Guard() => new(_l2.Multiplexer);

    private string Marker => RedisWorkflowRunGuard.Starting(_workflow);

    private CacheItemsStore Store() => new(_db, TimeProvider.System, new HttpContextAccessor());

    /// <summary>A cache row with the given keys, bound to the workflow.</summary>
    private async Task<Guid> BindCacheAsync(params string[] keys)
    {
        var id = Guid.NewGuid();
        var root = $"r{Guid.NewGuid():N}";
        _db.Set<CacheEntity>().Add(new CacheEntity { Id = id, Name = $"c{Guid.NewGuid():N}", Version = "1.0.0", Root = root });
        await _db.SaveChangesAsync(Ct);
        if (keys.Length > 0)
        {
            await Store().AppendAsync(id, keys.Select(k => new CacheItemDto(k, k)).ToList(), Ct);
        }

        _bound.Add(id);
        _caches[id] = new CacheReadDto(id, "c", "1.0.0", null, root, keys.Length, DateTime.UtcNow, DateTime.UtcNow, null, null);
        return id;
    }

    /// <summary>A bound cache id with no row anywhere.</summary>
    private void BindMissingCache() => _bound.Add(Guid.NewGuid());

    private WorkflowGraphSnapshot Snapshot()
    {
        var now = DateTime.UtcNow;
        var s = new WorkflowGraphSnapshot(NullLogger<WorkflowGraphSnapshot>.Instance);
        s.Workflows[_workflow] = new WorkflowReadDto(_workflow, "wf", "1.0.0", null, [_step], [], [.. _bound], now, now, null, null);
        s.Steps[_step] = new StepReadDto(_step, "s", "1.0.0", null, _processor, [], StepEntryCondition.Always, now, now, null, null);
        s.Processors[_processor] = new ProcessorReadDto(_processor, "p", "1.0.0", null, "abc", null, null, null, null, now, now, null, null);
        foreach (var (id, dto) in _caches)
        {
            s.Caches[id] = dto;
        }

        return s;
    }

    private OrchestrationService Service(IWorkflowRunGuard? guard = null)
    {
        var loader = Substitute.For<IWorkflowGraphLoader>();
        loader.LoadL1Async(Arg.Any<IReadOnlyList<Guid>>(), Arg.Any<CancellationToken>()).Returns(_ => Snapshot());
        var writer = new L2ProjectionWriter(_l2.Multiplexer, FakeStepRows.Everything());

        return new OrchestrationService(
            _db,
            loader,
            new CycleDetector(),
            new SchemaEdgeValidator(),
            new PayloadConfigSchemaValidator(),
            new ProcessorLivenessValidator(_l2.Multiplexer, TimeProvider.System),
            new MissingCacheValidator(),
            new StartCacheUploader(_db, Store(), writer, StartCacheUploadOptions.Default, NullLogger<StartCacheUploader>.Instance),
            _sender,
            NullLogger<OrchestrationService>.Instance,
            guard ?? Guard());
    }

    private void SendFails(Exception ex)
        => _sender.SendAsync(
                Arg.Any<string>(), Arg.Any<string>(), Arg.Any<StartOrchestration>(), Arg.Any<CancellationToken>(),
                Arg.Any<string?>(), Arg.Any<string?>())
            .ThrowsAsync(ex);

    private List<StartOrchestration> Sent()
        => _sender.ReceivedCalls()
            .Where(c => c.GetMethodInfo().Name == nameof(IQueueSender.SendAsync))
            .Select(c => c.GetArguments()[2])
            .OfType<StartOrchestration>()
            .ToList();

    [Fact]
    public async Task ALiveWorkflowIsRefusedAndNothingSent()
    {
        await _l2.Db.SetAddAsync(L2ProjectionKeys.Live(), _workflow.ToString("D"));

        var ex = await Assert.ThrowsAsync<OrchestrationValidationException>(() => Service().StartAsync(_workflow, Ct));

        Assert.Equal("workflowRunning", ex.Gate);
        Assert.Contains("stop it first", ex.Message);
        Assert.Equal(_workflow, ex.Data["workflowId"]);
        Assert.Empty(Sent());
        // Taken, then released by the refusal: no marker is left behind.
        Assert.False(_l2.Has(Marker));
        Assert.True(await Guard().TryBeginStartAsync(_workflow, Ct));
    }

    [Fact]
    public async Task ALiveCheckAfterTheMarkerClosesTheHandlerRace()
    {
        // Start A holds the marker; its handler goes live and releases the marker right after start B's
        // first guard read. Live checked before the marker, B would read "not live", then take the freed
        // marker and upload over A's running caches. Marker first, B is refused while A still holds it.
        await BindCacheAsync("k1");
        Assert.True(await Guard().TryBeginStartAsync(_workflow, Ct));
        var guard = new HandlerFinishesAfterFirstRead(Guard(), async () =>
        {
            await _l2.Db.SetAddAsync(L2ProjectionKeys.Live(), _workflow.ToString("D"));
            await Guard().EndStartAsync(_workflow, Ct);
        });

        var ex = await Assert.ThrowsAsync<OrchestrationValidationException>(() => Service(guard).StartAsync(_workflow, Ct));

        Assert.Equal("workflowRunning", ex.Gate);
        Assert.Empty(Sent());
        Assert.Equal(["TryBeginStartAsync"], guard.Calls);
    }

    [Fact]
    public async Task ALiveWorkflowWithAFreeMarkerIsRefusedAfterTakingAndReleasingIt()
    {
        await _l2.Db.SetAddAsync(L2ProjectionKeys.Live(), _workflow.ToString("D"));
        var guard = new HandlerFinishesAfterFirstRead(Guard(), () => Task.CompletedTask);

        var ex = await Assert.ThrowsAsync<OrchestrationValidationException>(() => Service(guard).StartAsync(_workflow, Ct));

        Assert.Contains("stop it first", ex.Message);
        Assert.Equal(["TryBeginStartAsync", "IsLiveAsync", "EndStartAsync"], guard.Calls);
        Assert.False(_l2.Has(Marker));
    }

    [Fact]
    public async Task ASecondStartIsRefusedWhileTheFirstHoldsTheMarker()
    {
        Assert.True(await Guard().TryBeginStartAsync(_workflow, Ct));

        var ex = await Assert.ThrowsAsync<OrchestrationValidationException>(() => Service().StartAsync(_workflow, Ct));

        Assert.Equal("workflowRunning", ex.Gate);
        Assert.Contains("being started", ex.Message);
        Assert.Equal(_workflow, ex.Data["workflowId"]);
        Assert.Empty(Sent());
    }

    [Fact]
    public async Task ARefusedSecondStartDoesNotReleaseTheFirstStartsMarker()
    {
        Assert.True(await Guard().TryBeginStartAsync(_workflow, Ct));

        await Assert.ThrowsAsync<OrchestrationValidationException>(() => Service().StartAsync(_workflow, Ct));

        Assert.True(_l2.Has(Marker));
        Assert.False(await Guard().TryBeginStartAsync(_workflow, Ct));
    }

    [Fact]
    public async Task AMissingCacheReleasesTheMarker()
    {
        await BindCacheAsync("k");
        BindMissingCache();

        var ex = await Assert.ThrowsAsync<OrchestrationValidationException>(() => Service().StartAsync(_workflow, Ct));

        Assert.Equal("missingCache", ex.Gate);
        Assert.Equal(_workflow, ex.Data["workflowId"]);
        Assert.Empty(Sent());
        Assert.True(await Guard().TryBeginStartAsync(_workflow, Ct));
    }

    [Fact]
    public async Task AFailedUploadSendsNothingAndReleasesTheMarker()
    {
        await BindCacheAsync("k1", "k2");
        _l2.FailWrites(k => k.StartsWith(L2ProjectionKeys.Cache(_workflow, string.Empty), StringComparison.Ordinal),
            new RedisServerException("OOM command not allowed when used memory > 'maxmemory'."));

        var ex = await Assert.ThrowsAsync<OrchestrationValidationException>(() => Service().StartAsync(_workflow, Ct));

        Assert.Equal("cacheUpload", ex.Gate);
        Assert.Equal(_workflow, ex.Data["workflowId"]);
        Assert.Equal(CacheUploadReasons.OutOfMemory, Assert.Single(((CacheUploadOffending)ex.Offending).caches).reason);
        Assert.Empty(Sent());
        Assert.True(await Guard().TryBeginStartAsync(_workflow, Ct));
    }

    [Fact]
    public async Task ARedisFaultIsTaggedCacheUpload()
    {
        await BindCacheAsync("k1");
        _l2.FailWrites(k => k.StartsWith(L2ProjectionKeys.Cache(_workflow, string.Empty), StringComparison.Ordinal),
            new RedisConnectionException(ConnectionFailureType.SocketFailure, "down"));

        var ex = await Assert.ThrowsAsync<RedisConnectionException>(() => Service().StartAsync(_workflow, Ct));

        Assert.Equal("CacheUpload", ex.Data["redisOp"]);
        Assert.Empty(Sent());
        Assert.True(await Guard().TryBeginStartAsync(_workflow, Ct));
    }

    [Fact]
    public async Task ASendFaultReleasesTheMarker()
    {
        await BindCacheAsync("k1");
        SendFails(new InvalidOperationException("broker down"));

        var ex = await Assert.ThrowsAsync<InvalidOperationException>(() => Service().StartAsync(_workflow, Ct));

        Assert.Equal("SendStartOrchestration", ex.Data["brokerOp"]);
        Assert.True(await Guard().TryBeginStartAsync(_workflow, Ct));
    }

    [Fact]
    public async Task ACancelledStartStillReleasesTheMarker()
    {
        // The caller cancels mid-start: the release must not ride on the cancelled token.
        await BindCacheAsync("k1");
        using var caller = new CancellationTokenSource();
        _sender.SendAsync(
                Arg.Any<string>(), Arg.Any<string>(), Arg.Any<StartOrchestration>(), Arg.Any<CancellationToken>(),
                Arg.Any<string?>(), Arg.Any<string?>())
            .Returns(_ =>
            {
                caller.Cancel();
                return Task.FromCanceled(caller.Token);
            });

        await Assert.ThrowsAnyAsync<OperationCanceledException>(() => Service().StartAsync(_workflow, caller.Token));

        Assert.False(_l2.Has(Marker));
    }

    /// <summary>
    /// The real guard, recording the start-path calls, with <c>handler</c> run once right after the first
    /// <c>IsLiveAsync</c> or <c>TryBeginStartAsync</c> read: another start's handler finishing in between.
    /// </summary>
    private sealed class HandlerFinishesAfterFirstRead(IWorkflowRunGuard inner, Func<Task> handler) : IWorkflowRunGuard
    {
        private Func<Task>? _handler = handler;

        public List<string> Calls { get; } = [];

        private async Task<T> FirstRead<T>(string name, Task<T> read)
        {
            Calls.Add(name);
            var result = await read;
            if (_handler is { } h)
            {
                _handler = null;
                await h();
            }

            return result;
        }

        public Task<bool> IsLiveAsync(Guid workflowId, CancellationToken ct)
            => FirstRead(nameof(IsLiveAsync), inner.IsLiveAsync(workflowId, ct));

        public Task<bool> TryBeginStartAsync(Guid workflowId, CancellationToken ct)
            => FirstRead(nameof(TryBeginStartAsync), inner.TryBeginStartAsync(workflowId, ct));

        public Task EndStartAsync(Guid workflowId, CancellationToken ct)
        {
            Calls.Add(nameof(EndStartAsync));
            return inner.EndStartAsync(workflowId, ct);
        }

        public Task<bool> IsStartingAsync(Guid workflowId, CancellationToken ct) => inner.IsStartingAsync(workflowId, ct);

        public Task<bool> IsDeletingAsync(Guid workflowId, CancellationToken ct) => inner.IsDeletingAsync(workflowId, ct);

        public Task<bool> IsDeletionRunningAsync(Guid workflowId, CancellationToken ct) => inner.IsDeletionRunningAsync(workflowId, ct);

        public Task BeginDeleteAsync(Guid workflowId, CancellationToken ct) => inner.BeginDeleteAsync(workflowId, ct);

        public Task EndDeleteAsync(Guid workflowId, bool deleted, IReadOnlyCollection<Guid> deletedSteps, CancellationToken ct)
            => inner.EndDeleteAsync(workflowId, deleted, deletedSteps, ct);
    }

    [Fact]
    public async Task AGoodStartSendsOnceWithVersionsAndKeepsTheMarker()
    {
        await BindCacheAsync("k1", "k2");
        await BindCacheAsync();

        await Service().StartAsync(_workflow, Ct);

        var sent = Assert.Single(Sent());
        Assert.Equal(2, sent.Workflow.CacheRefs!.Count);
        Assert.All(sent.Workflow.CacheRefs!, r => Assert.NotNull(r.Version));
        Assert.Equal("k1", _l2.Value(L2ProjectionKeys.CacheEntry(_workflow, _caches[_bound[0]].Root, "k1")));
        Assert.True(_l2.Has(Marker));
    }
}
