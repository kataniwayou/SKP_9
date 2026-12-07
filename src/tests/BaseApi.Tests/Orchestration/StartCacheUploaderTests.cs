using BaseApi.Service;
using BaseApi.Service.Features.Cache;
using BaseApi.Service.Features.Orchestration;
using BaseApi.Service.Features.Orchestration.Projection;
using BaseApi.Tests.Support;
using Messaging.Contracts;
using Messaging.Contracts.Projections;
using Microsoft.AspNetCore.Http;
using Microsoft.EntityFrameworkCore;
using Microsoft.Extensions.Logging;
using StackExchange.Redis;
using Xunit;

namespace BaseApi.Tests.Orchestration;

/// <summary>
/// The start's HTTP request uploads every bound cache to L2 and reads it back before it sends the start
/// message: a cache that did not arrive whole is a 422 <c>cacheUpload</c> listing every failed cache.
/// </summary>
[Collection("Postgres")]
public sealed class StartCacheUploaderTests(PostgresFixture fixture) : IAsyncLifetime
{
    private readonly InMemoryL2 _l2 = new();
    private readonly Guid _workflow = Guid.NewGuid();
    private AppDbContext _db = null!;

    private static CancellationToken Ct => TestContext.Current.CancellationToken;

    public ValueTask InitializeAsync()
    {
        PostgresFixture.SkipUnlessEnabled();
        _db = fixture.NewContext();
        return ValueTask.CompletedTask;
    }

    public async ValueTask DisposeAsync()
    {
        if (_db is not null) await _db.DisposeAsync();
    }

    private CacheItemsStore Store() => new(_db, TimeProvider.System, new HttpContextAccessor());

    /// <summary>A cache row with the given keys (value = key upper-cased); returns its ref.</summary>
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

    private L2ProjectionWriter Writer() => new(_l2.Multiplexer, FakeStepRows.Everything());

    private readonly RecordingLogger<StartCacheUploader> _log = new();

    private StartCacheUploader Uploader(L2ProjectionWriter? writer = null, StartCacheUploadOptions? options = null)
        => new(_db, Store(), writer ?? Writer(), options ?? StartCacheUploadOptions.Default, _log);

    private Func<string, bool> KeysOf(CacheRefL1 r)
    {
        var root = L2ProjectionKeys.Cache(_workflow, r.Root);
        return k => k == root || k.StartsWith(root + ":", StringComparison.Ordinal);
    }

    private async Task<uint> XminAsync(Guid id)
        => await _db.Set<CacheEntity>().AsNoTracking().Where(c => c.Id == id)
            .Select(c => EF.Property<uint>(c, "xmin")).SingleAsync(Ct);

    private static CacheUploadOffending Offending(OrchestrationValidationException ex)
    {
        Assert.Equal("cacheUpload", ex.Gate);
        return Assert.IsType<CacheUploadOffending>(ex.Offending);
    }

    [Fact]
    public async Task AllCachesUploadAndReturnVersions()
    {
        var a = await CacheAsync("k1", "k2");
        var b = await CacheAsync("x");

        var result = await Uploader().UploadAsync(_workflow, [a, b], Ct);

        Assert.Equal([a.CacheId, b.CacheId], result.Select(r => r.CacheId));
        Assert.Equal(await XminAsync(a.CacheId), result[0].Version);
        Assert.Equal(await XminAsync(b.CacheId), result[1].Version);
        Assert.Equal("K1", _l2.Value(L2ProjectionKeys.CacheEntry(_workflow, a.Root, "k1")));
        Assert.Equal("X", _l2.Value(L2ProjectionKeys.CacheEntry(_workflow, b.Root, "x")));
        Assert.Empty(_log.Records);
    }

    [Fact]
    public async Task AnEmptyCachePasses()
    {
        var empty = await CacheAsync();

        var result = await Uploader().UploadAsync(_workflow, [empty], Ct);

        Assert.NotNull(Assert.Single(result).Version);
        Assert.True(_l2.Has(L2ProjectionKeys.Cache(_workflow, empty.Root)));
    }

    [Fact]
    public async Task NoRefsIsANoOpThatPasses()
    {
        var old = await CacheAsync("k");
        await Uploader().UploadAsync(_workflow, [old], Ct);

        var result = await Uploader().UploadAsync(_workflow, [], Ct);

        Assert.Empty(result);
        // The previous start's root is aligned away, and the roots field records none.
        Assert.False(_l2.Has(L2ProjectionKeys.Cache(_workflow, old.Root)));
        Assert.Equal("[]", _l2.HashValue(L2ProjectionKeys.Workflow(_workflow), L2ProjectionKeys.RootsField));
    }

    [Fact]
    public async Task AnEmptyKeyDoesNotCauseAMismatch()
    {
        var c = await CacheAsync("a", "b");
        await _db.Database.ExecuteSqlAsync(
            $"INSERT INTO cache_items (cache_id, key, value) VALUES ({c.CacheId}, '', 'blank')", Ct);

        var result = await Uploader().UploadAsync(_workflow, [c], Ct);

        Assert.Single(result);
        Assert.Equal(2, _l2.Members(L2ProjectionKeys.CacheKeySet(_workflow, c.Root)).Count);
    }

    [Fact]
    public async Task OutOfMemoryListsEveryFailedCache()
    {
        var a = await CacheAsync("a1");
        var b = await CacheAsync("b1", "b2");
        var c = await CacheAsync("c1");
        var oom = new RedisServerException("OOM command not allowed when used memory > 'maxmemory'.");
        _l2.FailWrites(KeysOf(b), oom);
        _l2.FailWrites(KeysOf(c), oom);

        var ex = await Assert.ThrowsAsync<OrchestrationValidationException>(
            () => Uploader().UploadAsync(_workflow, [a, b, c], Ct));

        var offending = Offending(ex);
        Assert.Equal(_workflow, offending.workflowId);
        Assert.Equal([b.CacheId, c.CacheId], offending.caches.Select(f => f.cacheId));
        Assert.All(offending.caches, f => Assert.Equal(CacheUploadReasons.OutOfMemory, f.reason));
        Assert.Equal(new CacheUploadFailure(b.CacheId, b.Root, 2, 0, CacheUploadReasons.OutOfMemory), offending.caches[0]);
        Assert.StartsWith("2 of 3 caches", ex.Message);
        Assert.DoesNotContain("maxmemory", ex.Message);
    }

    [Fact]
    public async Task EachFaultedRootIsLoggedWithTheRawReply()
    {
        var a = await CacheAsync("a1");
        var b = await CacheAsync("b1", "b2");
        var c = await CacheAsync("c1");
        var oom = new RedisServerException("OOM command not allowed when used memory > 'maxmemory'.");
        _l2.FailWrites(KeysOf(b), oom);
        _l2.FailWrites(KeysOf(c), oom);

        await Assert.ThrowsAsync<OrchestrationValidationException>(() => Uploader().UploadAsync(_workflow, [a, b, c], Ct));

        Assert.Equal(2, _log.Records.Count);
        Assert.All(_log.Records, r =>
        {
            Assert.Equal(LogLevel.Warning, r.Level);
            Assert.Contains("maxmemory", r.Message);
            Assert.IsType<RedisServerException>(r.Exception);
        });
        Assert.Contains(_log.Records, r => r.Message.StartsWith($"cache {b.Root} of workflow {_workflow} was not uploaded to L2: OOM", StringComparison.Ordinal));
        Assert.Contains(_log.Records, r => r.Message.StartsWith($"cache {c.Root} of workflow {_workflow} was not uploaded to L2: OOM", StringComparison.Ordinal));
        Assert.All(_log.Templates, t => Assert.Equal("cache {CacheRoot} of workflow {WorkflowId} was not uploaded to L2: {Reason}", t));
    }

    [Fact]
    public async Task OtherServerErrorIsRefused()
    {
        var a = await CacheAsync("a1");
        _l2.FailWrites(KeysOf(a), new RedisServerException("ERR something"));

        var ex = await Assert.ThrowsAsync<OrchestrationValidationException>(
            () => Uploader().UploadAsync(_workflow, [a], Ct));

        var f = Assert.Single(Offending(ex).caches);
        Assert.Equal(CacheUploadReasons.Refused, f.reason);
        Assert.Equal(1, f.expected);
    }

    [Fact]
    public async Task ACountMismatchFails()
    {
        var a = await CacheAsync("a1", "a2", "a3");
        var writer = new ShortRead(_l2.Multiplexer, (present, keys) => (true, keys - 1));

        var ex = await Assert.ThrowsAsync<OrchestrationValidationException>(
            () => Uploader(writer).UploadAsync(_workflow, [a], Ct));

        var f = Assert.Single(Offending(ex).caches);
        Assert.Equal(CacheUploadReasons.CountMismatch, f.reason);
        Assert.Equal(3, f.expected);
        Assert.Equal(2, f.written);
    }

    [Fact]
    public async Task AMissingRootMarkerFails()
    {
        var a = await CacheAsync("a1", "a2");
        var writer = new ShortRead(_l2.Multiplexer, (present, keys) => (false, keys));

        var ex = await Assert.ThrowsAsync<OrchestrationValidationException>(
            () => Uploader(writer).UploadAsync(_workflow, [a], Ct));

        var f = Assert.Single(Offending(ex).caches);
        Assert.Equal(CacheUploadReasons.CountMismatch, f.reason);
        Assert.Equal(2, f.expected);
        Assert.Equal(2, f.written);
    }

    [Fact]
    public async Task ATimeoutFailsEveryUnverifiedCache()
    {
        var a = await CacheAsync("a1");
        var b = await CacheAsync("b1", "b2");
        using var caller = new CancellationTokenSource();

        var ex = await Assert.ThrowsAsync<OrchestrationValidationException>(
            () => Uploader(options: StartCacheUploadOptions.Fixed(TimeSpan.Zero)).UploadAsync(_workflow, [a, b], caller.Token));

        var offending = Offending(ex);
        Assert.Equal([a.CacheId, b.CacheId], offending.caches.Select(f => f.cacheId));
        Assert.All(offending.caches, f => Assert.Equal(CacheUploadReasons.TimedOut, f.reason));
        Assert.EndsWith("The upload's ceiling was 0 s for 2 pages.", ex.Message);
        Assert.All(offending.caches, f => Assert.Equal(0, f.written));
        Assert.Equal(2, offending.caches[1].expected);
        Assert.False(caller.IsCancellationRequested);
    }

    [Fact]
    public async Task TheCallersCancellationPropagates()
    {
        var a = await CacheAsync("a1");
        using var caller = new CancellationTokenSource();
        await caller.CancelAsync();

        await Assert.ThrowsAnyAsync<OperationCanceledException>(
            () => Uploader().UploadAsync(_workflow, [a], caller.Token));
    }

    [Fact]
    public async Task AConnectionFaultIsNotA422()
    {
        var a = await CacheAsync("a1");
        _l2.FailWrites(_ => true, new RedisConnectionException(ConnectionFailureType.SocketFailure, "down"));

        await Assert.ThrowsAsync<RedisConnectionException>(
            () => Uploader().UploadAsync(_workflow, [a], Ct));
    }

    [Fact]
    public async Task AVanishedCacheFailsWithExpectedZero()
    {
        var a = await CacheAsync("a1");
        var gone = new CacheRefL1(Guid.NewGuid(), $"gone{Guid.NewGuid():N}");

        var ex = await Assert.ThrowsAsync<OrchestrationValidationException>(
            () => Uploader().UploadAsync(_workflow, [a, gone], Ct));

        var f = Assert.Single(Offending(ex).caches);
        Assert.Equal(new CacheUploadFailure(gone.CacheId, gone.Root, 0, 0, CacheUploadReasons.CountMismatch), f);
        Assert.StartsWith("1 of 2 caches", ex.Message);
    }

    [Fact]
    public async Task ADroppedRootIsDeletedAndRootsHoldsOnlyTheNewOnes()
    {
        var old = await CacheAsync("o1", "o2");
        var keep = await CacheAsync("k1");
        await Uploader().UploadAsync(_workflow, [old, keep], Ct);
        var added = await CacheAsync("n1");

        await Uploader().UploadAsync(_workflow, [keep, added], Ct);

        Assert.False(_l2.Has(L2ProjectionKeys.Cache(_workflow, old.Root)));
        Assert.False(_l2.Has(L2ProjectionKeys.CacheEntry(_workflow, old.Root, "o1")));
        Assert.False(_l2.Has(L2ProjectionKeys.CacheEntry(_workflow, old.Root, "o2")));
        Assert.Empty(_l2.Members(L2ProjectionKeys.CacheKeySet(_workflow, old.Root)));
        Assert.Equal([keep.Root, added.Root], Roots());
        Assert.Equal("K1", _l2.Value(L2ProjectionKeys.CacheEntry(_workflow, keep.Root, "k1")));
        Assert.Equal("N1", _l2.Value(L2ProjectionKeys.CacheEntry(_workflow, added.Root, "n1")));
    }

    [Fact]
    public async Task ATimedOutStartLeavesEveryWrittenRootRecorded()
    {
        var a = await CacheAsync("a1");
        var b = await CacheAsync("b1");
        var writer = new Stalls(_l2.Multiplexer, b.Root);

        var ex = await Assert.ThrowsAsync<OrchestrationValidationException>(
            () => Uploader(writer, StartCacheUploadOptions.Fixed(TimeSpan.FromMilliseconds(200))).UploadAsync(_workflow, [a, b], Ct));

        var failed = Offending(ex).caches.Single(f => f.cacheId == b.CacheId);
        Assert.Equal(CacheUploadReasons.TimedOut, failed.reason);
        Assert.Contains(a.Root, Roots());
        Assert.Contains(b.Root, Roots());
    }

    [Fact]
    public async Task ATimedOutRootReportsItsStoredCount()
    {
        var a = await CacheAsync("a1", "a2", "a3");
        // Stalls before its first page until the timeout fires: no race with a 1 ms timer.
        var writer = new StallsBefore(_l2.Multiplexer, a.Root);

        var ex = await Assert.ThrowsAsync<OrchestrationValidationException>(
            () => Uploader(writer, StartCacheUploadOptions.Fixed(TimeSpan.FromMilliseconds(100))).UploadAsync(_workflow, [a], Ct));

        var f = Assert.Single(Offending(ex).caches);
        Assert.Equal(CacheUploadReasons.TimedOut, f.reason);
        Assert.Equal(3, f.expected);
        Assert.Equal(0, f.written);
    }

    [Fact]
    public async Task ARealPageReadCancelledByTheTimeoutLeavesTheContextUsable()
    {
        // A real race on purpose, with either outcome accepted: the timeout lands somewhere among 50 one-row
        // page reads. What must hold every time is that the context is free and in sync afterwards (an
        // abandoned read showed up here as "A command is already in progress" or "ParseComplete").
        var a = await CacheAsync(Enumerable.Range(0, 50).Select(i => $"k{i:D3}").ToArray());
        for (var i = 0; i < 10; i++)
        {
            try
            {
                await Uploader(options: StartCacheUploadOptions.Fixed(TimeSpan.FromMilliseconds(i % 3 + 1), batchRows: 1))
                    .UploadAsync(_workflow, [a], Ct);
            }
            catch (OrchestrationValidationException)
            {
                // timed out: fine
            }

            Assert.Equal(50, await _db.Set<CacheEntity>().Where(c => c.Id == a.CacheId).Select(c => c.ItemCount).SingleAsync(Ct));
        }
    }

    [Fact]
    public async Task ATimedOutUploadReturnsOnlyOnceThePageReadHasStopped()
    {
        // The write still in flight when the timeout fires is reading pages on the request's DbContext.
        // Returning before it stops would leave a command running on a context the request then disposes.
        var a = await CacheAsync("a1");
        var writer = new StallsBefore(_l2.Multiplexer, a.Root, cleanup: TimeSpan.FromMilliseconds(300));

        await Assert.ThrowsAsync<OrchestrationValidationException>(
            () => Uploader(writer, StartCacheUploadOptions.Fixed(TimeSpan.FromMilliseconds(50))).UploadAsync(_workflow, [a], Ct));

        Assert.True(writer.Stopped);
    }

    [Fact]
    public async Task AKnownFaultIsReportedAndLoggedWhenTheTimeoutFires()
    {
        var a = await CacheAsync("a1", "a2");
        var b = await CacheAsync("b1");
        _l2.FailWrites(KeysOf(a), new RedisServerException("OOM command not allowed when used memory > 'maxmemory'."));
        var writer = new StallsBefore(_l2.Multiplexer, b.Root);

        var ex = await Assert.ThrowsAsync<OrchestrationValidationException>(
            () => Uploader(writer, StartCacheUploadOptions.Fixed(TimeSpan.FromMilliseconds(200))).UploadAsync(_workflow, [a, b], Ct));

        var offending = Offending(ex);
        Assert.Equal(new CacheUploadFailure(a.CacheId, a.Root, 2, 0, CacheUploadReasons.OutOfMemory), offending.caches[0]);
        Assert.Equal(CacheUploadReasons.TimedOut, offending.caches[1].reason);
        var logged = Assert.Single(_log.Records);
        Assert.StartsWith($"cache {a.Root} of workflow {_workflow} was not uploaded to L2: OOM", logged.Message, StringComparison.Ordinal);
        Assert.IsType<RedisServerException>(logged.Exception);
    }

    [Fact]
    public async Task AnItemRemovedMidUploadDoesNotFailTheVerify()
    {
        var c = await CacheAsync("a", "b", "c");
        await using var other = fixture.NewContext();
        var remover = new CacheItemsStore(other, TimeProvider.System, new HttpContextAccessor());
        var writer = new RemovesAfterFirst(_l2.Multiplexer, () => remover.RemoveAsync(c.CacheId, ["c"], Ct));

        var result = await Uploader(writer, StartCacheUploadOptions.Default with { BatchRows = 1 }).UploadAsync(_workflow, [c], Ct);

        Assert.Single(result);
        Assert.Equal(["a", "b"], _l2.Members(L2ProjectionKeys.CacheKeySet(_workflow, c.Root)));
    }

    [Fact]
    public async Task AnOomOnOneRootFailsOnlyThatRoot()
    {
        var a = await CacheAsync("a1", "a2");
        var b = await CacheAsync("b1");
        _l2.FailWrites(KeysOf(b), new RedisServerException("OOM command not allowed when used memory > 'maxmemory'."));

        var ex = await Assert.ThrowsAsync<OrchestrationValidationException>(
            () => Uploader().UploadAsync(_workflow, [a, b], Ct));

        var f = Assert.Single(Offending(ex).caches);
        Assert.Equal(b.CacheId, f.cacheId);
        Assert.Equal(CacheUploadReasons.OutOfMemory, f.reason);
        Assert.Equal(["a1", "a2"], _l2.Members(L2ProjectionKeys.CacheKeySet(_workflow, a.Root)));
        Assert.Equal("A2", _l2.Value(L2ProjectionKeys.CacheEntry(_workflow, a.Root, "a2")));
    }

    [Fact]
    public async Task AServerFaultInBeginFailsEveryCacheWithThatReason()
    {
        var a = await CacheAsync("a1", "a2");
        var b = await CacheAsync("b1");
        var writer = new FaultsShared(_l2.Multiplexer, begin: new RedisServerException("OOM command not allowed when used memory > 'maxmemory'."));

        var ex = await Assert.ThrowsAsync<OrchestrationValidationException>(
            () => Uploader(writer).UploadAsync(_workflow, [a, b], Ct));

        var offending = Offending(ex);
        Assert.Equal(
            [new CacheUploadFailure(a.CacheId, a.Root, 2, 0, CacheUploadReasons.OutOfMemory),
             new CacheUploadFailure(b.CacheId, b.Root, 1, 0, CacheUploadReasons.OutOfMemory)],
            offending.caches);
        Assert.StartsWith("2 of 2 caches", ex.Message);
        // After a failed Begin nothing is written: a root written now might not be recorded in roots.
        Assert.False(_l2.Has(L2ProjectionKeys.Cache(_workflow, a.Root)));
        Assert.False(_l2.Has(L2ProjectionKeys.Cache(_workflow, b.Root)));
        Assert.Equal(2, _log.Records.Count);
        Assert.All(_log.Records, r => Assert.IsType<RedisServerException>(r.Exception));
    }

    [Fact]
    public async Task AServerFaultInFinishFailsEveryCacheWithThatReason()
    {
        var a = await CacheAsync("a1", "a2");
        var b = await CacheAsync("b1");
        var writer = new FaultsShared(_l2.Multiplexer, finish: new RedisServerException("ERR something"));

        var ex = await Assert.ThrowsAsync<OrchestrationValidationException>(
            () => Uploader(writer).UploadAsync(_workflow, [a, b], Ct));

        var offending = Offending(ex);
        // The roots were written before Finish faulted, so the read-back counts them.
        Assert.Equal(
            [new CacheUploadFailure(a.CacheId, a.Root, 2, 2, CacheUploadReasons.Refused),
             new CacheUploadFailure(b.CacheId, b.Root, 1, 1, CacheUploadReasons.Refused)],
            offending.caches);
        Assert.StartsWith("2 of 2 caches", ex.Message);
    }

    [Theory]
    [InlineData(true)]
    [InlineData(false)]
    public async Task ABeginOrFinishFaultWithNoRefsIsThrown(bool inBegin)
    {
        var fault = new RedisServerException("OOM command not allowed when used memory > 'maxmemory'.");
        var writer = inBegin ? new FaultsShared(_l2.Multiplexer, begin: fault) : new FaultsShared(_l2.Multiplexer, finish: fault);

        var thrown = await Assert.ThrowsAsync<RedisServerException>(() => Uploader(writer).UploadAsync(_workflow, [], Ct));

        Assert.Same(fault, thrown);
    }

    private List<string> Roots()
        => System.Text.Json.JsonSerializer.Deserialize<List<string>>(
            _l2.HashValue(L2ProjectionKeys.Workflow(_workflow), L2ProjectionKeys.RootsField)!)!;

    /// <summary>
    /// A writer whose Begin ignores the token, so a short timeout cannot land in it on a loaded runner: with
    /// the in-memory L2 it completes synchronously, and the timeout can only fire where the test means it to.
    /// </summary>
    private abstract class BeginIgnoresTheTimeout(IConnectionMultiplexer multiplexer)
        : L2ProjectionWriter(multiplexer, FakeStepRows.Everything())
    {
        public override Task<IReadOnlyList<string>> BeginCachesAsync(
            Guid workflowId, IReadOnlyList<string> nextRoots, CancellationToken ct)
            => base.BeginCachesAsync(workflowId, nextRoots, CancellationToken.None);
    }

    /// <summary>A writer that never finishes writing <c>stalled</c>, until the token cancels.</summary>
    private sealed class Stalls(IConnectionMultiplexer multiplexer, string stalled)
        : BeginIgnoresTheTimeout(multiplexer)
    {
        public override async Task<long> WriteCachePagedAsync(Guid workflowId, string root,
            IAsyncEnumerable<IReadOnlyList<KeyValuePair<string, string>>> batches, CancellationToken ct)
        {
            var written = await base.WriteCachePagedAsync(workflowId, root, batches, ct);
            if (root == stalled) await Task.Delay(Timeout.Infinite, ct);
            return written;
        }
    }

    /// <summary>
    /// A writer that, for <c>stalled</c>, waits until the token cancels before writing anything, then takes
    /// <c>cleanup</c> to stop (as a cancelled page read does) and records <see cref="Stopped"/>. Begin and
    /// every other root's write ignore the token, so the timeout, however early it fires, is only ever
    /// observed inside the stalled write: the outcome does not depend on how fast the runner is. (Another
    /// root's write here must fault before it reads a page, since its page reads still take the token.)
    /// </summary>
    private sealed class StallsBefore(IConnectionMultiplexer multiplexer, string stalled, TimeSpan cleanup = default)
        : BeginIgnoresTheTimeout(multiplexer)
    {
        public volatile bool Stopped;

        public override async Task<long> WriteCachePagedAsync(Guid workflowId, string root,
            IAsyncEnumerable<IReadOnlyList<KeyValuePair<string, string>>> batches, CancellationToken ct)
        {
            if (root != stalled) return await base.WriteCachePagedAsync(workflowId, root, batches, CancellationToken.None);

            try
            {
                await Task.Delay(Timeout.Infinite, ct);
                return 0;
            }
            finally
            {
                await Task.Delay(cleanup, CancellationToken.None);
                Stopped = true;
            }
        }
    }

    /// <summary>A writer that runs <c>afterFirst</c> once the first batch has been handed over.</summary>
    private sealed class RemovesAfterFirst(IConnectionMultiplexer multiplexer, Func<Task> afterFirst)
        : L2ProjectionWriter(multiplexer, FakeStepRows.Everything())
    {
        public override Task<long> WriteCachePagedAsync(Guid workflowId, string root,
            IAsyncEnumerable<IReadOnlyList<KeyValuePair<string, string>>> batches, CancellationToken ct)
            => base.WriteCachePagedAsync(workflowId, root, Wrap(batches, ct), ct);

        private async IAsyncEnumerable<IReadOnlyList<KeyValuePair<string, string>>> Wrap(
            IAsyncEnumerable<IReadOnlyList<KeyValuePair<string, string>>> batches,
            [System.Runtime.CompilerServices.EnumeratorCancellation] CancellationToken ct)
        {
            var first = true;
            await foreach (var batch in batches.WithCancellation(ct))
            {
                yield return batch;
                if (first)
                {
                    first = false;
                    await afterFirst();
                }
            }
        }
    }

    /// <summary>A writer whose Begin and/or Finish replies with a server error.</summary>
    private sealed class FaultsShared(IConnectionMultiplexer multiplexer, Exception? begin = null, Exception? finish = null)
        : L2ProjectionWriter(multiplexer, FakeStepRows.Everything())
    {
        public override Task<IReadOnlyList<string>> BeginCachesAsync(
            Guid workflowId, IReadOnlyList<string> nextRoots, CancellationToken ct)
            => begin is not null ? Task.FromException<IReadOnlyList<string>>(begin) : base.BeginCachesAsync(workflowId, nextRoots, ct);

        public override Task FinishCachesAsync(
            Guid workflowId, IReadOnlyList<string> nextRoots, IReadOnlyList<string> dropped, CancellationToken ct)
            => finish is not null ? Task.FromException(finish) : base.FinishCachesAsync(workflowId, nextRoots, dropped, ct);
    }

    /// <summary>A writer whose read-back is bent by <c>shape</c> — a short or marker-less L2 after a clean write.</summary>
    private sealed class ShortRead(IConnectionMultiplexer multiplexer, Func<bool, long, (bool, long)> shape)
        : L2ProjectionWriter(multiplexer, FakeStepRows.Everything())
    {
        public override async Task<(bool RootPresent, long Keys)> ReadCacheStateAsync(Guid workflowId, string root)
        {
            var (present, keys) = await base.ReadCacheStateAsync(workflowId, root);
            return shape(present, keys);
        }
    }
}
