namespace Processor.SKNormalizer;

/// <summary>
/// The whitelists one dispatch can read, by role. A handler asks for the list that checks one of its
/// fields — <c>artist</c>, <c>album</c> — by the role name it hard-codes, and never sees a root.
/// <para>
/// <b>Roles, not positions and not roots.</b> The role is the handler's knowledge (which field it
/// checks); the root is the operator's (which cache holds the approved values). Keeping the two on
/// opposite sides of this interface is what lets one handler read any number of lists without a
/// swapped pair silently checking artists against albums.
/// </para>
/// <para>
/// <b>Built per dispatch, like <see cref="IFieldWhitelist"/>.</b> The role → root map lives on the
/// step payload, so it differs between two steps of the same workflow and between two workflows
/// sharing a processor.
/// </para>
/// </summary>
public interface IWhitelists
{
    /// <summary>
    /// The whitelist for <paramref name="role"/>. Never null: a role the payload names no root for
    /// returns a list that fails on first use, as a payload defect naming the role.
    /// </summary>
    IFieldWhitelist For(string role);
}
