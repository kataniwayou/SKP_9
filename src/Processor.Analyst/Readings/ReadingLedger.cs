namespace Processor.Analyst.Readings;

/// <summary>
/// One observation code made of a source during a run. The model never produces a number: it may
/// only cite a reading by <see cref="Id"/>, and the value it points at is <see cref="ValueJson"/>.
/// <para>
/// <see cref="Source"/> is "elastic", "prometheus", "redis" or "lineage". <see cref="Subject"/> is a
/// panel id, "health", "graph" or "lineage:&lt;stepId&gt;".
/// </para>
/// </summary>
internal sealed record Reading(
    string Id, string Source, string Subject, DateTimeOffset From, DateTimeOffset To, string ValueJson);

/// <summary>
/// The readings of one run, each under a code-minted id (r1, r2, ...). A conclusion is accepted only
/// if every id it cites is in this ledger, so memory and old reports can never stand as evidence.
/// One ledger per run; not shared across runs.
/// </summary>
internal sealed class ReadingLedger
{
    private readonly List<Reading> _readings = [];
    private readonly Dictionary<string, Reading> _byId = new(StringComparer.Ordinal);
    private readonly object _gate = new();

    /// <summary>Every reading, in mint order.</summary>
    public IReadOnlyList<Reading> All
    {
        get { lock (_gate) return _readings.ToArray(); }
    }

    /// <summary>Records a reading and returns it with its freshly minted id.</summary>
    public Reading Add(string source, string subject, DateTimeOffset from, DateTimeOffset to, string valueJson)
    {
        lock (_gate)
        {
            var reading = new Reading($"r{_readings.Count + 1}", source, subject, from, to, valueJson);
            _readings.Add(reading);
            _byId[reading.Id] = reading;
            return reading;
        }
    }

    /// <summary>The cited ids this ledger never minted, in the order cited.</summary>
    public IReadOnlyList<string> Unknown(IEnumerable<string> citedIds)
    {
        lock (_gate) return citedIds.Where(id => !_byId.ContainsKey(id)).ToArray();
    }

    /// <summary>The reading minted under <paramref name="id"/>, or null.</summary>
    public Reading? Find(string id)
    {
        lock (_gate) return _byId.GetValueOrDefault(id);
    }
}
