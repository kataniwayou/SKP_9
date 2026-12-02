using Microsoft.Extensions.Logging;
using StackExchange.Redis;

namespace Processor.SKNormalizer;

/// <summary>
/// The role map a dispatch is handed, built from the step payload's <c>whitelists</c> and this
/// dispatch's own workflow id.
/// <para>
/// <b>Lazy, and once per role.</b> Nothing is built — and nothing reads the store — until a handler
/// asks for a role, so a handler that checks nothing (Sample, AlphaBeta) never touches Redis even when
/// the payload names roots. A role asked for twice returns the same instance, so its
/// projected-dictionary check is paid once per dispatch rather than once per item.
/// </para>
/// <para>
/// <b>A role with no root is not refused here.</b> It returns <see cref="UnconfiguredFieldWhitelist"/>,
/// which fails on first use. Refusing at construction would fail every step of a handler that reads
/// no list over a role its payload has no reason to carry; deferring puts the complaint inside the one
/// handler that actually wanted the list. The config schema refuses a handler's missing required role
/// at Start, so for a registered handler this is the second line, not the first.
/// </para>
/// <para>
/// <b>A role the handler does not read is ignored, not an error.</b> Nothing walks the map; only
/// <see cref="For"/> reads it.
/// </para>
/// <para>
/// Not thread-safe, and need not be: one instance per dispatch, and the pipeline is synchronous.
/// </para>
/// </summary>
internal sealed class PayloadWhitelists(
    IConnectionMultiplexer multiplexer,
    Guid workflowId,
    IReadOnlyDictionary<string, string>? roots,
    ILogger<RedisFieldWhitelist> logger) : IWhitelists
{
    private readonly Dictionary<string, IFieldWhitelist> _built = new(StringComparer.Ordinal);

    public IFieldWhitelist For(string role)
    {
        ArgumentNullException.ThrowIfNull(role);

        if (_built.TryGetValue(role, out var built))
        {
            return built;
        }

        // A BLANK ROOT IS A MISSING ROOT. The schema refuses one at Start (minLength 1), but a payload
        // that slipped past it must not reach RedisFieldWhitelist's constructor, whose ArgumentException
        // would surface as a programming error rather than the payload defect it is.
        // A COLON IN THE ROOT IS THE SAME KIND OF DEFECT, for the same reason: the schema refuses it
        // (pattern ^[^:]+$), and one that slipped past is the payload's fault, not the constructor's.
        IFieldWhitelist list;
        if (roots is null || !roots.TryGetValue(role, out var root) || string.IsNullOrWhiteSpace(root))
        {
            list = new UnconfiguredFieldWhitelist(role);
        }
        else if (root.Contains(':', StringComparison.Ordinal))
        {
            list = UnconfiguredFieldWhitelist.ColonInRoot(role, root);
        }
        else
        {
            list = new RedisFieldWhitelist(multiplexer, workflowId, role, root, logger);
        }

        _built[role] = list;
        return list;
    }
}
