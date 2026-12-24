import type { Id } from '../model/graph';
import { CLASSIC } from '../board/points';
import type { BoardState } from './board';

/**
 * Point roles [user, 2026-12-24: "when user attach card contact point the specific point become input point ... if wire
 * getting out from contact point it become output point"; "one role per point"]. Only a step's points have a role: a wire
 * leaving makes its point an output, a wire or an entry arrow arriving makes its point an input. Worked out from the lines
 * on the board, never stored, so a role is settled only once a line is joined at both ends, and a point is free again once
 * its last line is gone. A cache line has no direction and gives no role [user, 2026-12-24]. `both` only on a board that
 * came that way from BaseAPI: it draws no mark, and new lines are refused there.
 */
export type PointRole = 'in' | 'out' | 'both';

const SIDE_NAMES = ['right', 'bottom', 'left', 'top'] as const;
const sideName = (side: number) => SIDE_NAMES[((side % 4) + 4) % 4]!;
const stepLabel = (b: BoardState, id: Id) => `Step "${b.steps[id]?.name ?? id}"`;

/** Each step's used points and their roles, from the wires and entry arrows on the board (draft points of deleted lines do not count). */
export function stepPointRoles(b: BoardState): Map<Id, Map<number, PointRole>> {
  const roles = new Map<Id, Map<number, PointRole>>();
  const give = (step: Id, point: number, role: 'in' | 'out') => {
    if (!b.steps[step]) return;
    const m = roles.get(step) ?? new Map<number, PointRole>();
    const had = m.get(point);
    m.set(point, had === undefined || had === role ? role : 'both');
    roles.set(step, m);
  };
  for (const s of Object.values(b.steps)) {
    for (const to of s.nextStepIds) {
      const p = s.points?.[to];
      give(s.id, p?.from ?? CLASSIC.wire.from, 'out');
      give(to, p?.to ?? CLASSIC.wire.to, 'in');
    }
  }
  for (const w of Object.values(b.workflows)) {
    for (const step of w.entryStepIds) give(step, w.entryPoints?.[step]?.to ?? CLASSIC.entry.to, 'in');
  }
  return roles;
}

/** The refusal of a drag out of an input point, by the step's name (the board says it the moment such a drag starts). */
export const inputPointRefusal = (stepName: string, point: number) => `Step "${stepName}": its ${sideName(point)} point is an input; a line cannot leave from it.`;
const leaveRefusal = (b: BoardState, step: Id, point: number) => inputPointRefusal(b.steps[step]?.name ?? step, point);
const enterRefusal = (b: BoardState, step: Id, point: number) => `${stepLabel(b, step)}: its ${sideName(point)} point is an output; a line cannot come into it.`;

/** Why a new wire `from` (at `fromPt`) → `to` (at `toPt`) breaks a point's role, or null when it may be drawn. */
export function wireRefusal(b: BoardState, from: Id, fromPt: number, to: Id, toPt: number): string | null {
  if (from === to && fromPt === toPt) return `${stepLabel(b, from)}: one point cannot be both an input and an output.`;
  const roles = stepPointRoles(b);
  const out = roles.get(from)?.get(fromPt);
  if (out === 'in' || out === 'both') return leaveRefusal(b, from, fromPt);
  const into = roles.get(to)?.get(toPt);
  if (into === 'out' || into === 'both') return enterRefusal(b, to, toPt);
  return null;
}

/** Why a new entry arrow into `step` at `toPt` breaks the point's role, or null when it may be drawn (a circle only sends). */
export function entryRefusal(b: BoardState, step: Id, toPt: number): string | null {
  const into = stepPointRoles(b).get(step)?.get(toPt);
  return into === 'out' || into === 'both' ? enterRefusal(b, step, toPt) : null;
}

/** The first step point used both ways on the board, as a refusal, or null when every point has one role. */
export function roleClash(b: BoardState): string | null {
  for (const [step, m] of stepPointRoles(b)) {
    for (const [point, role] of m) if (role === 'both') return `${stepLabel(b, step)}: its ${sideName(point)} point would be both an input and an output.`;
  }
  return null;
}

/**
 * The first step point `after` uses both ways that `before` did not, as a refusal, or null. A point that was already both
 * (a board that came that way from BaseAPI) is tolerated; a change that makes a new one is not: a restored ghost line, a
 * chat point move, or a pull that merged someone else's line onto a point mine now uses the other way.
 */
export function newRoleClash(before: BoardState, after: BoardState): string | null {
  const was = stepPointRoles(before);
  for (const [step, m] of stepPointRoles(after)) {
    for (const [point, role] of m) {
      if (role === 'both' && was.get(step)?.get(point) !== 'both') return `${stepLabel(after, step)}: its ${sideName(point)} point would be both an input and an output.`;
    }
  }
  return null;
}
