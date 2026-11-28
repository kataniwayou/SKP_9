namespace Processor.Analyst.Readings;

/// <summary>
/// Every read of an evidence source in one run, seeding and loop alike, and whether it worked. A source
/// is <see cref="Down"/> only when it was read at least once and EVERY read of it failed: one bad panel
/// does not make Elasticsearch unavailable. Memory reads are never counted here (the report says
/// <c>memoryUnavailable</c> instead). Thread-safe: the seeding pass reads in parallel.
/// </summary>
internal sealed class SourceTally
{
    private readonly Dictionary<string, (int Reads, int Failures)> _bySource = new(StringComparer.Ordinal);
    private readonly object _gate = new();

    /// <summary>Records one read of <paramref name="source"/> ("elastic", "prometheus" or "redis").</summary>
    public void Read(string source, bool ok)
    {
        lock (_gate)
        {
            var (reads, failures) = _bySource.GetValueOrDefault(source);
            _bySource[source] = (reads + 1, failures + (ok ? 0 : 1));
        }
    }

    /// <summary>The sources every read of which failed, by name.</summary>
    public IReadOnlyList<string> Down
    {
        get
        {
            lock (_gate)
            {
                return [.. _bySource.Where(kv => kv.Value.Reads > 0 && kv.Value.Failures == kv.Value.Reads)
                    .Select(kv => kv.Key).Order(StringComparer.Ordinal)];
            }
        }
    }
}
