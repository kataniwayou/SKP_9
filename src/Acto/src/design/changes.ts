import type { CacheCreateDto, CacheUpdateDto, ProcessorUpdateDto, SchemaCreateDto, StepCreateDto, StepUpdateDto, WorkflowCreateDto, WorkflowUpdateDto } from '../api/types';
import type { Id } from '../model/graph';
import type { AssignmentRow, BoardState, CacheRow, LinePoints, ProcessorRow, SchemaRow, StepRow, WorkflowRow } from './board';
import { deepEqual, reachOf } from './board';

export type Table = 'workflows' | 'steps' | 'caches' | 'assignments' | 'processors' | 'schemas' | 'cache_items';
export interface ModelChange { op: 'create' | 'update' | 'delete' | 'append' | 'remove'; table: Table; id: Id; row?: object; updatedAt?: string }

type Rows = Record<Id, { updatedAt: string | null }>;
interface Diff { created: Id[]; updated: Id[]; deleted: Id[] }

/** The tables that have rows on the board (cache_items only appears as changes). */
export type BoardTable = Exclude<Table, 'cache_items'>;
const TABLES: readonly BoardTable[] = ['workflows', 'steps', 'caches', 'assignments', 'processors', 'schemas'];
const KEY: Record<BoardTable, string> = {
  workflows: 'workflow', steps: 'step', caches: 'cache', assignments: 'assignment', processors: 'processor', schemas: 'schema',
};

const trimCrons = (crons: Record<string, string>) => Object.fromEntries(Object.entries(crons).map(([k, v]) => [k, v.trim()]));
/** The row without its stamp, and with entry crons trimmed: a typed trailing space is no change. */
const minusStamp = (r: object) => {
  const c = (r as { entryCrons?: Record<string, string> }).entryCrons;
  // item edits are saved as their own changes, so they are no field difference
  const { itemEdits: _items, ...rest } = r as { itemEdits?: unknown };
  return { ...rest, updatedAt: undefined, ...(c ? { entryCrons: trimCrons(c) } : {}) };
};

const hasItemEdits = (c: CacheRow) => Object.keys(c.itemEdits.set).length > 0 || c.itemEdits.removed.length > 0;

/** Created: unstamped and not in base. Updated: in cur and (absent from base, or different). Deleted: in base, gone from cur. */
function diffTable(table: BoardTable, base: BoardState, cur: BoardState): Diff {
  const b = base[table] as Rows;
  const c = cur[table] as Rows;
  const out: Diff = { created: [], updated: [], deleted: [] };
  for (const id of Object.keys(c)) {
    const row = c[id]!;
    if (!(id in b)) {
      // processors are never created: a processor missing from base is treated like any restored stamped row
      if (row.updatedAt === null && table !== 'processors') out.created.push(id);
      else out.updated.push(id);
    } else if (!deepEqual(minusStamp(b[id]!), minusStamp(row))) out.updated.push(id);
  }
  if (table !== 'processors') for (const id of Object.keys(b)) if (!(id in c)) out.deleted.push(id);
  return out;
}

const loc = (at: { x: number; y: number } | null) => ({ boardX: at ? at.x : null, boardY: at ? at.y : null });

/** A line's ends as the DTO carries them: a missing end is null (the natural side). */
const ends = (p: LinePoints) => ({ from: p.from ?? null, to: p.to ?? null });

const workflowBody = (w: WorkflowRow): WorkflowCreateDto & WorkflowUpdateDto => ({
  name: w.name, version: w.version, description: w.description,
  entryStepIds: [...w.entryStepIds], entryCrons: trimCrons(w.entryCrons), assignmentIds: [...w.assignmentIds], cacheIds: [...w.cacheIds], ...loc(w.at),
  // the bends of exactly its cache lines, as the whole set; a row that never had bends sends none, so the stored ones stay
  ...(w.cacheBends ? { cacheBends: w.cacheIds.filter((c) => w.cacheBends![c]).map((c) => ({ cacheId: c, x: w.cacheBends![c]!.x, y: w.cacheBends![c]!.y })) } : {}),
  ...(w.entryBends ? { entryBends: w.entryStepIds.filter((s) => w.entryBends![s]).map((s) => ({ stepId: s, x: w.entryBends![s]!.x, y: w.entryBends![s]!.y })) } : {}),
  // the connection points of exactly its entry arrows and cache lines, the same way
  ...(w.entryPoints ? { entryPoints: w.entryStepIds.filter((s) => w.entryPoints![s]).map((s) => ({ stepId: s, ...ends(w.entryPoints![s]!) })) } : {}),
  ...(w.cachePoints ? { cachePoints: w.cacheIds.filter((c) => w.cachePoints![c]).map((c) => ({ cacheId: c, ...ends(w.cachePoints![c]!) })) } : {}),
});
/**
 * A step's row as BaseAPI takes it, with the wires `next` (its own by default). The bends of exactly those wires go with
 * it, as the whole set (a wire left out is straight); a row that never had bends sends none, so the stored ones stay.
 */
const stepBody = (s: StepRow, next: Id[] = s.nextStepIds): StepCreateDto & StepUpdateDto => ({
  name: s.name, version: s.version, description: s.description, processorId: s.processorId as string,
  nextStepIds: [...next], entryCondition: s.entryCondition as StepCreateDto['entryCondition'], ...loc(s.at),
  ...(s.bends ? { wireBends: next.filter((to) => s.bends![to]).map((to) => ({ nextStepId: to, x: s.bends![to]!.x, y: s.bends![to]!.y })) } : {}),
  ...(s.points ? { wirePoints: next.filter((to) => s.points![to]).map((to) => ({ nextStepId: to, ...ends(s.points![to]!) })) } : {}),
});
const cacheBody = (c: CacheRow): CacheCreateDto & CacheUpdateDto => ({
  name: c.name, version: c.version, description: c.description, root: c.root, ...loc(c.at),
});
const assignmentBody = (a: AssignmentRow) => ({
  name: a.name, version: a.version, description: a.description, stepId: a.stepId, payload: a.payload,
});
const processorBody = (p: ProcessorRow): ProcessorUpdateDto => ({
  name: p.name, version: p.version, description: p.description, sourceHash: p.sourceHash, instanceId: p.instanceId,
  inputSchemaId: p.inputSchemaId, outputSchemaId: p.outputSchemaId, configSchemaId: p.configSchemaId, ...loc(p.at),
});
const schemaBody = (s: SchemaRow): SchemaCreateDto => ({
  name: s.name, version: s.version, description: s.description, definition: s.definition ?? null, ...loc(s.at),
});

const BODY: Record<BoardTable, (r: never) => object> = {
  workflows: workflowBody as (r: never) => object, steps: stepBody as (r: never) => object, caches: cacheBody as (r: never) => object,
  assignments: assignmentBody as (r: never) => object, processors: processorBody as (r: never) => object, schemas: schemaBody as (r: never) => object,
};

export function boardChanges(base: BoardState, cur: BoardState): ModelChange[] {
  const d = Object.fromEntries(TABLES.map((t) => [t, diffTable(t, base, cur)])) as Record<BoardTable, Diff>;
  const body = (t: BoardTable, id: Id) => BODY[t](cur[t][id] as never);
  const create = (t: BoardTable, id: Id, row?: object): ModelChange => ({ op: 'create', table: t, id, row: row ?? body(t, id) });
  const update = (t: BoardTable, id: Id): ModelChange => {
    const stamp = (cur[t][id] as { updatedAt: string | null }).updatedAt;
    return { op: 'update', table: t, id, row: body(t, id), ...(stamp ? { updatedAt: stamp } : {}) };
  };
  const remove = (t: BoardTable, id: Id): ModelChange => {
    const stamp = (base[t][id] as { updatedAt: string | null }).updatedAt;
    return { op: 'delete', table: t, id, ...(stamp ? { updatedAt: stamp } : {}) };
  };

  const out: ModelChange[] = [];
  const newSteps = new Set(d.steps.created);

  d.schemas.created.forEach((id) => out.push(create('schemas', id)));
  d.caches.created.forEach((id) => out.push(create('caches', id)));
  const lateWires: Id[] = [];
  for (const id of d.steps.created) {
    const s = cur.steps[id]!;
    const persisted = s.nextStepIds.filter((n) => !newSteps.has(n));
    if (persisted.length !== s.nextStepIds.length) lateWires.push(id);
    out.push(create('steps', id, stepBody(s, persisted)));
  }
  d.assignments.created.forEach((id) => out.push(create('assignments', id)));
  d.workflows.created.forEach((id) => out.push(create('workflows', id)));

  d.schemas.updated.forEach((id) => out.push(update('schemas', id)));
  d.processors.updated.forEach((id) => out.push(update('processors', id)));
  d.steps.updated.forEach((id) => out.push(update('steps', id)));
  // a created step that names created steps gets its full wires now; it has no stamp to check
  lateWires.forEach((id) => out.push({ op: 'update', table: 'steps', id, row: stepBody(cur.steps[id]!) }));
  // a deleted step's own next-step rows are not cleared by BaseAPI's delete (both junction FKs restrict): clear them first,
  // checked against the stamp the board read; the delete after it keeps that stamp, which BaseAPI only checks on a row's first change
  for (const id of d.steps.deleted) {
    const was = base.steps[id]!;
    if (was.nextStepIds.length) out.push({ op: 'update', table: 'steps', id, row: stepBody(was, []), ...(was.updatedAt ? { updatedAt: was.updatedAt } : {}) });
  }
  d.caches.updated.forEach((id) => out.push(update('caches', id)));
  // item edits: after the cache exists (a new cache goes by its client id, which BaseApi remaps), before any delete
  for (const c of Object.values(cur.caches)) {
    const { set, removed } = c.itemEdits;
    const pairs = Object.entries(set).map(([key, value]) => ({ key, value }));
    if (pairs.length) out.push({ op: 'append', table: 'cache_items', id: c.id, row: { cacheId: c.id, items: pairs } });
    if (removed.length) out.push({ op: 'remove', table: 'cache_items', id: c.id, row: { cacheId: c.id, keys: [...removed] } });
  }
  d.assignments.updated.forEach((id) => out.push(update('assignments', id)));
  d.workflows.updated.forEach((id) => out.push(update('workflows', id)));

  // a workflow delete first: its junction rows go with it, then the assignments only it linked can go [user, 2026-11-23]
  d.workflows.deleted.forEach((id) => out.push(remove('workflows', id)));
  d.assignments.deleted.forEach((id) => out.push(remove('assignments', id)));
  d.steps.deleted.forEach((id) => out.push(remove('steps', id)));
  d.caches.deleted.forEach((id) => out.push(remove('caches', id)));
  d.schemas.deleted.forEach((id) => out.push(remove('schemas', id)));
  return out;
}

/** Every row that is created, changed or deleted, once each: `step:<id>`, `cache:<id>`, ... */
export function changedKeys(base: BoardState, cur: BoardState): Set<string> {
  const keys = new Set<string>();
  for (const t of TABLES) {
    const d = diffTable(t, base, cur);
    for (const id of [...d.created, ...d.updated, ...d.deleted]) keys.add(`${KEY[t]}:${id}`);
  }
  for (const c of Object.values(cur.caches)) if (hasItemEdits(c)) keys.add(`cache:${c.id}`);
  return keys;
}

/**
 * The items the board marks unsaved (spec §7): each changed workflow, step and cache key, and for a changed assignment the
 * workflows that link it (on the board or in base).
 */
export function unsavedMarks(base: BoardState, cur: BoardState, keys: ReadonlySet<string> = changedKeys(base, cur)): Set<string> {
  const marks = new Set<string>();
  for (const k of keys) {
    const i = k.indexOf(':');
    const kind = k.slice(0, i), id = k.slice(i + 1);
    if (kind === 'workflow' || kind === 'step' || kind === 'cache') marks.add(k);
    else if (kind === 'assignment') {
      for (const w of [...Object.values(cur.workflows), ...Object.values(base.workflows)]) if (w.assignmentIds.includes(id)) marks.add(`workflow:${w.id}`);
    }
  }
  return marks;
}

/**
 * Workflows (still on the board) whose row changed, whose linked payload rows changed, or that reach a changed step before or after.
 * By default a workflow, step or cache that only moved, or a bent wire or cache line, counts: Push republishes the diagram.
 * With `ignoreLayout` it does not, as it changes nothing the workflow runs [user, 2026-12-13].
 */
export function affectedWorkflows(base: BoardState, cur: BoardState, opts: { ignoreLayout?: boolean } = {}): Id[] {
  // a processor or schema moved on the board is saved, but it changes nothing a workflow runs
  const unplaced = (b: BoardState): BoardState => ({
    ...b,
    processors: Object.fromEntries(Object.entries(b.processors).map(([k, r]) => [k, { ...r, at: null }])),
    schemas: Object.fromEntries(Object.entries(b.schemas).map(([k, r]) => [k, { ...r, at: null }])),
  });
  const laidOut = (b: BoardState): BoardState => ({
    ...b,
    workflows: Object.fromEntries(Object.entries(b.workflows).map(([k, { cacheBends: _, entryBends: _e, entryPoints: _p, cachePoints: _c, ...r }]) => [k, { ...r, at: null }])),
    steps: Object.fromEntries(Object.entries(b.steps).map(([k, { bends: _, points: _p, ...r }]) => [k, { ...r, at: null }])),
    caches: Object.fromEntries(Object.entries(b.caches).map(([k, r]) => [k, { ...r, at: null }])),
  });
  base = unplaced(base); cur = unplaced(cur);
  if (opts.ignoreLayout) { base = laidOut(base); cur = laidOut(cur); }
  const dw = diffTable('workflows', base, cur);
  const touchedWf = new Set([...dw.created, ...dw.updated]);
  const da = diffTable('assignments', base, cur);
  const touchedAssignments = new Set([...da.created, ...da.updated, ...da.deleted]);
  const ds = diffTable('steps', base, cur);
  const touchedSteps = new Set([...ds.created, ...ds.updated, ...ds.deleted]);

  const dc = diffTable('caches', base, cur);
  const touchedCaches = new Set([...dc.created, ...dc.updated, ...dc.deleted,
    ...Object.values(cur.caches).filter(hasItemEdits).map((c) => c.id)]);
  const touchedProcessors = new Set(diffTable('processors', base, cur).updated);
  const dsc = diffTable('schemas', base, cur);
  const touchedSchemas = new Set([...dsc.created, ...dsc.updated, ...dsc.deleted]);
  // a step whose processor row changed, or whose processor points at a created/changed schema row
  const processorTouched = (b: BoardState, stepId: Id) => {
    const pid = b.steps[stepId]?.processorId;
    const p = pid ? b.processors[pid] : undefined;
    if (!pid || !p) return false;
    return touchedProcessors.has(pid) ||
      [p.inputSchemaId, p.outputSchemaId, p.configSchemaId].some((x) => x !== null && touchedSchemas.has(x));
  };

  return Object.keys(cur.workflows).filter((id) => {
    if (touchedWf.has(id)) return true;
    const caches = [...cur.workflows[id]!.cacheIds, ...(base.workflows[id]?.cacheIds ?? [])];
    if (caches.some((c) => touchedCaches.has(c))) return true;
    for (const [bd, reach] of [[cur, reachOf(cur, id)], [base, reachOf(base, id)]] as const)
      for (const sid of reach) if (processorTouched(bd, sid)) return true;
    const links = [...cur.workflows[id]!.assignmentIds, ...(base.workflows[id]?.assignmentIds ?? [])];
    if (links.some((a) => touchedAssignments.has(a))) return true;
    for (const s of [...reachOf(cur, id), ...reachOf(base, id)]) if (touchedSteps.has(s)) return true;
    return false;
  });
}
