using System.Text.Json;
using System.Text.Json.Serialization;
using Messaging.Contracts.Projections;
using Processor.Analyst.Graph;
using StackExchange.Redis;

namespace Processor.Analyst.Health;

/// <summary>One replica as the L2 liveness entry describes it, classified by the shared rule.</summary>
/// <param name="Summary">The entry's per-schema outcomes (inputSchema, outputSchema, configSchema); empty when the entry has none.</param>
internal sealed record ReplicaState(string InstanceId, ReplicaLiveness Liveness, IReadOnlyDictionary<string, string> Summary);

/// <param name="Read">False when this processor's Redis read faulted: its replicas are unknown, so
/// <c>Replicas</c> is empty and <c>AnyHealthy</c> false do NOT mean "no healthy replica". Only a read
/// processor's AnyHealthy is a finding.</param>
internal sealed record ProcessorHealth(
    Guid ProcessorId, string? Name, IReadOnlyList<ReplicaState> Replicas, bool AnyHealthy, bool Read = true);

/// <param name="WorkflowLive">The workflow is in the live set.</param>
/// <param name="ProjectionPresent">The running graph could be read; false means no processors are listed.</param>
/// <param name="Unavailable">"redis" when a Redis read faulted; null otherwise.</param>
internal sealed record HealthSnapshot(
    DateTimeOffset At,
    bool WorkflowLive,
    bool ProjectionPresent,
    IReadOnlyList<ProcessorHealth> Processors,
    string? Unavailable)
{
    /// <summary>
    /// Whether a reading of this snapshot may be cited: Redis answered, or at least one processor was
    /// read (a partial read keeps the read processors' facts, e.g. rule #15). Only an entirely unread
    /// snapshot is not citable, since an unread processor would stand as "unhealthy".
    /// </summary>
    [JsonIgnore]
    internal bool Citable => Unavailable is null || Processors.Any(p => p.Read);

    /// <summary>
    /// This snapshot narrowed to <paramref name="processorIds"/>: the scope's processors, which leave out
    /// one used only by the Analyst's own branch -- the agent does not read, or suspect, its own health
    /// (live 2026-12-01: its pod's start-up outputSchema=FAIL became rule #15 and an open suspicion).
    /// </summary>
    /// <remarks>Only a snapshot read from a graph is narrowed; without one it lists no processors anyway.</remarks>
    internal HealthSnapshot Only(GraphBriefing graph, IReadOnlyCollection<Guid> processorIds)
        => graph.Graph is null
            ? this
            : this with { Processors = [.. Processors.Where(p => processorIds.Contains(p.ProcessorId))] };
}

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
            // No projection: the live flag still comes from the graph read. A faulted graph read is Redis
            // down, not "not running".
            return new HealthSnapshot(now, graph.Live, false, [], graph.Faulted ? "redis" : null);
        }

        var processors = new List<ProcessorHealth>();
        var fault = false;
        foreach (var id in g.Steps.Select(s => s.ProcessorId).Distinct())
        {
            ct.ThrowIfCancellationRequested();
            g.Names.TryGetValue(id, out var name);
            try
            {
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

                processors.Add(new ProcessorHealth(
                    id, name, replicas, replicas.Any(r => r.Liveness == ReplicaLiveness.Healthy)));
            }
            catch (OperationCanceledException) when (ct.IsCancellationRequested)
            {
                throw;
            }
            catch (Exception)
            {
                fault = true;
                processors.Add(new ProcessorHealth(id, name, [], false, Read: false));
            }
        }

        return new HealthSnapshot(now, g.Live, true, processors, fault ? "redis" : null);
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
        catch (Exception ex) when (ex is JsonException or NotSupportedException)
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
