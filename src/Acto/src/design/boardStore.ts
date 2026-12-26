import { useSyncExternalStore } from 'react';
import type { Id } from '../model/graph';
import { failLine } from '../output/failure';
import type { OutputStore } from '../output/outputStore';
import { deepEqual, type BoardState, type Edit } from './board';
import { affectedWorkflows, changedKeys } from './changes';
import { withoutWorkflow } from './edits';
import { canRedo, canUndo, commit, historyOf, redo, undo, type History } from './history';
import type { BoardTable } from './changes';
import { mergeBoards, type Conflict, type FieldConflict, type Merged } from './merge';

const KEY = 'acto.board';

/**
 * A row the designer must decide on: Save was refused on it (409 changed elsewhere, 404 gone), or the merge with BaseAPI found
 * a conflict on it [user, 2026-12-01] — `why` and the conflicting `fields` then say which.
 */
export interface StaleRow { table: BoardTable; id: Id; why?: Conflict['why']; fields?: FieldConflict[] }

/**
 * Why the board's present last changed [user, 2026-11-25]: the ghost store makes ghosts only of what an `edit` (a delete,
 * say) or a `redo` of one took off the board, never of what an `undo` or a `discard` took back. `other`: a load, a Save's
 * re-read, a workflow dropped after BaseAPI deleted it. `move`: a line's end moved [user, 2026-12-26]; the line is still there, so
 * its old place is no ghost.
 */
export type ChangeCause = 'edit' | 'move' | 'undo' | 'redo' | 'discard' | 'other';
export const SAVING_REFUSAL = 'Saving — wait for it to finish';

export interface BoardStore {
  /**
   * base = b (BaseAPI's rows as read); the present starts as `present` (default b) with an empty history, so what differs
   * (placement's locations, say) is unsaved and goes out with the next Save, and no undo returns it. A session draft (key
   * `acto.board`: the unsaved board and the base it was made against) is replayed onto them: only the designer's changes
   * (draft base vs. draft present) are taken over, each with the stamp the draft read; every other row is the fresh one.
   * Undo history is not restored across a reload.
   */
  load(b: BoardState, present?: BoardState): void;
  state(): BoardState;
  base(): BoardState;
  /** Refused while saving. */
  edit(fn: (b: BoardState) => BoardState, merge?: string): void;
  /** A refusal goes to Output as a warning. */
  editOrRefuse(fn: (b: BoardState) => Edit, why?: 'edit' | 'move'): void;
  /**
   * A layout change that is not an undo step [user, 2026-11-26]: `fn` is applied to the present and to every past and future
   * state (so no undo brings the old places back), never to the base. It is unsaved and goes out with the next Save.
   */
  place(fn: (b: BoardState) => BoardState): void;
  undo(): void;
  redo(): void;
  canUndo(): boolean;
  canRedo(): boolean;
  /** changedKeys(base, present). */
  unsaved(): Set<string>;
  saving(): boolean;
  setSaving(on: boolean): void;
  /** Save's outcome is unknown (its answer was lost): Save is refused and no draft is kept until the next load. */
  saveBlocked(): boolean;
  blockSave(): void;
  /** base = present = fresh; history and draft cleared; failures cleared. */
  saved(fresh: BoardState): void;
  /**
   * Discard [user, 2026-11-25]: the present goes back to `present` (default: the base, BaseAPI's rows as read) as one undoable
   * edit, so the unsaved count drops and Ctrl+Z brings the changes back. Save's failures and the stale list go with the changes
   * they were about. Refused while saving; a board with nothing unsaved is left alone. Answers how many changes were discarded.
   */
  discard(present?: BoardState): number;
  /** withoutWorkflow on base and every history state; consecutive equal states merged. With `deletedAssignments` the base loses exactly those assignment rows. */
  dropWorkflow(id: Id, deletedAssignments?: Id[]): void;
  /**
   * Remove [user, 2026-12-17]: what BaseAPI just deleted leaves the base and every undo state (`fn` on each, consecutive equal
   * states merged), so it is not unsaved, no undo brings it back, and the other unsaved edits stay as they were.
   */
  dropRemoved(fn: (b: BoardState) => BoardState): void;
  problems(wf: Id): number;
  setProblems(wf: Id, n: number): void;
  /** Key as changedKeys → BaseAPI's message. */
  failures(): Map<string, string>;
  setFailures(f: Map<string, string>): void;
  /** Rows Save was refused on because they changed elsewhere (409) or are gone (404). */
  stale(): readonly StaleRow[];
  setStale(rows: readonly StaleRow[]): void;
  /**
   * Takes BaseAPI's version (from `fresh`) of every stale row: the base gets its stored row (and stamp), and the present
   * gets it too as one undoable edit, so the designer's change to it is dropped; a row gone from `fresh` leaves both.
   * Clears the stale list and those rows' failures.
   */
  takeStored(fresh: BoardState, ids?: readonly Id[]): void;
  /**
   * Keeps the designer's version of every stale row (or those `ids`) [user, 2026-12-01]: the base takes BaseAPI's row and stamp
   * from `fresh`, the board keeps mine, so the next Save overwrites theirs. A row gone from BaseAPI cannot be kept (it stays
   * stale); answers the rows kept.
   */
  keepMine(fresh: BoardState, ids?: readonly Id[]): StaleRow[];
  /**
   * The fetch-and-merge step of every Save [user, 2026-12-01]: the board and every undo state merged with BaseAPI now
   * (`fresh`; `placed` = fresh with the board's placement) against the base; the base becomes what was read. Conflicts become
   * the stale list (mine kept on the board meanwhile). Refused while saving is the caller's to check.
   */
  merge(fresh: BoardState, placed?: BoardState): Merged;
  /** Why the present last changed. */
  lastCause(): ChangeCause;
  /**
   * Hears every merge with BaseAPI (a load over a draft, a pull) before the board shows it: `from` = the rows the draft was
   * made against, `to` = BaseAPI as read. The ghost store merges its snapshots the same way [user, 2026-12-01].
   */
  onRebase(fn: (from: BoardState, to: BoardState) => void): () => void;
  subscribe(fn: () => void): () => void;
}

const isObj = (v: unknown): v is Record<string, unknown> => !!v && typeof v === 'object' && !Array.isArray(v);
const isBoard = (v: unknown): v is BoardState =>
  isObj(v) && ['workflows', 'steps', 'caches', 'assignments', 'processors', 'schemas'].every((k) => isObj(v[k]));

/** The session draft: the unsaved board and the base it was diffed against. Nothing else (no undo history). */
interface Draft { base: BoardState; present: BoardState }

/** An old draft's rows: no entryCrons reads as {} (no entry of its own cron), and a legacy workflow cronExpression (removed 2026-11-24) is dropped. */
function withEntryCrons(b: BoardState): BoardState {
  return {
    ...b,
    workflows: Object.fromEntries(Object.entries(b.workflows).map(([id, w]) => {
      const { cronExpression: _legacy, ...rest } = w as typeof w & { cronExpression?: unknown };
      return [id, rest.entryCrons ? rest : { ...rest, entryCrons: {} }];
    })),
  };
}

/** An old draft's caches: the items text (removed 2026-11-26) is dropped, and no itemCount/itemEdits reads as none. */
function withItemEdits(b: BoardState): BoardState {
  return {
    ...b,
    caches: Object.fromEntries(Object.entries(b.caches).map(([id, c]) => {
      const { items: _legacy, ...rest } = c as typeof c & { items?: unknown };
      return [id, {
        ...rest,
        itemCount: typeof rest.itemCount === 'number' ? rest.itemCount : 0,
        itemEdits: isObj(rest.itemEdits) ? rest.itemEdits : { set: {}, removed: [] },
      }];
    })),
  };
}

/**
 * The caches whose old-draft `items` text (removed 2026-11-26) differs between the draft's base and present: unsaved item
 * edits from before the update, which withItemEdits drops. Named by the cache's name (its id when it has none).
 */
export function lostItemEdits(base: BoardState, present: BoardState): string[] {
  const lost: string[] = [];
  for (const [id, c] of Object.entries(present.caches)) {
    const now = (c as { items?: unknown }).items;
    const was = (base.caches[id] as { items?: unknown } | undefined)?.items;
    if (now === undefined && was === undefined) continue;
    if (!deepEqual(now, was)) lost.push((c as { name?: string }).name || id);
  }
  return lost;
}

function readDraft(session: Storage | null): (Draft & { lostItems: string[] }) | null {
  try {
    const raw = session?.getItem(KEY);
    if (!raw) return null;
    const d: unknown = JSON.parse(raw);
    if (!isObj(d) || !isBoard(d.base) || !isBoard(d.present)) return null;
    return {
      base: withItemEdits(withEntryCrons(d.base)),
      present: withItemEdits(withEntryCrons(d.present)),
      lostItems: lostItemEdits(d.base, d.present),
    };
  } catch {
    return null;
  }
}

const KIND_OF: Record<BoardTable, string> = {
  workflows: 'workflow', steps: 'step', caches: 'cache', assignments: 'assignment', processors: 'processor', schemas: 'schema',
};

/**
 * The draft (draft.base vs. draft.present) merged field by field onto a fresh read (`base` as read, `present` as placed)
 * [user, 2026-12-01: the git pattern]: a field the designer changed is theirs to keep, every other field is the fresh one, so
 * a row changed elsewhere shows its new fields. A row merged clean takes the fresh stamp; a conflicting row keeps the draft's.
 */
export function rebaseDraft(draft: Draft, base: BoardState, present: BoardState): Draft & { conflicts: Conflict[] } {
  const m = mergeBoards(draft.base, draft.present, base, present);
  return { base: m.base, present: m.present, conflicts: m.conflicts };
}

/** `mine` with theirs on each conflicting field (`a` or a map key `a.k`). */
function theirsOn(mine: Record<string, unknown>, theirs: Record<string, unknown>, fields: readonly FieldConflict[]): Record<string, unknown> {
  const out: Record<string, unknown> = { ...mine };
  for (const { field } of fields) {
    const dot = field.indexOf('.');
    if (dot < 0) { out[field] = theirs[field]; continue; }
    const name = field.slice(0, dot), key = field.slice(dot + 1);
    const map = { ...((out[name] ?? {}) as Record<string, unknown>) };
    const v = (theirs[name] as Record<string, unknown> | undefined)?.[key];
    if (v === undefined) delete map[key]; else map[key] = v;
    out[name] = map;
  }
  return out;
}

const staleOf = (c: Conflict): StaleRow => ({ table: c.table, id: c.id, why: c.why, fields: c.fields });

/** Compresses runs of equal neighbours: the earlier of two equal past states goes, the later of two equal future states. */
function compact(h: History<BoardState>): History<BoardState> {
  const past: BoardState[] = [];
  const seq = [...h.past, h.present];
  for (let i = 0; i < h.past.length; i++) if (!deepEqual(seq[i], seq[i + 1])) past.push(seq[i]!);
  const future: BoardState[] = [];
  let prev = h.present;
  for (const s of h.future) { if (!deepEqual(prev, s)) future.push(s); prev = s; }
  return { past, present: h.present, future, merge: h.merge };
}

export function createBoardStore(output: OutputStore, session: Storage | null): BoardStore {
  let base: BoardState = { workflows: {}, steps: {}, caches: {}, assignments: {}, processors: {}, schemas: {} };
  let history: History<BoardState> = historyOf(base);
  let saving = false;
  let problems = new Map<Id, number>();
  let failures = new Map<string, string>();
  let stale: readonly StaleRow[] = [];
  let draftFailed = false;
  let blocked = false;
  let unsavedFor: { base: BoardState; present: BoardState; keys: Set<string> } | null = null;
  let cause: ChangeCause = 'other';
  const subs = new Set<() => void>();
  const rebaseSubs = new Set<(from: BoardState, to: BoardState) => void>();

  const dropDraft = () => { try { session?.removeItem(KEY); } catch { /* blocked storage: nothing to drop */ } };
  /** The draft is `{ base, present }` while the board has unsaved changes, and no key when it is clean. */
  const writeDraft = () => {
    try {
      // while Save's outcome is unknown, a reload must start from BaseAPI's rows: no draft that could re-send the creates
      if (blocked || store.unsaved().size === 0) session?.removeItem(KEY);
      else session?.setItem(KEY, JSON.stringify({ base, present: history.present } satisfies Draft));
    } catch (e) {
      // a draft that could not be written must not leave an older one behind to be restored
      dropDraft();
      if (draftFailed) return;
      draftFailed = true;
      output.log(failLine({ what: 'Unsaved work is no longer kept across refresh', reason: e instanceof Error ? e.message : String(e), fix: 'push the unsaved changes before a refresh' }), 'error');
    }
  };
  const notify = () => subs.forEach((f) => f());
  const setHistory = (h: History<BoardState>, why: ChangeCause) => {
    if (h === history) return;
    cause = why;
    // a count is what the last dry run found on a workflow not changed since: an edit that touches it clears it [user, 2026-11-23]
    if (problems.size > 0 && h.present !== history.present) {
      const touched = affectedWorkflows(history.present, h.present).filter((id) => problems.has(id));
      if (touched.length) { problems = new Map(problems); for (const id of touched) problems.delete(id); }
    }
    history = h;
    writeDraft();
    notify();
  };
  const refuseWhileSaving = (): boolean => {
    if (!saving) return false;
    output.log(SAVING_REFUSAL, 'warn');
    return true;
  };

  const store: BoardStore = {
    load(b, present = b) {
      const draft = readDraft(session);
      if (draft?.lostItems.length) {
        output.log(failLine({ what: 'Unsaved item edits lost', reason: `the item edits to ${draft.lostItems.join(', ')} from before the update could not be kept`, fix: 'make those item edits again', by: 'user' }), 'error');
      }
      if (draft) rebaseSubs.forEach((f) => f(draft.base, b));
      const start = draft ? rebaseDraft(draft, b, present) : { base: b, present, conflicts: [] };
      base = start.base;
      history = historyOf(start.present);
      cause = 'other';
      unsavedFor = null;
      blocked = false;
      stale = start.conflicts.map(staleOf);
      failures = new Map();
      // no draft: nothing of the designer's to keep (placement is redone on every load); a stale or old-shaped key goes
      if (draft) writeDraft(); else dropDraft();
      notify();
    },
    state: () => history.present,
    base: () => base,
    edit(fn, merge) {
      if (refuseWhileSaving()) return;
      setHistory(commit(history, fn(history.present), merge), 'edit');
    },
    editOrRefuse(fn, why = 'edit') {
      if (refuseWhileSaving()) return;
      const res = fn(history.present);
      if ('refused' in res) output.log(res.refused, 'warn');
      else setHistory(commit(history, res.state), why);
    },
    place(fn) {
      const next: History<BoardState> = { past: history.past.map(fn), present: fn(history.present), future: history.future.map(fn), merge: history.merge };
      if (deepEqual(next.present, history.present) && next.past.every((s, i) => s === history.past[i] || deepEqual(s, history.past[i]))) return;
      setHistory(next, 'other');
    },
    undo() { if (!refuseWhileSaving()) setHistory(undo(history), 'undo'); },
    redo() { if (!refuseWhileSaving()) setHistory(redo(history), 'redo'); },
    canUndo: () => canUndo(history),
    canRedo: () => canRedo(history),
    unsaved() {
      if (!unsavedFor || unsavedFor.base !== base || unsavedFor.present !== history.present) {
        unsavedFor = { base, present: history.present, keys: changedKeys(base, history.present) };
      }
      return unsavedFor.keys;
    },
    saving: () => saving,
    setSaving(on) { if (saving !== on) { saving = on; notify(); } },
    saveBlocked: () => blocked,
    blockSave() { blocked = true; dropDraft(); notify(); },
    saved(fresh) {
      base = fresh;
      blocked = false;
      history = historyOf(fresh);
      cause = 'other';
      failures = new Map();
      stale = [];
      unsavedFor = null;
      writeDraft();
      notify();
    },
    discard(present = base) {
      if (refuseWhileSaving()) return 0;
      const n = store.unsaved().size;
      if (n === 0) return 0;
      failures = new Map();
      stale = [];
      // already there (only the startup placement is unsaved): nothing to discard
      if (deepEqual(present, history.present)) { notify(); return 0; }
      setHistory(commit(history, present), 'discard');
      return n - store.unsaved().size;
    },
    dropWorkflow(id, deletedAssignments) {
      // with an explicit list the board loses exactly the rows BaseAPI deleted (plus this workflow's own never-saved rows no
      // other workflow links); a row another workflow still links in a state stays there
      const gone = deletedAssignments ? new Set(deletedAssignments) : null;
      const drop = (s: BoardState): BoardState => {
        if (!gone) return withoutWorkflow(s, id);
        const w = s.workflows[id];
        const workflows = { ...s.workflows };
        delete workflows[id];
        const mine = new Set(w?.assignmentIds ?? []);
        const keep = Object.fromEntries(Object.entries(s.assignments).filter(([k, a]) =>
          !gone.has(k) && !(mine.has(k) && a.updatedAt === null && !Object.values(workflows).some((o) => o.assignmentIds.includes(k)))));
        return { ...s, workflows, assignments: keep };
      };
      base = drop(base);
      setHistory(compact({ past: history.past.map(drop), present: drop(history.present), future: history.future.map(drop), merge: history.merge }), 'other');
      // base may have changed even when the history did not
      writeDraft();
      notify();
    },
    dropRemoved(fn) {
      base = fn(base);
      setHistory(compact({ past: history.past.map(fn), present: fn(history.present), future: history.future.map(fn), merge: history.merge }), 'other');
      writeDraft();
      notify();
    },
    problems: (wf) => problems.get(wf) ?? 0,
    setProblems(wf, n) {
      if ((problems.get(wf) ?? 0) === n) return;
      problems = new Map(problems);
      if (n === 0) problems.delete(wf); else problems.set(wf, n);
      notify();
    },
    failures: () => failures,
    setFailures(f) { failures = f; notify(); },
    stale: () => stale,
    setStale(rows) { stale = rows; notify(); },
    takeStored(fresh, ids) {
      if (refuseWhileSaving() || stale.length === 0) return;
      const rows = ids ? stale.filter((r) => ids.includes(r.id)) : stale;
      if (rows.length === 0) return;
      // the designer's item edits are not field edits and are not stale: the present keeps them on the stored row
      const take = (s: BoardState, keepItems = false): BoardState => {
        const out = { ...s } as Record<BoardTable, Record<Id, unknown>>;
        for (const { table, id, why, fields } of rows) {
          const rows = { ...out[table] };
          const row = (fresh[table] as Record<Id, unknown>)[id];
          const mine = rows[id] as Record<string, unknown> | undefined;
          if (row === undefined) delete rows[id];
          // a field conflict: theirs on exactly the conflicting fields, my other changes to the row kept (as git resolves a hunk)
          else if (keepItems && why === 'fields' && fields?.length && mine) rows[id] = theirsOn(mine, row as Record<string, unknown>, fields);
          else if (keepItems && table === 'caches' && (s.caches[id] !== undefined)) rows[id] = { ...(row as object), itemEdits: s.caches[id]!.itemEdits };
          else rows[id] = row;
          out[table] = rows;
        }
        return out as unknown as BoardState;
      };
      base = take(base);
      failures = new Map([...failures].filter(([k]) => !rows.some((r) => k === `${KIND_OF[r.table]}:${r.id}`)));
      stale = stale.filter((r) => !rows.includes(r));
      unsavedFor = null;
      const next = take(history.present, true);
      if (deepEqual(next, history.present)) { writeDraft(); notify(); }
      else setHistory(commit(history, next), 'edit');
    },
    keepMine(fresh, ids) {
      if (refuseWhileSaving()) return [];
      const rows = (ids ? stale.filter((r) => ids.includes(r.id)) : stale)
        .filter((r) => (fresh[r.table] as Record<Id, unknown>)[r.id] !== undefined);
      if (rows.length === 0) return [];
      const nb = { ...base } as Record<BoardTable, Record<Id, unknown>>;
      for (const { table, id } of rows) nb[table] = { ...nb[table], [id]: (fresh[table] as Record<Id, unknown>)[id] };
      base = nb as unknown as BoardState;
      failures = new Map([...failures].filter(([k]) => !rows.some((r) => k === `${KIND_OF[r.table]}:${r.id}`)));
      stale = stale.filter((r) => !rows.includes(r));
      unsavedFor = null;
      writeDraft();
      notify();
      return rows;
    },
    merge(fresh, placed = fresh) {
      rebaseSubs.forEach((f) => f(base, fresh));
      const m = mergeBoards(base, history.present, fresh, placed);
      // nothing changed elsewhere: the board stays exactly as it is (same objects, same history)
      if (m.conflicts.length === 0 && deepEqual(m.present, history.present) && deepEqual(m.base, base)) {
        if (stale.length || failures.size) { stale = []; failures = new Map(); notify(); }
        return { ...m, present: history.present, base };
      }
      // every undo state is merged the same way, so an undo never brings back a field changed elsewhere (conflicts: mine)
      const one = (s: BoardState) => (s === history.present ? m.present : mergeBoards(base, s, fresh, placed).present);
      const next = compact({ past: history.past.map(one), present: m.present, future: history.future.map(one), merge: history.merge });
      base = m.base;
      stale = m.conflicts.map(staleOf);
      failures = new Map();
      unsavedFor = null;
      cause = 'other';
      history = next;
      writeDraft();
      notify();
      return m;
    },
    lastCause: () => cause,
    onRebase(fn) { rebaseSubs.add(fn); return () => { rebaseSubs.delete(fn); }; },
    subscribe(fn) { subs.add(fn); return () => { subs.delete(fn); }; },
  };
  return store;
}

export function useBoardState(store: BoardStore): BoardState {
  return useSyncExternalStore(store.subscribe, store.state);
}
