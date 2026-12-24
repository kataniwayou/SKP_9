import type { Id } from '../model/graph';
import { deepEqual, type BoardState } from './board';
import type { BoardTable } from './changes';

/**
 * The git pattern [user, 2026-12-01; spec 2026-12-01-acto-fetch-merge-push-design.md]: the board as edited (`mine`) is
 * merged with BaseAPI now (`theirs`) against the rows Acto last read (`base`, the common ancestor), field by field.
 * A field only one side changed takes that side; both changed it the same way, that value; both changed it differently,
 * a conflict. Layout (a place, a bend) is last-write-wins: mine, never a conflict.
 */

const TABLES: readonly BoardTable[] = ['workflows', 'steps', 'caches', 'assignments', 'processors', 'schemas'];
/** BaseAPI's bookkeeping: always theirs, never compared. */
const THEIRS_ONLY = new Set(['updatedAt', 'createdAt', 'createdBy', 'updatedBy', 'audit', 'itemCount']);
/** Unsaved item edits are the designer's alone. */
const MINE_ONLY = new Set(['itemEdits']);
/** Id lists merge as sets: theirs, plus what I added, minus what I removed. */
const ID_LISTS = new Set(['nextStepIds', 'entryStepIds', 'assignmentIds', 'cacheIds']);
/** Maps merge per key. */
const MAPS = new Set(['entryCrons', 'bends', 'cacheBends', 'entryBends', 'points', 'entryPoints', 'cachePoints']);
/** Layout: when both sides changed it, mine wins (last write wins), no conflict. */
const LAYOUT = new Set(['at', 'bends', 'cacheBends', 'entryBends', 'points', 'entryPoints', 'cachePoints']);

export interface FieldConflict { field: string; mine: unknown; theirs: unknown }
/**
 * fields: both sides changed these fields differently. gone: BaseAPI deleted the row, the board changed it.
 * deletedHere: the board deleted the row, BaseAPI changed it.
 */
export interface Conflict { table: BoardTable; id: Id; why: 'fields' | 'gone' | 'deletedHere'; fields: FieldConflict[] }
export interface Merged {
  base: BoardState;
  present: BoardState;
  conflicts: Conflict[];
  /** Rows the merge changed on the board (brought in from BaseAPI): created, changed or deleted elsewhere. */
  fromElsewhere: number;
}

type Row = Record<string, unknown>;

/** The row's fields without BaseAPI's bookkeeping and the designer's item edits: what "changed" means. */
const fieldsOf = (r: Row): Row => Object.fromEntries(Object.entries(r).filter(([k]) => !THEIRS_ONLY.has(k) && !MINE_ONLY.has(k)));
export const sameFields = (a: Row, b: Row): boolean => deepEqual(fieldsOf(a), fieldsOf(b));

function mergeIds(b: unknown, m: unknown, t: unknown): unknown {
  const B = Array.isArray(b) ? (b as Id[]) : [], M = Array.isArray(m) ? (m as Id[]) : [], T = Array.isArray(t) ? (t as Id[]) : [];
  if (deepEqual(B, M)) return t;
  if (deepEqual(B, T)) return m;
  const removed = new Set(B.filter((x) => !M.includes(x)));
  const added = M.filter((x) => !B.includes(x));
  const out = T.filter((x) => !removed.has(x));
  for (const x of added) if (!out.includes(x)) out.push(x);
  return out;
}

/** One value by the field rule; `layout` resolves a both-changed to mine. Answers the value and whether it is a conflict. */
function pick(b: unknown, m: unknown, t: unknown, layout: boolean): { v: unknown; clash: boolean } {
  if (deepEqual(m, b)) return { v: t, clash: false };
  if (deepEqual(t, b) || deepEqual(m, t)) return { v: m, clash: false };
  return { v: m, clash: !layout };
}

function mergeMap(name: string, b: unknown, m: unknown, t: unknown, out: FieldConflict[]): unknown {
  if (m === undefined && t === undefined) return undefined;
  if (deepEqual(m, b)) return t;
  if (deepEqual(t, b)) return m;
  const B = (b ?? {}) as Row, M = (m ?? {}) as Row, T = (t ?? {}) as Row;
  const res: Row = {};
  for (const k of new Set([...Object.keys(B), ...Object.keys(M), ...Object.keys(T)])) {
    const { v, clash } = pick(B[k], M[k], T[k], LAYOUT.has(name));
    if (clash) out.push({ field: `${name}.${k}`, mine: M[k], theirs: T[k] });
    if (v !== undefined) res[k] = v;
  }
  return res;
}

/** A row both sides hold, merged; `theirs` values come from `placed` (BaseAPI's row with the board's placement). */
export function mergeRow(b: Row, m: Row, t: Row, placed: Row = t): { row: Row; conflicts: FieldConflict[] } {
  const conflicts: FieldConflict[] = [];
  const row: Row = {};
  for (const k of new Set([...Object.keys(b), ...Object.keys(m), ...Object.keys(t)])) {
    let v: unknown;
    if (k === 'id') v = m.id;
    else if (THEIRS_ONLY.has(k)) v = t[k];
    else if (MINE_ONLY.has(k)) v = m[k] ?? t[k];
    else if (ID_LISTS.has(k)) v = mergeIds(b[k], m[k], t[k]);
    else if (MAPS.has(k)) v = mergeMap(k, b[k], m[k], t[k], conflicts);
    else {
      const r = pick(b[k], m[k], t[k], LAYOUT.has(k));
      if (r.clash) conflicts.push({ field: k, mine: m[k], theirs: t[k] });
      v = r.v;
    }
    // a value taken from BaseAPI's row comes with the board's placement of it
    if (k in placed && deepEqual(v, t[k])) v = placed[k];
    if (v !== undefined) row[k] = v;
  }
  return { row, conflicts };
}

/**
 * The board (`mine`, made against `base`) merged with BaseAPI now (`theirs`; `placed` = theirs with the board's placement).
 * A row merged without conflict takes theirs' stamp in the new base, so the push is checked against what was just read.
 * A conflicting row keeps the old base row (its stamp would be refused anyway), and the board holds mine until the
 * designer takes theirs (Take stored) or keeps mine (Keep mine).
 */
export function mergeBoards(base: BoardState, mine: BoardState, theirs: BoardState, placed: BoardState = theirs): Merged {
  const nb = {} as Record<BoardTable, Record<Id, Row>>;
  const np = {} as Record<BoardTable, Record<Id, Row>>;
  const conflicts: Conflict[] = [];
  let fromElsewhere = 0;
  for (const table of TABLES) {
    const B = base[table] as unknown as Record<Id, Row>, M = mine[table] as unknown as Record<Id, Row>;
    const T = theirs[table] as unknown as Record<Id, Row>, P = placed[table] as unknown as Record<Id, Row>;
    const bt: Record<Id, Row> = {}, pt: Record<Id, Row> = {};
    const ids = new Set([...Object.keys(B), ...Object.keys(M), ...Object.keys(T)]);
    for (const id of ids) {
      const b = B[id], m = M[id], t = T[id], p = P[id] ?? t;
      if (!b && !m) { bt[id] = t!; pt[id] = p!; fromElsewhere++; continue; } // created elsewhere
      if (!b) { pt[id] = m!; if (t) bt[id] = t; continue; } // created (or brought back) here
      if (!m) { // deleted here
        if (!t) continue; // and gone there too
        if (sameFields(b, t)) bt[id] = t; // my delete goes out with their stamp
        else { bt[id] = b; conflicts.push({ table, id, why: 'deletedHere', fields: [] }); }
        continue;
      }
      if (!t) { // deleted elsewhere
        if (sameFields(b, m)) { fromElsewhere++; continue; } // untouched here: it goes
        bt[id] = b; pt[id] = m; conflicts.push({ table, id, why: 'gone', fields: [] });
        continue;
      }
      const r = mergeRow(b, m, t, p);
      if (r.conflicts.length) { bt[id] = b; conflicts.push({ table, id, why: 'fields', fields: r.conflicts }); }
      else bt[id] = t;
      pt[id] = r.row;
      if (!sameFields(r.row, m)) fromElsewhere++;
    }
    nb[table] = bt; np[table] = pt;
  }
  return { base: nb as unknown as BoardState, present: np as unknown as BoardState, conflicts, fromElsewhere };
}
