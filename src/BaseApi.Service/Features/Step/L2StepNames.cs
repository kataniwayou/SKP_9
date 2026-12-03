using Messaging.Contracts.Projections;
using StackExchange.Redis;

namespace BaseApi.Service.Features.Step;

/// <summary>
/// Drops the name keys (<c>skp:step:{id}</c>) of steps whose rows were deleted (2026-12-03). A start writes a step's
/// name key and only a later start of a workflow that recorded the step removes it, so a step deleted on its own kept its
/// key for good. A step row can be deleted only once no workflow references it (every reference is
/// <c>ON DELETE RESTRICT</c>), and a reader that misses a name falls back to its cache or the id, so the key can go as
/// soon as the delete is committed.
/// </summary>
internal sealed class L2StepNames(IConnectionMultiplexer multiplexer)
{
    private const int Chunk = 1000;

    /// <summary>Deletes the name key of each step, in chunks; a key already gone is no error.</summary>
    public async Task ForgetAsync(IReadOnlyCollection<Guid> stepIds)
    {
        ArgumentNullException.ThrowIfNull(stepIds);
        var db = multiplexer.GetDatabase();
        foreach (var chunk in stepIds.Distinct().Chunk(Chunk))
            await db.KeyDeleteAsync(chunk.Select(id => (RedisKey)L2ProjectionKeys.StepEntity(id)).ToArray());
    }
}
