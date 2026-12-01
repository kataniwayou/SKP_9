/**
 * One failure line in Output, worded so that it can be pasted as it is into the Chat (or sent there with Ask chat)
 * and the chat can resolve it [user, 2026-12-01]:
 *
 *   <what failed> · <kind> <name> <version> [id <id>] — <reason>. Fix: <fix>
 *
 * The id is the entity's own: the chat finds it by id, never by a name that two things may share. A fix only the user
 * can do (reload the page, reach BaseAPI) says so, and the chat does not attempt it. Output shows the id collapsed;
 * the text keeps it whole, so a copied line carries it.
 */

/** The entity a failure is about. */
export interface FailRef { kind: string; name: string; version?: string | null; id: string }

export const USER_ONLY = '(yours: the chat cannot do this)';

/** `[id …]` in a line: Output collapses it, the chat reads it. */
export const ID_MARK = /\[id ([^\]\s]+)\]/g;

export const refText = (r: FailRef): string => `${r.kind} ${r.name}${r.version ? ` ${r.version}` : ''} [id ${r.id}]`;

const trim = (s: string): string => s.trim().replace(/[.\s]+$/, '');

export interface Failure {
  /** What failed: "Save refused", "Start failed", … */
  what: string;
  ref?: FailRef | undefined;
  reason: string;
  fix: string;
  /** 'user' when the chat has no way to do the fix. */
  by?: 'chat' | 'user';
}

export function failLine({ what, ref, reason, fix, by = 'chat' }: Failure): string {
  return `${what}${ref ? ` · ${refText(ref)}` : ''} — ${trim(reason)}. Fix: ${trim(fix)}${by === 'user' ? ` ${USER_ONLY}` : ''}`;
}
