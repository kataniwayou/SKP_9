using System.Text.Json;
using Messaging.Contracts.Projections;
using Processor.Analyst.Graph;
using StackExchange.Redis;

namespace Processor.Analyst.Health;

/// <summary>One replica as the L2 liveness entry describes it, classified by the shared rule.</summary>
/// <param name="Summary">The entry's per-schema outcomes (inputSchema, outputSchema, configSchema); empty when the entry has none.</param>
internal sealed record ReplicaState(string InstanceId, ReplicaLiveness Liveness, IReadOnlyDictionary<string, string> Summary);

internal sealed record ProcessorHealth(Guid ProcessorId, string? Name, IReadOnlyList<ReplicaState> Replicas, bool AnyHealthy);

/// <param name="WorkflowLive">The workflow is in the live set.</param>
/// <param name="ProjectionPresent">The running graph could be read; false means no processors are listed.</param>
/// <param name="Unavailable">"redis" when a Redis read faulted; null otherwise.</param>
internal sealed record HealthSnapshot(
    DateTimeOffset At,
    bool WorkflowLive,
    bool ProjectionPresent,
    IReadOnlyList<ProcessorHealth> Processors,
    string? Unavailable);

internal interface IHealthSource
{
    Task<HealthSnapshot> ReadAsync(GraphBriefing graph, CancellationToken ct);
}

/// <summary>The two Redis reads the health source needs, behind a seam so tests need no Redis.</summary>
internal interface IHealthReads
{
    Task<string[]> Instances(Guid processorId);

    Task<string?> Entry(Guid processorId, string instanceId);
}

/// <summary>Reads each of the running graph's processors' replicas from L2 and classifies them with <see cref="ReplicaLivenessClassifier"/>. Read-only; never throws for a Redis fault.</summary>
internal sealed class RedisHealthSource(IHealthReads reads, TimeProvider clock) : IHealthSource
{
    public RedisHealthSource(IConnectionMultiplexer redis, TimeProvider clock)
        : this(new RedisHealthReads(redis), clock)
    {
    }

    public async Task<HealthSnapshot> ReadAsync(GraphBriefing graph, CancellationToken ct)
    {
        ArgumentNullException.ThrowIfNull(graph);
        var now = clock.GetUtcNow();

        if (graph.Graph is not { } g)
        {
            return new HealthSnapshot(now, false, false, [], null);
        }

        try
        {
            var processors = new List<ProcessorHealth>();
            foreach (var id in g.Steps.Select(s => s.ProcessorId).Distinct())
            {
                ct.ThrowIfCancellationRequested();
                var instances = await reads.Instances(id).ConfigureAwait(false);
                var replicas = new List<ReplicaState>(instances.Length);
                foreach (var instance in instances.Order(StringComparer.Ordinal))
                {
                    var raw = await reads.Entry(id, instance).ConfigureAwait(false);
                    replicas.Add(new ReplicaState(
                        instance,
                        ReplicaLivenessClassifier.Classify(raw, now.UtcDateTime),
                        SummaryOf(raw)));
                }

                g.Names.TryGetValue(id, out var name);
                processors.Add(new ProcessorHealth(
                    id, name, replicas, replicas.Any(r => r.Liveness == ReplicaLiveness.Healthy)));
            }

            return new HealthSnapshot(now, g.Live, true, processors, null);
        }
        catch (OperationCanceledException) when (ct.IsCancellationRequested)
        {
            throw;
        }
        catch (Exception)
        {
            return new HealthSnapshot(now, g.Live, true, [], "redis");
        }
    }

    private static IReadOnlyDictionary<string, string> SummaryOf(string? raw)
    {
        if (string.IsNullOrEmpty(raw))
        {
            return new Dictionary<string, string>();
        }

        try
        {
            var s = JsonSerializer.Deserialize<ProcessorLivenessEntry>(raw)?.Summary;
            return s is null
                ? new Dictionary<string, string>()
                : new Dictionary<string, string>
                {
                    ["inputSchema"] = s.InputSchema,
                    ["outputSchema"] = s.OutputSchema,
                    ["configSchema"] = s.ConfigSchema,
                };
        }
        catch (JsonException)
        {
            return new Dictionary<string, string>();
        }
        catch (NotSupportedException)
        {
            return new Dictionary<string, string>();
        }
    }
}

internal sealed class RedisHealthReads(IConnectionMultiplexer redis) : IHealthReads
{
    public async Task<string[]> Instances(Guid processorId)
    {
        var members = await redis.GetDatabase()
            .SetMembersAsync(L2ProjectionKeys.ProcessorInstances(processorId)).ConfigureAwait(false);
        return members.Select(m => m.ToString()).ToArray();
    }

    public async Task<string?> Entry(Guid processorId, string instanceId)
    {
        var v = await redis.GetDatabase()
            .StringGetAsync(L2ProjectionKeys.PerInstance(processorId, instanceId)).ConfigureAwait(false);
        return v.IsNullOrEmpty ? null : v.ToString();
    }
}
