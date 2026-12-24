import type { ApiError, ActoApi } from '../api/client';
import { describeError } from '../api/describeError';
import type { ModelApplyResultDto, ModelChangeResultDto } from '../api/types';
import { loadBoard } from '../board/loadBoard';
import { placeMissing } from '../board/placement';
import type { Id } from '../model/graph';
import { failLine, type FailRef } from '../output/failure';
import type { OutputStore } from '../output/outputStore';
import { withRefs } from '../output/problemLines';
import type { BoardState } from './board';
import { newRoleClash } from './roles';
import { SAVING_REFUSAL, type BoardStore, type StaleRow } from './boardStore';
import { affectedWorkflows, boardChanges, type ModelChange, type BoardTable } from './changes';
import { diagramSvg } from './diagramSvg';
import type { GhostStore } from './ghosts';
import type { LiveStore } from '../live/liveClient';

type Result = NonNullable<ModelApplyResultDto['results']>[number];

const KIND: Record<string, string> = {
  workflows: 'workflow', steps: 'step', caches: 'cache', assignments: 'assignment', processors: 'processor', schemas: 'schema',
};
export const kindOf = (table: string): string => KIND[table] ?? table;

/** The row's name on the first board that holds it; its id otherwise. */
export function nameOf(boards: BoardState[], table: string, id: Id): string {
  for (const b of boards) {
    const row = (b[table as BoardTable] as Record<Id, { name?: string }> | undefined)?.[id];
    if (row?.name) return row.name;
  }
  return id;
}

/** The row as a failure line names it: kind, name, version and id (the chat finds it by id). */
export function refOf(boards: BoardState[], table: string, id: Id): FailRef {
  for (const b of boards) {
    const row = (b[table as BoardTable] as Record<Id, { name?: string; version?: string }> | undefined)?.[id];
    if (row?.name) return { kind: kindOf(table), name: row.name, version: row.version ?? null, id };
  }
  return { kind: kindOf(table), name: id, id };
}

/** BaseAPI's problem JSON as one line: detail, else the joined field errors, else title. */
export function problemMessage(problem: unknown): string {
  if (!problem || typeof problem !== 'object') return typeof problem === 'string' && problem ? problem : 'refused';
  const p = problem as { title?: unknown; detail?: unknown; errors?: unknown };
  if (typeof p.detail === 'string' && p.detail) return p.detail;
  if (p.errors && typeof p.errors === 'object') {
    const all = Object.values(p.errors as Record<string, unknown>).flatMap((v) => (Array.isArray(v) ? v : [v]))
      .filter((m): m is string => typeof m === 'string' && m !== '');
    if (all.length) return all.join('; ');
  }
  return typeof p.title === 'string' && p.title ? p.title : 'refused';
}

/**
 * A 409 for a row changed since it was read: BaseAPI's own stale check (problem code `stale`). Any other 409 (a
 * duplicate of a unique value, say a cache's root, or a frozen schema definition) is a refusal with its own reason,
 * with no stored version to take [user, 2026-11-19: "fix the wording"].
 */
export const isStale = (r: Result): boolean =>
  r.status === 409 && !!r.problem && typeof r.problem === 'object' && (r.problem as { code?: unknown }).code === 'stale';

const num = (v: unknown): number => (typeof v === 'number' ? v : 0);
const obj = (v: unknown): Record<string, unknown> | null => (v && typeof v === 'object' ? (v as Record<string, unknown>) : null);

/** A cache's item ops are failures of the cache: keyed and named by it. */
const rowOf = (r: Result): { table: string; id: string } =>
  r.table === 'cache_items' ? { table: 'caches', id: r.id ?? '' } : { table: r.table ?? '', id: r.id ?? '' };

/** The Output line for one failed change result. */
export function failureText(r: Result, boards: BoardState[]): string {
  const row = rowOf(r);
  const name = nameOf(boards, row.table, row.id);
  if (r.table === 'cache_items') {
    // no stored version to take: the cache's item edits stay in the draft
    if (r.status === 404) return `${name} is gone — reload the board; its item edits were not saved`;
    return `${name}: items not saved — ${problemMessage(r.problem)}`;
  }
  if (isStale(r)) return `${name} changed elsewhere — Take stored drops your change to it`;
  if (r.status === 404) return `${kindOf(r.table ?? '')} ${name} is gone — Take stored drops your change to it`;
  return `${kindOf(row.table)} ${name}: ${problemMessage(r.problem)}`;
}

/**
 * The Output line for one failed change result, worded for the chat [user, 2026-12-01]: the row by kind, name, version
 * and id, BaseAPI's reason, and the fix.
 */
export function failureLine(r: Result, boards: BoardState[], what = 'Push refused'): string {
  const row = rowOf(r);
  const ref = refOf(boards, row.table, row.id);
  if (r.table === 'cache_items') {
    if (r.status === 404) return failLine({ what, ref, reason: 'the cache is gone from BaseAPI; its item edits were not saved', fix: 'reload the page', by: 'user' });
    return failLine({ what, ref, reason: `items not saved: ${withRefs(problemMessage(r.problem), boards)}`, fix: 'correct or remove the items it names, then push' });
  }
  if (isStale(r)) return failLine({ what, ref, reason: 'changed elsewhere since the board read it', fix: 'take the stored version (your change to it is dropped), then push' });
  if (r.status === 404) return failLine({ what, ref, reason: 'it is gone from BaseAPI', fix: 'take the stored version (your change to it is dropped), then push' });
  // BaseAPI's reason names rows by id: each one on the board is named in full [user, 2026-12-01]
  return failLine({ what, ref, reason: withRefs(problemMessage(r.problem), boards), fix: 'correct what the reason names, then push' });
}

/** Logs every failed result (failureLine); returns changedKeys-style key to the short message the board shows (failureText). */
export function reportFailures(results: ModelApplyResultDto['results'], boards: BoardState[], output: OutputStore, what?: string): Map<string, string> {
  const map = new Map<string, string>();
  for (const r of (results ?? []).filter((x) => x.ok === false)) {
    output.log(failureLine(r, boards, what), 'error');
    map.set(`${kindOf(rowOf(r).table)}:${r.id}`, failureText(r, boards));
  }
  return map;
}

/**
 * One line per cache with item ops, from the reports BaseAPI returned (append and remove combined). The report is
 * `unknown` in the schema: each count reads as 0 when absent.
 */
export function logItemReports(results: ModelApplyResultDto['results'], made: Record<string, string>, boards: BoardState[], output: OutputStore): void {
  const per = new Map<string, { added: number; overwritten: number; removed: number; repeated: number }>();
  for (const r of results ?? []) {
    const rep = obj(r.report);
    if (r.table !== 'cache_items' || r.ok === false || !rep || !r.id) continue;
    const e = per.get(r.id) ?? { added: 0, overwritten: 0, removed: 0, repeated: 0 };
    if (r.op === 'append') { e.added += num(rep.added); e.overwritten += num(rep.overwritten); }
    else if (r.op === 'remove') e.removed += num(rep.removed);
    else continue;
    e.repeated += num(rep.repeatedInBatch);
    per.set(r.id, e);
  }
  for (const [id, e] of per) {
    const client = Object.keys(made).find((k) => made[k] === id);
    const name = [id, made[id], client].map((i) => (i ? nameOf(boards, 'caches', i) : id)).find((n) => n !== id) ?? id;
    output.log(`${name}: ${e.added} added, ${e.overwritten} overwritten, ${e.removed} removed${e.repeated > 0 ? `, ${e.repeated} repeated` : ''}`, 'ok');
  }
}

/** Created rows take BaseAPI's ids: keys, own ids and every reference. */
export function remapIds(b: BoardState, made: Record<string, string>): BoardState {
  const m = (id: Id) => made[id] ?? id;
  const mo = (id: Id | null) => (id === null ? null : m(id));
  const rekey = <T extends { id: Id }>(rows: Record<Id, T>, f: (r: T) => T): Record<Id, T> =>
    Object.fromEntries(Object.values(rows).map((r) => { const n = f({ ...r, id: m(r.id) }); return [n.id, n]; }));
  return {
    workflows: rekey(b.workflows, (w) => ({ ...w, entryStepIds: w.entryStepIds.map(m), entryCrons: Object.fromEntries(Object.entries(w.entryCrons).map(([k, v]) => [m(k), v])), assignmentIds: w.assignmentIds.map(m), cacheIds: w.cacheIds.map(m) })),
    steps: rekey(b.steps, (s) => ({ ...s, nextStepIds: s.nextStepIds.map(m), processorId: mo(s.processorId) })),
    caches: rekey(b.caches, (c) => c),
    assignments: rekey(b.assignments, (a) => ({ ...a, stepId: m(a.stepId) })),
    processors: rekey(b.processors, (p) => ({ ...p, inputSchemaId: mo(p.inputSchemaId), outputSchemaId: mo(p.outputSchemaId), configSchemaId: mo(p.configSchemaId) })),
    schemas: rekey(b.schemas, (s) => s),
  };
}

const transport = (e: ApiError) => describeError(e);

/** A conflicting value as a line shows it: a board row's id named in full, text quoted, cut at 80 characters. */
function shown(v: unknown, boards: BoardState[]): string {
  if (v === undefined || v === null) return 'empty';
  const t = typeof v === 'string' ? `"${v}"` : JSON.stringify(v);
  return withRefs(t.length > 80 ? `${t.slice(0, 77)}…` : t, boards).replace(/"(\S+ \S+ \S+ \[id [^\]]+\])"/g, '$1');
}

/**
 * The red line for a row the merge found in conflict [user, 2026-12-01]: the row by kind, name, version and id, each field
 * with theirs and mine, and the two ways out.
 */
export function conflictLine(r: StaleRow, boards: BoardState[]): string {
  const ref = refOf(boards, r.table, r.id);
  if (r.why === 'gone') return failLine({ what: 'Push refused', ref, reason: 'it was deleted elsewhere since the board read it, and you changed it', fix: 'take the stored version (your change to it is dropped), then push' });
  if (r.why === 'deletedHere') return failLine({ what: 'Push refused', ref, reason: 'you deleted it, and it was changed elsewhere since the board read it', fix: 'keep yours (it is deleted, their change is lost) or take the stored version (it comes back as stored), then push' });
  const fields = (r.fields ?? []).map((f) => `${f.field} is ${shown(f.theirs, boards)} there, ${shown(f.mine, boards)} here`).join('; ');
  return failLine({ what: 'Push refused', ref, reason: `changed elsewhere in the same field${(r.fields?.length ?? 0) === 1 ? '' : 's'}: ${fields}`, fix: 'take the stored version of those fields, or keep yours (it overwrites theirs), then push' });
}

/** BaseAPI's request body limit (Kestrel's default), in bytes. */
export const MAX_REQUEST_BYTES = 30_000_000;

export const OUTCOME_UNKNOWN = failLine({ what: 'Push refused', reason: "the last push's outcome is unknown: BaseAPI may have stored it", fix: 'reload the page before pushing again', by: 'user' });
/** No answer we can read (network, unreadable body, a gateway's 5xx): BaseAPI may have committed. A 4xx is a refusal. */
const outcomeUnknown = (e: ApiError) => e.kind === 'network' || e.status === 0 || e.status >= 500;

/**
 * Pull [user, 2026-12-01: the git pattern; spec 2026-12-01-acto-fetch-merge-push-design.md]: reads BaseAPI, merges it into
 * the board field by field (Output says how many changes made elsewhere came in, and names every conflict), then dry-runs
 * the unsaved changes through POST /model/validate (rolled back: nothing stored) and names every row a push would refuse.
 * Answers 'clean' (a push may go), 'nothing' (no unsaved change), 'conflicts', 'refused' (the dry run) or 'failed'.
 */
export async function pullBoard(api: ActoApi, store: BoardStore, output: OutputStore): Promise<Pulled> {
  if (store.saving()) { output.log(SAVING_REFUSAL, 'warn'); return 'failed'; }
  // busy for the whole pull: the fetch, the merge and the dry run are one operation
  store.setSaving(true);
  try { return await pullHeld(api, store, output); } finally { store.setSaving(false); }
}

export type Pulled = 'clean' | 'nothing' | 'conflicts' | 'refused' | 'failed';

/** Output's line for what a Pull read of the live state: running workflows and live processors, as BaseAPI says now. */
export function liveReadLine(state: ReturnType<LiveStore['getState']>, read: { workflows: boolean; processors: boolean }): string {
  const parts: string[] = [];
  if (read.workflows) { const n = state.running?.size ?? 0; parts.push(`${n} workflow${n === 1 ? '' : 's'} running`); }
  if (read.processors) {
    const all = [...state.processors.values()];
    parts.push(`${all.filter((p) => p.live).length} of ${all.length} processor${all.length === 1 ? '' : 's'} live`);
  }
  return `Live state read: ${parts.join(' · ')}`;
}

/**
 * Pull [user, 2026-12-03]: the design pull, and at the same time the actual live state read straight from BaseAPI (which
 * workflows run, how every processor is), so the board's run states and health hearts are what BaseAPI says now rather
 * than the hub's last broadcast. A half BaseAPI does not answer keeps what was known and is reported.
 */
export async function pullAll(api: ActoApi, store: BoardStore, output: OutputStore, live: Pick<LiveStore, 'refresh' | 'getState'>): Promise<Pulled> {
  const [pulled, read] = await Promise.all([pullBoard(api, store, output), live.refresh()]);
  if (read.workflows || read.processors) output.log(liveReadLine(live.getState(), read), 'ok');
  if (!read.workflows || !read.processors) {
    const missing = !read.workflows && !read.processors ? 'which workflows run and how the processors are'
      : !read.workflows ? 'which workflows run' : 'how the processors are';
    output.log(failLine({ what: 'Live state not read', reason: `BaseAPI did not say ${missing}; the board shows what was known before`, fix: 'pull again once BaseAPI answers', by: 'user' }), 'error');
  }
  return pulled;
}

/** The pull, with the board already held busy (Pull's own, or Push's). */
async function pullHeld(api: ActoApi, store: BoardStore, output: OutputStore): Promise<Pulled> {
  const fetched = await loadBoard(api);
  if (!fetched.ok) {
    output.log(failLine({ what: 'Pull failed', reason: `BaseAPI could not be read: ${transport(fetched.error)}`, fix: 'pull again once BaseAPI answers', by: 'user' }), 'error');
    return 'failed';
  }
  const merged = store.merge(fetched.value, placeMissing(fetched.value));
  if (merged.fromElsewhere > 0) output.log(`Pulled ${merged.fromElsewhere} change${merged.fromElsewhere === 1 ? '' : 's'} made elsewhere`, 'ok');
  if (merged.conflicts.length > 0) {
    for (const r of store.stale()) output.log(conflictLine(r, [store.state(), fetched.value, store.base()]), 'error');
    return 'conflicts';
  }
  const base = store.base(), present = store.state();
  let changes: ModelChange[];
  try { changes = boardChanges(base, present); } catch { return 'clean'; } // the push names it
  if (changes.length === 0) return 'nothing';
  // one role per point [user, 2026-12-24]: a merge can put their line onto a point mine uses the other way; BaseAPI does not
  // check roles, so the push stops here
  const clash = newRoleClash(base, present);
  if (clash) {
    output.log(failLine({ what: 'Push would be refused', reason: clash, fix: 'remove or redraw one of the lines at that point, then push' }), 'error');
    return 'refused';
  }
  // over the request limit the push refuses it by size, sending nothing: no dry run either
  if (new TextEncoder().encode(JSON.stringify({ changes })).length > MAX_REQUEST_BYTES) return 'clean';
  const dry = await api.validateModel(changes);
  if (!dry.ok) {
    output.log(failLine({ what: 'Pull failed', reason: `the dry run could not run: ${transport(dry.error)}`, fix: 'pull again once BaseAPI answers', by: 'user' }), 'error');
    return 'failed';
  }
  if (dry.value.ok === false) {
    const map = reportFailures(dry.value.results, [present, base], output, 'Push would be refused');
    store.setFailures(map);
    return 'refused';
  }
  return 'clean';
}

/**
 * Board-wide Push (was Save) [user, 2026-11-23, rev 2]: the draft is already kept (every edit writes it); Save checks the design
 * rules only — what BaseAPI needs to store the rows — and pushes through /model/apply, all or nothing. The design goes as
 * drawn (free style): cycles, schema edges and payloads are the orchestration rules, checked at Start. Kibana follows
 * per affected workflow. `ghosts` learns the created rows' BaseAPI ids before the board adopts the re-read, so a saved
 * create does not become a ghost. `onApplied`, when given, hears BaseAPI's created-id map (client id -> new id) and the
 * affected workflows' new ids once the apply went through (the chat's save reports them).
 */
export async function saveBoard(
  api: ActoApi, store: BoardStore, output: OutputStore, ghosts?: GhostStore,
  onApplied?: (made: Readonly<Record<string, string>>, affected: readonly string[]) => void,
): Promise<'nothing' | 'refused' | 'saved'> {
  if (store.saving()) { output.log(SAVING_REFUSAL, 'warn'); return 'refused'; }
  if (store.saveBlocked()) { output.log(OUTCOME_UNKNOWN, 'error'); return 'refused'; }
  // Push = Pull, then apply [user, 2026-12-01: the git pattern]: what others changed meanwhile comes onto the board first, a
  // conflict or a row the dry run refuses stops it before anything is stored
  // busy from the press to the end: the button reads Pushing… through the pull, the dry run and the apply
  store.setSaving(true);
  try {
    const pulled = await pullHeld(api, store, output);
    if (pulled !== 'clean') return pulled === 'nothing' ? (output.log('Nothing to push'), 'nothing') : 'refused';
    return await pushHeld(api, store, output, ghosts, onApplied);
  } finally {
    store.setSaving(false);
  }
}

/** The apply, once the pull came back clean; the board is held busy by the caller. */
async function pushHeld(
  api: ActoApi, store: BoardStore, output: OutputStore, ghosts?: GhostStore,
  onApplied?: (made: Readonly<Record<string, string>>, affected: readonly string[]) => void,
): Promise<'nothing' | 'refused' | 'saved'> {
  const base = store.base();
  const present = store.state();
  let changes: ModelChange[];
  try {
    changes = boardChanges(base, present);
  } catch (e) {
    // a row the board cannot put in BaseAPI's shape (a cache's items text): nothing is sent
    output.log(failLine({ what: 'Push refused', reason: (e as Error).message, fix: 'correct what the reason names, then push' }), 'error');
    return 'refused';
  }
  if (changes.length === 0) { output.log('Nothing to push'); return 'nothing'; }
  // BaseAPI refuses a body over its request limit by cutting the connection, which the browser reports as a network error and a Save of
  // unknown outcome: measure what would go out and refuse it here, with the edits kept and Save left usable
  const bytes = new TextEncoder().encode(JSON.stringify({ changes })).length;
  if (bytes > MAX_REQUEST_BYTES) {
    output.log(failLine({ what: 'Push refused', reason: `the changes are ${(bytes / 1_000_000).toFixed(1)} MB, over BaseAPI's 30 MB request limit`, fix: 'push fewer item edits at a time', by: 'user' }), 'error');
    return 'refused';
  }
  /** A refused row: failures on the board, stale rows offered to Take stored. */
  const refuse = (results: ModelChangeResultDto[] | null | undefined) => {
    const map = reportFailures(results, [present, base], output);
    if (map.size === 0) output.log(failLine({ what: 'Push refused', reason: 'BaseAPI gave no reason', fix: "read BaseAPI's log for the refusal", by: 'user' }), 'error');
    store.setFailures(map);
    store.setStale((results ?? [])
      .filter((r) => r.ok === false && r.table !== 'cache_items' && (isStale(r) || r.status === 404) && r.table && r.id && r.table in KIND)
      .map((r) => ({ table: r.table as BoardTable, id: r.id! })));
  };
  try {
    const res = await api.applyModel(changes);
    if (!res.ok) {
      if (outcomeUnknown(res.error)) {
        // a second Save would re-send every create: blocked until a reload shows what BaseAPI kept
        output.log(failLine({ what: 'Push failed', reason: `${transport(res.error)}; BaseAPI may have stored it`, fix: 'reload the page before pushing again', by: 'user' }), 'error');
        store.blockSave();
      } else output.log(failLine({ what: 'Push failed', reason: transport(res.error), fix: 'correct what the reason names, then push' }), 'error');
      return 'refused';
    }
    if (res.value.applied !== true) { refuse(res.value.results); return 'refused'; }
    const made = res.value.made ?? {};
    const affected = affectedWorkflows(base, present).map((id) => made[id] ?? id);
    onApplied?.(made, affected);
    output.log(`Pushed ${changes.length} change${changes.length === 1 ? '' : 's'}`, 'ok');

    logItemReports(res.value.results, made, [present, base], output);
    for (const w of res.value.warnings ?? []) output.log(w, 'warn');

    const fresh = await loadBoard(api);
    let after: BoardState;
    if (fresh.ok) after = fresh.value;
    else {
      after = remapIds(present, made);
      output.log(failLine({ what: 'Pushed, but the board could not be read back', reason: transport(fresh.error), fix: 'reload the page before editing further', by: 'user' }), 'error');
    }
    ghosts?.remap(made);
    store.saved(after);

    for (const id of affected) {
      const wf = after.workflows[id];
      if (!wf) continue;
      const pub = await api.publishDiagram(id, diagramSvg(after, id));
      if (pub.ok) output.log(`${wf.name}: Kibana diagram published`, 'ok');
      else output.log(failLine({ what: 'Kibana diagram not published', ref: refOf([after], 'workflows', id), reason: transport(pub.error), fix: 'it is published again when this workflow is next pushed with a change', by: 'user' }), 'error');
    }
    return 'saved';
  } finally {
    store.setSaving(false);
  }
}

/** Drops the designer's change to every row Save found stale: reads the board and takes BaseAPI's version of those rows. */
export async function takeStored(api: ActoApi, store: BoardStore, output: OutputStore, ids?: readonly Id[]): Promise<void> {
  const rows = ids ? store.stale().filter((r) => ids.includes(r.id)) : store.stale();
  if (rows.length === 0 || store.saving()) return;
  store.setSaving(true);
  let fresh;
  try { fresh = await loadBoard(api); } finally { store.setSaving(false); }
  if (!fresh.ok) { output.log(failLine({ what: 'Take stored failed', reason: `the stored rows could not be read: ${transport(fresh.error)}`, fix: 'take the stored version again' }), 'error'); return; }
  const names = rows.map((r) => nameOf([fresh.value, store.state()], r.table, r.id));
  const kept = rows.some((r) => {
    const e = r.table === 'caches' && fresh.value.caches[r.id] ? store.state().caches[r.id]?.itemEdits : undefined;
    return !!e && (Object.keys(e.set).length > 0 || e.removed.length > 0);
  });
  store.takeStored(fresh.value, ids);
  output.log(kept
    ? `Took the stored ${names.join(', ')} — your field changes are dropped, your item edits are kept (Undo brings them back)`
    : `Took the stored ${names.join(', ')} — your changes to ${rows.length === 1 ? 'it' : 'them'} are dropped (Undo brings them back)`, 'ok');
}

/**
 * Keeps the designer's version of every row in conflict (or those `ids`) [user, 2026-12-01]: reads BaseAPI, so the next Save
 * pushes mine over what is stored now. A row gone from BaseAPI cannot be kept: it stays, said in Output.
 */
export async function keepMine(api: ActoApi, store: BoardStore, output: OutputStore, ids?: readonly Id[]): Promise<void> {
  const rows = ids ? store.stale().filter((r) => ids.includes(r.id)) : store.stale();
  if (rows.length === 0 || store.saving()) return;
  store.setSaving(true);
  let fresh;
  try { fresh = await loadBoard(api); } finally { store.setSaving(false); }
  if (!fresh.ok) { output.log(failLine({ what: 'Keep mine failed', reason: `the stored rows could not be read: ${transport(fresh.error)}`, fix: 'keep yours again' }), 'error'); return; }
  const kept = store.keepMine(fresh.value, rows.map((r) => r.id));
  const boards = [store.state(), fresh.value];
  if (kept.length) output.log(`Kept yours for ${kept.map((r) => nameOf(boards, r.table, r.id)).join(', ')} — Push overwrites the stored version`, 'ok');
  for (const r of rows.filter((x) => !kept.includes(x))) {
    output.log(failLine({ what: 'Keep mine refused', ref: refOf(boards, r.table, r.id), reason: 'it is gone from BaseAPI, so there is nothing to overwrite', fix: 'take the stored version (your change to it is dropped), then push' }), 'error');
  }
}
