using BaseApi.Service.Features.Orchestration.Projection;
using Messaging.Contracts;
using StackExchange.Redis;

namespace BaseApi.Tests.Support;

/// <summary>
/// What a start does to L2, for tests that need a started workflow: the cache half the start's HTTP request runs
/// (<see cref="L2ProjectionWriter.BeginCachesAsync"/> → <see cref="L2ProjectionWriter.WriteCachePagedAsync"/> per
/// <see cref="WorkflowL1.Caches"/> entry, its dictionary as one page → <see cref="L2ProjectionWriter.FinishCachesAsync"/>),
/// then the definition half (<see cref="L2ProjectionWriter.WriteDefinitionAsync"/>). The definition's caches are only
/// this helper's input; the start handler no longer honours inline caches.
/// </summary>
internal static class L2Start
{
    /// <summary>The whole start: the caches, then the definition.</summary>
    public static async Task StartedAsync(InMemoryL2 l2, WorkflowL1 definition, CancellationToken ct)
    {
        var writer = new L2ProjectionWriter(l2.Multiplexer, FakeStepRows.Everything());
        await CachesAsync(writer, definition, ct);
        await writer.WriteDefinitionAsync(definition, ct);
    }

    /// <summary>Only the cache half: Begin, one paged write per cache, Finish.</summary>
    public static async Task CachesAsync(L2ProjectionWriter writer, WorkflowL1 definition, CancellationToken ct)
    {
        var caches = definition.Caches ?? [];
        var roots = caches.Select(c => c.Root).ToList();
        var dropped = await writer.BeginCachesAsync(definition.WorkflowId, roots, ct);
        foreach (var cache in caches)
        {
            await writer.WriteCachePagedAsync(definition.WorkflowId, cache.Root, Page(cache.Items), ct);
        }

        await writer.FinishCachesAsync(definition.WorkflowId, roots, dropped, ct);
    }

    /// <summary>A dictionary as one page.</summary>
    public static async IAsyncEnumerable<IReadOnlyList<KeyValuePair<string, string>>> Page(
        IReadOnlyDictionary<string, string>? items)
    {
        await Task.CompletedTask;
        yield return (items ?? new Dictionary<string, string>()).ToList();
    }
}

/// <summary>A writer that records each paged root write it is asked for (workflow, root, pages read).</summary>
internal sealed class PagedWriteRecorder(IConnectionMultiplexer multiplexer)
    : L2ProjectionWriter(multiplexer, FakeStepRows.Everything())
{
    private readonly List<(Guid WorkflowId, string Root, int Pages)> _writes = [];

    public IReadOnlyList<(Guid WorkflowId, string Root, int Pages)> Writes
    {
        get { lock (_writes) return _writes.ToList(); }
    }

    public override async Task<long> WriteCachePagedAsync(Guid workflowId, string root,
        IAsyncEnumerable<IReadOnlyList<KeyValuePair<string, string>>> batches, CancellationToken ct)
    {
        var pages = 0;
        var written = await base.WriteCachePagedAsync(workflowId, root, Count(batches), ct);
        lock (_writes) _writes.Add((workflowId, root, pages));
        return written;

        async IAsyncEnumerable<IReadOnlyList<KeyValuePair<string, string>>> Count(
            IAsyncEnumerable<IReadOnlyList<KeyValuePair<string, string>>> source)
        {
            await foreach (var page in source)
            {
                pages++;
                yield return page;
            }
        }
    }
}
