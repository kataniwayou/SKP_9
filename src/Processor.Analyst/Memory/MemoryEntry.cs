namespace Processor.Analyst.Memory;

internal enum MemoryKind { Suspicion, Behaviour, Trend, Projection, HealthSnapshot, Report }

internal enum SuspicionState { Open, Proven, Resolved, Disproved, Expired }

/// <summary>
/// One thing the analyst remembers between runs. Memory is never evidence: it only steers what to re-check.
/// <paramref name="UnverifiedNumbers"/> are the numbers in a suspicion's <c>Summary</c> (the model's
/// reasoning) that no reading it cited supports (<see cref="Readings.NumberCheck"/>); null on entries
/// written before the check existed.
/// </summary>
internal sealed record MemoryEntry(
    Guid Id,
    MemoryKind Kind,
    Guid TargetWorkflowId,
    Guid MonitorWorkflowId,
    Guid CorrelationId,
    Guid ExecutionId,
    DateTimeOffset FirstSeen,
    DateTimeOffset LastExamined,
    SuspicionState? State,
    string Subject,
    string Summary,
    string? WhatWouldSettleIt,
    IReadOnlyList<string> EvidenceSummaries,
    int RunsOpen,
    DateTimeOffset? DueAt,
    bool? ProjectionHit,
    string? CitesLeadId,
    IReadOnlyList<string>? UnverifiedNumbers = null);

/// <summary>An entry as read back, with the concurrency token needed to update it.</summary>
internal sealed record Recalled(MemoryEntry Entry, long SeqNo, long PrimaryTerm);

internal interface IMemoryStore
{
    /// <summary>Null when the store is unreachable: the caller runs fresh.</summary>
    Task<IReadOnlyList<Recalled>?> RecallAsync(Guid target, CancellationToken ct);

    /// <summary>
    /// Creates (previous null) or conditionally updates. On a version conflict re-reads, applies
    /// <paramref name="reapply"/> to the current entry and tries once more; false when it gives up.
    /// </summary>
    Task<bool> UpsertAsync(MemoryEntry entry, Recalled? previous, Func<MemoryEntry, MemoryEntry>? reapply, CancellationToken ct);

    Task PruneAsync(DateTimeOffset olderThan, CancellationToken ct);

    /// <summary>
    /// Suspicions of <paramref name="target"/> that closed -- expired unproven, or disproved -- at or after
    /// <paramref name="since"/> (their LastExamined). Empty when the store cannot say: the cooldown then
    /// does not apply.
    /// </summary>
    Task<IReadOnlyList<MemoryEntry>> RecentlyClosedAsync(Guid target, DateTimeOffset since, CancellationToken ct)
        => Task.FromResult<IReadOnlyList<MemoryEntry>>([]);
}
