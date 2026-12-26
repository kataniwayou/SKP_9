import type { ApiResult } from '../../api/client';
import { describeError } from '../../api/describeError';
import type { EntityKind } from '../../api/entities';
import { livenessText, statusOf, type LiveState } from '../../live/liveState';
import { reachOf } from '../../design/board';
import { affectedWorkflows } from '../../design/changes';
import { assignmentsOf, linkedBy } from '../../design/payloads';
import { conditionInfo } from '../../model/entryConditions';
import type { Id } from '../../model/graph';
import { withPicks } from '../../board/selection';
import { focusOf, listOf as pickListOf, processorTabsOf, stepTabsOf, tabsOf } from '../../inspector/tabs';
import type { ToolContext, ToolDef } from '../toolTypes';
import { ghostName } from './design';
import { cardsOf, drawnNow, schemasOn, shownRows } from './cards';
import { done, fail, NO_ARGS } from './common';
import { CLASSIC } from '../../board/points';
import type { LinePoints } from '../../design/board';

const json = (value: unknown, action: string) => done(true, JSON.stringify(value), action);
/** A line's two connection points, the classic one standing in for an end that names none. */
const pointsOf = (p: LinePoints | undefined, classic: Required<LinePoints>) => ({ fromPoint: p?.from ?? classic.from, toPoint: p?.to ?? classic.to });
const KINDS: EntityKind[] = ['workflow', 'step', 'processor', 'schema', 'assignment', 'cache'];

const healthOf = (live: LiveState, id: Id | null | undefined): string =>
  livenessText(live.processorsKnown, id ? live.processors.get(id.toLowerCase()) ?? null : null);

/** The run word of a workflow: Running, Stopped, or that it is not known. */
function runWord(ctx: ToolContext, id: Id): string {
  const s = statusOf(ctx.live.getState(), id);
  return s === 'running' ? 'Running' : s === 'stopped' ? 'Stopped' : s === 'checking' ? 'checking' : 'unknown';
}

/** What the list tools show of a processor, cache or schema, whether it comes from the API or the page's own list. */
interface Row { id?: string; name?: string | null; version?: string | null; root?: string | null }

async function listOf(call: (() => Promise<ApiResult<Row[]>>) | undefined, fallback: (() => Row[]) | undefined, what: string):
  Promise<{ ok: true; value: Row[] } | { ok: false; error: string }> {
  if (!call) return fallback ? { ok: true, value: fallback() } : { ok: false, error: `cannot list ${what} here` };
  const r = await call();
  return r.ok ? { ok: true, value: r.value } : { ok: false, error: `could not list ${what}. ${describeError(r.error)}` };
}

const listWorkflows: ToolDef = {
  name: 'list_workflows',
  description: 'List every workflow on the board: id, name, version, Running or Stopped, whether the board has unsaved changes that touch it (and whether it was ever saved), and how many steps it reaches, and whether it is shown on the board now (its Show row is ticked).',
  parameters: NO_ARGS,
  async run(ctx) {
    const b = ctx.store.state();
    const base = ctx.store.base();
    const touched = new Set(affectedWorkflows(base, b));
    const hidden = new Set(ctx.commands.shown().hiddenWorkflows);
    const rows = Object.values(b.workflows).map((w) => ({
      id: w.id, name: w.name, version: w.version, status: runWord(ctx, w.id), shown: !hidden.has(w.id), unsaved: touched.has(w.id),
      saved: !!base.workflows[w.id], steps: reachOf(b, w.id).size,
    }));
    return json(rows, `list workflows (${rows.length})`);
  },
};

const listProcessors: ToolDef = {
  name: 'list_processors',
  description: 'List every processor: id, name, version and health now (e.g. "live · 1 of 1 replica healthy", "not live · why", "not reported", "unknown").',
  parameters: NO_ARGS,
  async run(ctx) {
    const list = await listOf(ctx.api.listProcessors?.bind(ctx.api), ctx.processors, 'processors');
    if (!list.ok) return fail(list.error, 'list processors');
    const live = ctx.live.getState();
    return json(list.value.map((p) => ({ id: p.id, name: p.name, version: p.version, health: healthOf(live, p.id) })), `list processors (${list.value.length})`);
  },
};

const listCaches: ToolDef = {
  name: 'list_caches',
  description: 'List every cache, stored or made on the board and not pushed yet: id, name, version, root (as the board has them now, unsaved edits included), saved (false: only on the board, until push), on_board (false: deleted on the board but not pushed, or made elsewhere and not pulled) and whether the board draws it now (shown).',
  parameters: NO_ARGS,
  async run(ctx) {
    const list = await listOf(ctx.api.listCaches?.bind(ctx.api), ctx.caches, 'caches');
    if (!list.ok) return fail(list.error, 'list caches');
    const drawn = drawnNow(ctx).caches;
    // the store alone left out a cache not pushed yet, and the chat made it again [2026-12-26]
    const board = ctx.store.state().caches;
    const stored = new Set(list.value.map((c) => c.id));
    const rows = [...list.value, ...Object.values(board).filter((c) => !stored.has(c.id))].map((c) => {
      const now = (c.id && board[c.id]) || c;
      return { id: c.id, name: now.name, version: now.version, root: now.root, saved: stored.has(c.id), on_board: !!c.id && !!board[c.id], shown: !!c.id && drawn.has(c.id) };
    });
    return json(rows, `list caches (${rows.length})`);
  },
};

const listSchemas: ToolDef = {
  name: 'list_schemas',
  description: 'List every schema: id, name, version, whether the board draws it now (shown: its Show row is ticked and, for a wired schema, one of its steps is shown) and whether its Show row is ticked (ticked).',
  parameters: NO_ARGS,
  async run(ctx) {
    const list = await listOf(ctx.api.listSchemas?.bind(ctx.api), undefined, 'schemas');
    if (!list.ok) return fail(list.error, 'list schemas');
    const ticked = new Set(ctx.commands.shown().shownSchemas);
    const drawn = drawnNow(ctx).schemas;
    return json(list.value.map((s) => ({ id: s.id, name: s.name, version: s.version, shown: !!s.id && drawn.has(s.id), ticked: !!s.id && ticked.has(s.id) })), `list schemas (${list.value.length})`);
  },
};

const readBoard: ToolDef = {
  name: 'read_board',
  description: 'Read the whole board as it is now, unsaved edits included: every step (id, name, version, description, processor with health, entry condition, next step ids = wires, position), every cache (id, name, version, description, root, item_count (stored items; read them with read_cache_items), unsaved_items {set, removed} (the unsaved item edits of this session), position), and every workflow circle (fields, Running or Stopped, unsaved and saved flags, problems of the last refused Start, entry steps (id and its own cron, or null), the steps it reaches, linked caches, and its payloads: assignment id, name, version, description, step id, payload, and the other workflows sharing that payload). Every workflow, step, cache and schema carries `shown` (workflow: its Show row is ticked; step, cache, schema: the board draws it; a schema also carries `ticked`, its Show row, since a ticked wired schema is drawn only while one of its steps is shown), and read_board sees hidden items too. Also the Schemas mode (on or off) and, drawn as cards only while it is on, every schema (id, name, version, description, state: wired = a processor some step runs fills one of its slots, held = only a processor no step uses does, orphan = none; the steps using it and the processor holding it, with the slot; position) and the processor cards (a processor no step uses that holds a schema: id, name, version, the schemas it holds, position).',
  parameters: NO_ARGS,
  async run(ctx) {
    const b = ctx.store.state();
    const base = ctx.store.base();
    const live = ctx.live.getState();
    const touched = new Set(affectedWorkflows(base, b));
    const hidden = new Set(ctx.commands.shown().hiddenWorkflows);
    const drawn = drawnNow(ctx);
    const steps = Object.values(b.steps).map((st) => {
      const p = st.processorId ? b.processors[st.processorId] : undefined;
      return {
        id: st.id, name: st.name, version: st.version, shown: drawn.steps.has(st.id),
        processor: st.processorId ? { id: st.processorId, name: p?.name ?? null, version: p?.version ?? null, health: healthOf(live, st.processorId) } : null,
        description: st.description, entryCondition: conditionInfo(st.entryCondition).name, next: st.nextStepIds, at: st.at,
        // where each wire leaves (fromPoint) and enters (toPoint), a card side 0-3; the classic side when none is set
        wires: st.nextStepIds.map((to) => ({ to, ...pointsOf(st.points?.[to], CLASSIC.wire) })),
      };
    });
    const caches = Object.values(b.caches).map((c) => ({ id: c.id, name: c.name, version: c.version, shown: drawn.caches.has(c.id), description: c.description, root: c.root, item_count: c.itemCount, unsaved_items: { set: c.itemEdits.set, removed: c.itemEdits.removed }, at: c.at }));
    const workflows = Object.values(b.workflows).map((w) => ({
      id: w.id, name: w.name, version: w.version, shown: !hidden.has(w.id), description: w.description,
      status: runWord(ctx, w.id), unsaved: touched.has(w.id), saved: !!base.workflows[w.id], problems: ctx.store.problems(w.id),
      entrySteps: w.entryStepIds.map((id) => ({ id, cron: w.entryCrons[id] ?? null, ...pointsOf(w.entryPoints?.[id], CLASSIC.entry) })), steps: [...reachOf(b, w.id)], caches: w.cacheIds, cacheLines: w.cacheIds.map((c) => ({ cache: c, ...pointsOf(w.cachePoints?.[c], CLASSIC.cache) })), at: w.at,
      payloads: assignmentsOf(b, w.id).map((a) => ({
        assignmentId: a.id, name: a.name, version: a.version, description: a.description, stepId: a.stepId, payload: a.payload,
        sharedWith: linkedBy(b, a.id).filter((x) => x !== w.id),
      })),
    }));
    return json({ steps, caches, workflows, ...cardsOf(ctx) }, `read board (${workflows.length} workflows)`);
  },
};

const readShown: ToolDef = {
  name: 'read_shown',
  description: "Read the Show menu's state: every workflow row (id, name, group running, stopped or none (steps in no workflow), steps, shown), every cache row (id, name, where: the workflows listing it, shown: its tick, blocked: ticked but not drawn because those workflows are hidden) and every schema row (id, name, version, group orphan, held or wired, where, shown), and whether the Schemas mode is on (any schema shown). set_shown changes it.",
  parameters: NO_ARGS,
  async run(ctx) {
    const rows = shownRows(ctx);
    const wf = rows.workflows.filter((w) => w.group !== 'none');
    const n = wf.filter((w) => w.shown).length;
    return json({ ...rows, schemasMode: schemasOn(ctx) ? 'on' : 'off' }, `read shown (${n} of ${wf.length} workflows)`);
  },
};

const readEntity: ToolDef = {
  name: 'read_entity',
  description: 'Read one entity as BaseAPI stores it (the saved version, not unsaved edits): kind workflow, step, processor, schema, assignment or cache, and its id.',
  parameters: {
    type: 'object',
    properties: { kind: { type: 'string', enum: KINDS }, id: { type: 'string' } },
    required: ['kind', 'id'], additionalProperties: false,
  },
  async run(ctx, args) {
    const kind = args.kind as EntityKind;
    const id = typeof args.id === 'string' ? args.id : '';
    if (!KINDS.includes(kind)) return fail(`kind must be one of ${KINDS.join(', ')}`, 'read entity');
    if (id === '') return fail("id is needed: the entity's id", 'read entity');
    const r = await ctx.api.getEntity(kind, id);
    if (!r.ok) return fail(`could not read ${kind} ${id}. ${describeError(r.error)}`, `read ${kind} failed`);
    return json(r.value, `read ${kind} ${id}`);
  },
};

const readOutput: ToolDef = {
  name: 'read_output',
  description: 'Read the newest Output lines (time, level, text), oldest first. `last` is how many (default 20, at most 200).',
  parameters: { type: 'object', properties: { last: { type: 'number' } }, additionalProperties: false },
  async run(ctx, args) {
    const n = typeof args.last === 'number' && Number.isFinite(args.last) ? Math.min(200, Math.max(1, Math.floor(args.last))) : 20;
    const lines = ctx.output.lines().slice(-n).map((l) => ({ at: l.at, level: l.level, text: l.text }));
    return json(lines, `read output (${lines.length})`);
  },
};

const listGhosts: ToolDef = {
  name: 'list_ghosts',
  description: 'List the ghosts: deleted items, not on the board now (key, kind, name). They belong to the draft: a reload or a push keeps them until remove_ghosts drops them. restore_ghosts and remove_ghosts take the keys.',
  parameters: NO_ARGS,
  async run(ctx) {
    const store = ctx.ghosts;
    const rows = (store?.ghosts() ?? []).map((g) => ({ key: g.key, kind: g.kind, name: ghostName(g, store!.get) }));
    return json(rows, `list ghosts (${rows.length})`);
  },
};

const NO_GHOSTS = { get: () => undefined };

const readSelection: ToolDef = {
  name: 'read_selection',
  description: "Read what is selected on the board now (the user's clicks or your pick) and what the Inspector shows for it: its top tabs, the child tabs under Step (the selected workflow's assignment) and under Processor (its schemas), and the assignment shown; or the numbered pick list.",
  parameters: NO_ARGS,
  async run(ctx) {
    const b = ctx.store.state();
    const ghosts = ctx.ghosts ?? NO_GHOSTS;
    const sel = withPicks({ workflows: [], picks: [] }, ctx.commands.picks());
    const label = (p: (typeof sel.picks)[number]): string => {
      switch (p.kind) {
        case 'workflow': return `workflow ${b.workflows[p.id]?.name ?? p.id}`;
        case 'step': return `step ${b.steps[p.id]?.name ?? p.id}`;
        case 'cache': return `cache ${b.caches[p.id]?.name ?? p.id}`;
        case 'wire': return `wire ${b.steps[p.from]?.name ?? p.from} > ${b.steps[p.to]?.name ?? p.to}`;
        case 'entry': return `entry arrow ${b.workflows[p.workflowId]?.name ?? p.workflowId} > ${b.steps[p.stepId]?.name ?? p.stepId}`;
        case 'cacheLink': return `cache line ${b.workflows[p.workflowId]?.name ?? p.workflowId} > ${b.caches[p.cacheId]?.name ?? p.cacheId}`;
        case 'schema': return `schema ${b.schemas[p.id]?.name ?? p.id}`;
        case 'processor': return `processor ${b.processors[p.id]?.name ?? p.id}`;
        case 'ghost': { const g = ghosts.get(p.key); return `ghost ${g ? ghostName(g, ghosts.get) : p.key}`; }
      }
    };
    const picked = sel.picks.map(label);
    const list = pickListOf(sel, b);
    if (list) return json({ selected: picked, inspector: { pickList: list.map(label) } }, `read selection (${picked.length})`);
    const focus = focusOf(sel, b);
    if (!focus) return json({ selected: [], inspector: 'nothing: no item is selected' }, 'read selection (0)');
    const tabs = tabsOf(sel, b, ghosts).map((t) => t.label);
    if (focus.kind !== 'step') return json({ selected: picked, inspector: { tabs } }, `read selection (${picked.length})`);
    const step = b.steps[focus.id];
    const stepChildren = stepTabsOf(sel, b, focus.id);
    const pid = step?.processorId ?? null;
    const processorChildren = processorTabsOf(b, pid, pid !== null && (ctx.metricsOn?.(pid) ?? false)).map((c) => c.label);
    const shown = stepChildren.map((c) => {
      const wf = c.id.slice('assignment:'.length);
      const a = assignmentsOf(b, wf).find((x) => x.stepId === focus.id);
      return { workflow: c.label, assignment: a ? { id: a.id, name: a.name, payload: a.payload } : null };
    });
    return json({ selected: picked, inspector: { tabs, underStep: stepChildren.map((c) => c.label), underProcessor: processorChildren, assignmentsShown: shown } }, `read selection (${picked.length})`);
  },
};

export const READ_TOOLS: ToolDef[] = [listWorkflows, listProcessors, listCaches, listSchemas, readBoard, readEntity, readOutput, listGhosts, readSelection, readShown];
