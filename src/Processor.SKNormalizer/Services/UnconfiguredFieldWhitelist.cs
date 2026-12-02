using BaseProcessor.Core.Processing;

namespace Processor.SKNormalizer;

/// <summary>
/// The whitelist handed out for a role whose root the step payload's <c>whitelists</c> does not name.
/// Every lookup is a payload defect.
/// <para>
/// <b>It fails rather than admitting or refusing, and that is the whole design.</b> Refusing every
/// field would cancel every document of a step whose root was merely forgotten, and in the logs
/// that reads exactly like a correctly-configured empty whitelist — the one outcome nothing
/// downstream can tell apart. Admitting every field would silently disable the gate a step asked
/// for. Failing says which of the three actually happened.
/// </para>
/// <para>
/// <b>It fails on use, not on construction, and that is why the other handlers still work.</b>
/// Sample and AlphaBeta read no role, so their steps carry no <c>whitelists</c> and must keep
/// running; only a handler that reaches for a role's list discovers its root is missing. Checking in
/// the processor instead would refuse those steps for a field they do not have.
/// </para>
/// <para>
/// <b>The message names the role</b>, because once a payload carries several roots "no root" is not
/// enough to say which line of it to add.
/// </para>
/// </summary>
internal sealed class UnconfiguredFieldWhitelist(string role, string? reason = null) : IFieldWhitelist
{
    public bool TryGet(string field, out string? value)
        => throw new FailedException(reason ?? (
            $"step payload rejected: this handler checks a field against the '{role}' whitelist, but "
            + $"the payload's whitelists names no root for it. Bind a cache to the workflow and put "
            + $"that cache's root under whitelists.{role} on the step payload — the root alone, not an "
            + "address."));

    /// <summary>
    /// The whitelist for a role whose root carries a colon. The address is built by concatenation, so
    /// such a root would read another dictionary's entries; the schema refuses it at Start, and this
    /// is the second line for a payload that slipped past.
    /// </summary>
    public static UnconfiguredFieldWhitelist ColonInRoot(string role, string root)
        => new(role,
            $"step payload rejected: whitelists.{role} names the root '{root}' for the '{role}' "
            + "whitelist, but a root must not contain ':'. Name the cache's root alone, not an address.");
}
