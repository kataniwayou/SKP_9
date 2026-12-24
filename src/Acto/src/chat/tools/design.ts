import { CACHE_H, CACHE_W, STEP_H, STEP_W, WORKFLOW_H, WORKFLOW_W } from '../../board/geometry';
import { pickKey, livePicks, deletePicks, deleteRefusal } from '../../board/picks';
import { statusOf } from '../../live/liveState';
import type { Pick } from '../../board/selection';
import type { BoardState, ItemRef, LinePoints } from '../../design/board';
import { type LineRef, addCache, addEntry, addStep, addWire, bendCacheLine, bendEntry, bendWire, linkCache, moveItems, removeEntries, removeWires, setCacheField, setLinePoints, setEntryCron, unlinkCaches } from '../../design/edits';
import { restoreGhosts, withTheirWires, type GhostItem } from '../../design/ghosts';
import { roleClash } from '../../design/roles';
import type { Rect } from '../../model/geometry';
import type { Id } from '../../model/graph';
import { cronText } from '../../model/cronText';
import { copyClip, copyMessage, countWords, pasteClip, pasteMessage, readClip, writeClip, type PastedRef } from '../../operate/clipboard';
import { freeOffset } from '../../operate/freeOffset';
import type { ToolContext, ToolDef, ToolOutcome } from '../toolTypes';
import { applyEdit, applyState, CACHE_ID, done, fail, linesSince, NO_ARGS, onBoard, STEP_ID, text, toReveal, WORKFLOW_ID } from './common';
import { cardDeleteRefusal, onCard, shownRows } from './cards';
import { dropLoneGhostTicks, setCaches, setSchemas, setWorkflows } from '../../shell/shown';

const plural = (n: number, word: string) => `${n} ${word}${n === 1 ? '' : 's'}`;

/** Everything that stands on the board, as boxes. */
function boxes(b: BoardState): Rect[] {
  const at = (p: { x: number; y: number } | null) => p ?? { x: 0, y: 0 };
  return [
    ...Object.values(b.steps).map((s) => ({ ...at(s.at), w: STEP_W, h: STEP_H })),
    ...Object.values(b.caches).map((c) => ({ ...at(c.at), w: CACHE_W, h: CACHE_H })),
    ...Object.values(b.workflows).map((w) => ({ ...at(w.at), w: WORKFLOW_W, h: WORKFLOW_H })),
  ];
}

/** Where a new thing goes: the given spot, else the free spot nearest to the board's corner. */
function spot(ctx: ToolContext, args: Record<string, unknown>, w: number, h: number) {
  if (typeof args.x === 'number' && typeof args.y === 'number') return { x: args.x, y: args.y };
  return freeOffset([{ x: 0, y: 0, w, h }], boxes(ctx.store.state()), { x: 40, y: 40 });
}

const XY = { x: { type: 'number', description: 'Board x of the left edge (optional: a free spot).' }, y: { type: 'number', description: 'Board y of the top edge (optional).' } };

const addStepTool: ToolDef = {
  name: 'add_step',
  description: 'Add a step that runs a processor (list_processors gives the ids), on a free spot or at x, y. It is named after the processor unless `name` is given, version 1.0.0, unsaved until push. It takes part in no workflow until an entry arrow or wire reaches it. Answers its id.',
  parameters: { type: 'object', properties: { processor_id: { type: 'string' }, name: { type: 'string' }, ...XY }, required: ['processor_id'], additionalProperties: false },
  async run(ctx, args) {
    const pid = text(args, 'processor_id');
    const p = ctx.store.state().processors[pid] ?? ctx.processors().find((x) => x.id === pid);
    if (!p) return fail(`no processor ${pid === '' ? '(none given)' : pid}`, 'add step');
    const id = ctx.newId();
    const at = spot(ctx, args, STEP_W, STEP_H);
    const wanted = text(args, 'name').trim();
    const out = applyState(ctx, (b) => {
      const made = addStep(b, p, at, id);
      return wanted === '' ? made : { ...made, steps: { ...made.steps, [id]: { ...made.steps[id]!, name: wanted } } };
    }, 'add step', '');
    if (!out.ok) return out;
    // a new step is in no workflow: shown even while No workflow is unticked, as a toolbox drop is [spec rule 14]
    toReveal.push({ kind: 'step', id });
    const st = ctx.store.state().steps[id]!;
    return done(true, `added step ${st.name} ${st.version} (id ${id}) running ${p.name}; it is not saved yet`, `add step ${st.name}`);
  },
};

const addCacheTool: ToolDef = {
  name: 'add_cache',
  description: 'Add a cache named `name` (else cache, cache-2, …) with root `root`, version 1.0.0, unsaved until push, on a free spot or at x, y. BaseAPI refuses to save a cache without a root. Answers its id.',
  parameters: { type: 'object', properties: { name: { type: 'string' }, root: { type: 'string' }, ...XY }, additionalProperties: false },
  async run(ctx, args) {
    const id = ctx.newId();
    const at = spot(ctx, args, CACHE_W, CACHE_H);
    const name = text(args, 'name').trim();
    const root = text(args, 'root').trim();
    const out = applyState(ctx, (b) => {
      let made = addCache(b, at, id);
      if (name !== '') made = setCacheField(made, id, 'name', name);
      if (root !== '') made = setCacheField(made, id, 'root', root);
      return made;
    }, 'add cache', '');
    if (!out.ok) return out;
    toReveal.push({ kind: 'cache', id }); // listed by no workflow: shown as a new step is
    const c = ctx.store.state().caches[id]!;
    const noRoot = (c.root ?? '') === '' ? '; it has no root yet, and BaseAPI refuses to save a cache without one (set_field root)' : '';
    return done(true, `added cache ${c.name} ${c.version} (id ${id})${c.root ? ` with root ${c.root}` : ''}; it is not saved yet${noRoot}`, `add cache ${c.name}`);
  },
};

const FROM_TO = {
  type: 'object',
  properties: { from: { ...STEP_ID, description: 'The step the wire starts at.' }, to: { ...STEP_ID, description: 'The step that runs after it.' } },
  required: ['from', 'to'], additionalProperties: false,
};

function ends(ctx: ToolContext, args: Record<string, unknown>, action: string): { from: Id; to: Id } | { out: ToolOutcome } {
  const from = onBoard(ctx, 'step', text(args, 'from'), action);
  if ('out' in from) return from;
  const to = onBoard(ctx, 'step', text(args, 'to'), action);
  return 'out' in to ? to : { from: from.id, to: to.id };
}

const SIDE_POINT = { type: 'integer', minimum: 0, maximum: 3 };

/** The optional card sides a tool was given (`fromPoint`, `toPoint`, 0-3), or a failure naming the bad one. */
function sidePoints(args: Record<string, unknown>, keys: ('fromPoint' | 'toPoint')[], action: string): LinePoints | { out: ToolOutcome } {
  const pts: LinePoints = {};
  for (const key of keys) {
    const v = args[key];
    if (v === undefined || v === null) continue;
    if (typeof v !== 'number' || !Number.isInteger(v) || v < 0 || v > 3) return { out: fail(`${key} must be a card side 0–3`, action) };
    pts[key === 'fromPoint' ? 'from' : 'to'] = v;
  }
  return pts;
}

const connect: ToolDef = {
  name: 'connect',
  description: "Wire one step to another: the second runs after the first. A wire that already exists is refused. Loops are allowed (back up the chain, or a step to itself between two of its points); the dry run at Start checks the workflow. fromPoint and toPoint (card sides: 0 right, 1 bottom, 2 left, 3 top) say where it leaves and enters; left out, the classic right to left. A point keeps one role: a point a line enters is an input, one a line leaves is an output, so a wire out of an input point or into an output point is refused, with the reason.",
  parameters: {
    type: 'object',
    properties: { ...FROM_TO.properties, fromPoint: { ...SIDE_POINT, description: 'The side of `from` it leaves.' }, toPoint: { ...SIDE_POINT, description: 'The side of `to` it enters.' } },
    required: ['from', 'to'], additionalProperties: false,
  },
  async run(ctx, args) {
    const e = ends(ctx, args, 'connect');
    if ('out' in e) return e.out;
    const pts = sidePoints(args, ['fromPoint', 'toPoint'], 'connect');
    if ('out' in pts) return pts.out;
    const s = ctx.store.state().steps;
    return applyEdit(ctx, (b) => addWire(b, e.from, e.to, Object.keys(pts).length ? pts : undefined), 'connect', `wired ${s[e.from]!.name} to ${s[e.to]!.name}`);
  },
};

const disconnect: ToolDef = {
  name: 'disconnect', description: 'Remove the wire between two steps.',
  parameters: FROM_TO,
  async run(ctx, args) {
    const e = ends(ctx, args, 'disconnect');
    if ('out' in e) return e.out;
    if (!ctx.store.state().steps[e.from]!.nextStepIds.includes(e.to)) return fail(`no wire ${e.from} > ${e.to} on the board`, 'disconnect');
    return applyState(ctx, (b) => removeWires(b, [[e.from, e.to]]), 'disconnect', `removed the wire ${e.from} > ${e.to}`);
  },
};

const bendWireTool: ToolDef = {
  name: 'bend_wire',
  description: 'Bend a wire, as dragging it on the board does: x and y are how far its middle is pulled from its natural curve, in board units (y grows downward). Leave x and y out to straighten it. Layout only: nothing a workflow runs changes. One undoable edit.',
  parameters: {
    type: 'object',
    properties: { ...FROM_TO.properties, x: { type: 'number', description: 'Pull to the right (negative: left).' }, y: { type: 'number', description: 'Pull downward (negative: up).' } },
    required: ['from', 'to'], additionalProperties: false,
  },
  async run(ctx, args) {
    const e = ends(ctx, args, 'bend wire');
    if ('out' in e) return e.out;
    if (!ctx.store.state().steps[e.from]!.nextStepIds.includes(e.to)) return fail(`no wire ${e.from} > ${e.to} on the board`, 'bend wire');
    const hasX = typeof args.x === 'number', hasY = typeof args.y === 'number';
    if (hasX !== hasY) return fail('give both x and y to bend the wire, or neither to straighten it', 'bend wire');
    const bend = hasX ? { x: args.x as number, y: args.y as number } : null;
    if (bend && !(Number.isFinite(bend.x) && Number.isFinite(bend.y))) return fail('x and y must be finite numbers', 'bend wire');
    return applyState(ctx, (b) => bendWire(b, e.from, e.to, bend), 'bend wire',
      bend ? `bent the wire ${e.from} > ${e.to} by (${bend.x}, ${bend.y})` : `straightened the wire ${e.from} > ${e.to}`);
  },
};

const WF_STEP = { type: 'object', properties: { workflow_id: WORKFLOW_ID, step_id: STEP_ID }, required: ['workflow_id', 'step_id'], additionalProperties: false };
const WF_CACHE = { type: 'object', properties: { workflow_id: WORKFLOW_ID, cache_id: CACHE_ID }, required: ['workflow_id', 'cache_id'], additionalProperties: false };

function wfAnd(ctx: ToolContext, args: Record<string, unknown>, what: 'step' | 'cache', key: string, action: string): { wf: Id; other: Id } | { out: ToolOutcome } {
  const wf = onBoard(ctx, 'workflow', text(args, 'workflow_id'), action);
  if ('out' in wf) return wf;
  const o = onBoard(ctx, what, text(args, key), action);
  return 'out' in o ? o : { wf: wf.id, other: o.id };
}

const nameOf = (ctx: ToolContext, wf: Id) => ctx.store.state().workflows[wf]!.name;

const setEntry: ToolDef = {
  name: 'set_entry',
  description: "Draw the workflow's entry arrow to a step: the workflow starts there. One arrow per step. toPoint (a card side: 0 right, 1 bottom, 2 left, 3 top) says where it enters; left out, the left side. An arrow into one of the step's output points is refused, with the reason.",
  parameters: { ...WF_STEP, properties: { ...WF_STEP.properties, toPoint: { ...SIDE_POINT, description: 'The side of the step it enters.' } } },
  async run(ctx, args) {
    const t = wfAnd(ctx, args, 'step', 'step_id', 'set entry');
    if ('out' in t) return t.out;
    const pts = sidePoints(args, ['toPoint'], 'set entry');
    if ('out' in pts) return pts.out;
    const out = applyEdit(ctx, (b) => addEntry(b, t.wf, t.other, Object.keys(pts).length ? pts : undefined), 'set entry', `${nameOf(ctx, t.wf)} now starts at ${ctx.store.state().steps[t.other]!.name}`);
    if (out.kind === 'done' && out.ok) ctx.commands.focus(t.wf, [t.other]);
    return out;
  },
};

const removeEntry: ToolDef = {
  name: 'remove_entry', description: "Remove the workflow's entry arrow to a step.",
  parameters: WF_STEP,
  async run(ctx, args) {
    const t = wfAnd(ctx, args, 'step', 'step_id', 'remove entry');
    if ('out' in t) return t.out;
    if (!ctx.store.state().workflows[t.wf]!.entryStepIds.includes(t.other)) return fail(`${nameOf(ctx, t.wf)} has no entry arrow to ${t.other}`, 'remove entry');
    return applyState(ctx, (b) => removeEntries(b, [[t.wf, t.other]]), 'remove entry', `removed the entry arrow of ${nameOf(ctx, t.wf)} to ${t.other}`);
  },
};

const setEntryCronTool: ToolDef = {
  name: 'set_entry_cron', description: "Set or clear the cron of one entry arrow (an entry step of the workflow); value null or blank clears it. A cron has 5 fields, or 6 with seconds first (e.g. */10 * * * * * is every 10 seconds), at most 120 characters.",
  parameters: {
    type: 'object',
    properties: { workflow_id: WORKFLOW_ID, step_id: STEP_ID, value: { type: ['string', 'null'], description: 'The cron expression, or null to clear.' } },
    required: ['workflow_id', 'step_id', 'value'], additionalProperties: false,
  },
  async run(ctx, args) {
    const t = wfAnd(ctx, args, 'step', 'step_id', 'set entry cron');
    if ('out' in t) return t.out;
    if (!ctx.store.state().workflows[t.wf]!.entryStepIds.includes(t.other)) return fail(`${t.other} is not an entry step of ${nameOf(ctx, t.wf)}`, 'set entry cron');
    const value = typeof args.value === 'string' ? args.value : null;
    if (value?.trim()) {
      if (value.length > 120) return fail(`the cron is ${value.length} characters; at most 120`, 'set entry cron');
      const parsed = cronText(value);
      if ('problem' in parsed) return fail(`not a valid cron: ${parsed.problem}`, 'set entry cron');
    }
    return applyState(ctx, (b) => setEntryCron(b, t.wf, t.other, value), 'set entry cron', `${value?.trim() ? `set the cron of ${nameOf(ctx, t.wf)}'s entry arrow to ${t.other} to ${value.trim()}` : `cleared the cron of ${nameOf(ctx, t.wf)}'s entry arrow to ${t.other}`}`);
  },
};

const linkCacheTool: ToolDef = {
  name: 'link_cache', description: 'Link a cache to a workflow (the dashed line from its back). One line per cache.',
  parameters: WF_CACHE,
  async run(ctx, args) {
    const t = wfAnd(ctx, args, 'cache', 'cache_id', 'link cache');
    if ('out' in t) return t.out;
    return applyEdit(ctx, (b) => linkCache(b, t.wf, t.other), 'link cache', `${nameOf(ctx, t.wf)} now uses ${ctx.store.state().caches[t.other]!.name}`);
  },
};

const unlinkCacheTool: ToolDef = {
  name: 'unlink_cache', description: "Remove a workflow's line to a cache.",
  parameters: WF_CACHE,
  async run(ctx, args) {
    const t = wfAnd(ctx, args, 'cache', 'cache_id', 'unlink cache');
    if ('out' in t) return t.out;
    if (!ctx.store.state().workflows[t.wf]!.cacheIds.includes(t.other)) return fail(`${nameOf(ctx, t.wf)} does not use cache ${t.other}`, 'unlink cache');
    return applyState(ctx, (b) => unlinkCaches(b, [[t.wf, t.other]]), 'unlink cache', `${nameOf(ctx, t.wf)} no longer uses ${t.other}`);
  },
};

const bendCacheLineTool: ToolDef = {
  name: 'bend_cache_line',
  description: "Bend a workflow's dashed line to a cache, as dragging it on the board does: x and y are how far its middle is pulled from its natural curve, in board units (y grows downward). Leave x and y out to straighten it. Layout only: nothing a workflow runs changes. One undoable edit.",
  parameters: {
    type: 'object',
    properties: { ...WF_CACHE.properties, x: { type: 'number', description: 'Pull to the right (negative: left).' }, y: { type: 'number', description: 'Pull downward (negative: up).' } },
    required: WF_CACHE.required, additionalProperties: false,
  },
  async run(ctx, args) {
    const t = wfAnd(ctx, args, 'cache', 'cache_id', 'bend cache line');
    if ('out' in t) return t.out;
    if (!ctx.store.state().workflows[t.wf]!.cacheIds.includes(t.other)) return fail(`${nameOf(ctx, t.wf)} does not use cache ${t.other}`, 'bend cache line');
    const hasX = typeof args.x === 'number', hasY = typeof args.y === 'number';
    if (hasX !== hasY) return fail('give both x and y to bend the line, or neither to straighten it', 'bend cache line');
    const bend = hasX ? { x: args.x as number, y: args.y as number } : null;
    if (bend && !(Number.isFinite(bend.x) && Number.isFinite(bend.y))) return fail('x and y must be finite numbers', 'bend cache line');
    return applyState(ctx, (b) => bendCacheLine(b, t.wf, t.other, bend), 'bend cache line',
      bend ? `bent ${nameOf(ctx, t.wf)}'s line to ${t.other} by (${bend.x}, ${bend.y})` : `straightened ${nameOf(ctx, t.wf)}'s line to ${t.other}`);
  },
};

const bendEntryTool: ToolDef = {
  name: 'bend_entry',
  description: "Bend a workflow's entry arrow (from a point of its circle into an entry step), as dragging it on the board does: x and y are how far its middle is pulled from its natural curve, in board units (y grows downward). Leave x and y out to straighten it. Layout only: nothing a workflow runs changes. One undoable edit.",
  parameters: {
    type: 'object',
    properties: { ...WF_STEP.properties, x: { type: 'number', description: 'Pull to the right (negative: left).' }, y: { type: 'number', description: 'Pull downward (negative: up).' } },
    required: WF_STEP.required, additionalProperties: false,
  },
  async run(ctx, args) {
    const t = wfAnd(ctx, args, 'step', 'step_id', 'bend entry');
    if ('out' in t) return t.out;
    if (!ctx.store.state().workflows[t.wf]!.entryStepIds.includes(t.other)) return fail(`${nameOf(ctx, t.wf)} does not start at ${t.other}`, 'bend entry');
    const hasX = typeof args.x === 'number', hasY = typeof args.y === 'number';
    if (hasX !== hasY) return fail('give both x and y to bend the arrow, or neither to straighten it', 'bend entry');
    const bend = hasX ? { x: args.x as number, y: args.y as number } : null;
    if (bend && !(Number.isFinite(bend.x) && Number.isFinite(bend.y))) return fail('x and y must be finite numbers', 'bend entry');
    return applyState(ctx, (b) => bendEntry(b, t.wf, t.other, bend), 'bend entry',
      bend ? `bent ${nameOf(ctx, t.wf)}'s entry arrow into ${t.other} by (${bend.x}, ${bend.y})` : `straightened ${nameOf(ctx, t.wf)}'s entry arrow into ${t.other}`);
  },
};

/** The line's current points with the patch laid over them: an end left out stays, null clears it. */
function mergedPoints(b: BoardState, line: LineRef, patch: { from?: number | null; to?: number | null }): LinePoints {
  const map = line.kind === 'wire' ? b.steps[line.from]?.points : line.kind === 'entry' ? b.workflows[line.wf]?.entryPoints : b.workflows[line.wf]?.cachePoints;
  const key = line.kind === 'wire' ? line.to : line.kind === 'entry' ? line.step : line.cache;
  const now = map?.[key] ?? {};
  const pick = (end: 'from' | 'to') => (patch[end] === undefined ? now[end] : patch[end] ?? undefined);
  return { from: pick('from'), to: pick('to') };
}

const setLinePointsTool: ToolDef = {
  name: 'set_line_points',
  description: "Choose where lines leave and enter (on the board the user deletes the line and draws it again from the point they want). A step or cache card has four points, one per side: 0 right, 1 bottom, 2 left, 3 top. A workflow is a circle with twelve points: 0 at the right (3 o'clock), then every 30 degrees clockwise on screen (3 is bottom, 6 is left, 9 is top). Lines: kind 'wire' (from and to: step ids; fromPoint and toPoint are card sides 0-3), kind 'entry' (workflowId and stepId; fromPoint is a circle point 0-11, toPoint a card side 0-3) and kind 'cache' (workflowId and cacheId; fromPoint is a circle point 0-11, toPoint a card side 0-3). An end left out keeps its current point; null puts that end back on its classic side. Layout only: nothing a workflow runs changes. All the lines given are one undoable edit.",
  parameters: {
    type: 'object',
    properties: {
      lines: {
        type: 'array',
        items: {
          type: 'object',
          properties: {
            kind: { type: 'string', enum: ['wire', 'entry', 'cache'] },
            from: { type: 'string', description: 'wire: the step it leaves.' },
            to: { type: 'string', description: 'wire: the step it runs into.' },
            workflowId: { type: 'string', description: 'entry and cache: the workflow.' },
            stepId: { type: 'string', description: 'entry: the entry step.' },
            cacheId: { type: 'string', description: 'cache: the cache.' },
            fromPoint: { type: ['integer', 'null'], description: 'Where it leaves: a card side 0-3 (wire), or a circle point 0-11 (entry and cache). Leave out to keep it; null for the classic side.' },
            toPoint: { type: ['integer', 'null'], description: 'Where it enters: a card side 0-3. Leave out to keep it; null for the classic side.' },
          },
          required: ['kind'], additionalProperties: false,
        },
      },
    },
    required: ['lines'], additionalProperties: false,
  },
  async run(ctx, args) {
    const act = 'set line points';
    const list = Array.isArray(args.lines) ? args.lines : [];
    if (list.length === 0) return fail('no lines given', act);
    const b0 = ctx.store.state();
    const edits: { line: LineRef; patch: { from?: number | null; to?: number | null }; label: string }[] = [];
    for (const raw of list) {
      const r = (raw ?? {}) as Record<string, unknown>;
      let line: LineRef, label: string;
      let fromMax = 3, fromWhat = 'card side 0–3';
      if (r.kind === 'wire') {
        const from = text(r, 'from'), to = text(r, 'to');
        if (!b0.steps[from]?.nextStepIds.includes(to)) return fail(`no wire ${from} > ${to} on the board`, act);
        line = { kind: 'wire', from, to }; label = `the wire ${from} > ${to}`;
      } else if (r.kind === 'entry') {
        const wf = onBoard(ctx, 'workflow', text(r, 'workflowId'), act);
        if ('out' in wf) return wf.out;
        const step = text(r, 'stepId');
        if (!b0.workflows[wf.id]!.entryStepIds.includes(step)) return fail(`${nameOf(ctx, wf.id)} does not start at ${step}`, act);
        line = { kind: 'entry', wf: wf.id, step }; label = `${nameOf(ctx, wf.id)}'s entry arrow into ${step}`; fromMax = 11; fromWhat = 'workflow point 0–11';
      } else if (r.kind === 'cache') {
        const wf = onBoard(ctx, 'workflow', text(r, 'workflowId'), act);
        if ('out' in wf) return wf.out;
        const cache = text(r, 'cacheId');
        if (!b0.workflows[wf.id]!.cacheIds.includes(cache)) return fail(`${nameOf(ctx, wf.id)} does not use cache ${cache}`, act);
        line = { kind: 'cache', wf: wf.id, cache }; label = `${nameOf(ctx, wf.id)}'s line to ${cache}`; fromMax = 11; fromWhat = 'workflow point 0–11';
      } else return fail('each line needs a kind: wire, entry or cache', act);
      const patch: { from?: number | null; to?: number | null } = {};
      for (const [key, max, what] of [['fromPoint', fromMax, fromWhat], ['toPoint', 3, 'card side 0–3']] as const) {
        const v = r[key];
        if (v === undefined) continue;
        if (v !== null && (typeof v !== 'number' || !Number.isInteger(v) || v < 0 || v > max)) return fail(`${key} must be a ${what} (or null for the classic side) for ${label}`, act);
        patch[key === 'fromPoint' ? 'from' : 'to'] = v;
      }
      edits.push({ line, patch, label });
    }
    const apply = (b: BoardState) => edits.reduce((out, e) => setLinePoints(out, e.line, mergedPoints(out, e.line, e.patch)), b);
    // one role per point [user, 2026-12-24]: refused when the moved ends leave a step point both entered and left
    const clash = roleClash(apply(b0));
    if (clash && !roleClash(b0)) return fail(clash, act);
    return applyState(ctx, apply, act,
      `set the points of ${edits.length === 1 ? edits[0].label : plural(edits.length, 'line')}`);
  },
};

const moveBlocks: ToolDef = {
  name: 'move_blocks',
  description: 'Move steps, caches or workflow circles, and (while the Schemas mode is on) schema and processor cards, to new board positions (their top-left corner), as one change. A card move saves only its place: it changes nothing a workflow runs.',
  parameters: {
    type: 'object',
    properties: { blocks: { type: 'array', items: { type: 'object', properties: { kind: { type: 'string', enum: ['step', 'cache', 'workflow', 'schema', 'processor'] }, id: { type: 'string' }, x: { type: 'number' }, y: { type: 'number' } }, required: ['kind', 'id', 'x', 'y'], additionalProperties: false } } },
    required: ['blocks'], additionalProperties: false,
  },
  async run(ctx, args) {
    const list = Array.isArray(args.blocks) ? args.blocks : [];
    const moved: { ref: ItemRef; at: { x: number; y: number } }[] = [];
    for (const raw of list) {
      const r = (raw ?? {}) as Record<string, unknown>;
      const kind = r.kind === 'step' || r.kind === 'cache' || r.kind === 'workflow' || r.kind === 'schema' || r.kind === 'processor' ? r.kind : null;
      if (kind === null) return fail('each block needs a kind: step, cache, workflow, schema or processor', 'move blocks');
      const t = kind === 'schema' || kind === 'processor' ? onCard(ctx, kind, text(r, 'id'), 'move blocks') : onBoard(ctx, kind, text(r, 'id'), 'move blocks');
      if ('out' in t) return t.out;
      if (typeof r.x !== 'number' || typeof r.y !== 'number') return fail(`block ${t.id} needs a number x and y`, 'move blocks');
      moved.push({ ref: { kind, id: t.id }, at: { x: r.x, y: r.y } });
    }
    if (moved.length === 0) return fail('no blocks given', 'move blocks');
    return applyState(ctx, (b) => moveItems(b, moved), 'move blocks', `moved ${plural(moved.length, 'block')}`);
  },
};

/** One item of a pick call as a Pick, checked against the board; the failed outcome otherwise. */
function toPick(ctx: ToolContext, r: Record<string, unknown>): Pick | { out: ToolOutcome } {
  const b = ctx.store.state();
  const bad = (msg: string) => ({ out: fail(msg, 'pick') });
  switch (r.kind) {
    case 'workflow': case 'step': case 'cache': {
      const t = onBoard(ctx, r.kind, text(r, 'id'), 'pick');
      return 'out' in t ? t : ({ kind: r.kind, id: t.id } as Pick);
    }
    case 'schema': case 'processor': {
      const t = onCard(ctx, r.kind, text(r, 'id'), 'pick');
      return 'out' in t ? t : ({ kind: r.kind, id: t.id } as Pick);
    }
    case 'wire': {
      const from = text(r, 'from'), to = text(r, 'to');
      return b.steps[from]?.nextStepIds.includes(to) ? { kind: 'wire', from, to } : bad(`no wire ${from} > ${to} on the board`);
    }
    case 'entry': {
      const w = text(r, 'workflow_id'), s = text(r, 'step_id');
      return b.workflows[w]?.entryStepIds.includes(s) ? { kind: 'entry', workflowId: w, stepId: s } : bad(`no entry arrow ${w} > ${s} on the board`);
    }
    case 'cacheLink': {
      const w = text(r, 'workflow_id'), c = text(r, 'cache_id');
      return b.workflows[w]?.cacheIds.includes(c) ? { kind: 'cacheLink', workflowId: w, cacheId: c } : bad(`no cache line ${w} > ${c} on the board`);
    }
    default: return bad('each item needs a kind: workflow, step, cache, wire, entry, cacheLink, schema or processor');
  }
}

const pickTool: ToolDef = {
  name: 'pick',
  description: 'Replace what is picked on the board (what copy and delete_picked act on; an empty list picks nothing). Items: {kind: step|cache|workflow, id}, {kind: wire, from, to}, {kind: entry, workflow_id, step_id}, {kind: cacheLink, workflow_id, cache_id}, and while the Schemas mode is on {kind: schema|processor, id} (a processor card is a processor no step uses). Taken as given: the picked workflow circles are the selected workflows, and nothing else stays selected.',
  parameters: {
    type: 'object',
    properties: { items: { type: 'array', items: { type: 'object', properties: {
      kind: { type: 'string', enum: ['workflow', 'step', 'cache', 'wire', 'entry', 'cacheLink', 'schema', 'processor'] }, id: { type: 'string' },
      from: { type: 'string' }, to: { type: 'string' }, workflow_id: { type: 'string' }, step_id: { type: 'string' }, cache_id: { type: 'string' },
    }, required: ['kind'], additionalProperties: false } } },
    required: ['items'], additionalProperties: false,
  },
  async run(ctx, args) {
    const raw = Array.isArray(args.items) ? args.items : [];
    const picks: Pick[] = [];
    for (const item of raw) {
      const p = toPick(ctx, (item ?? {}) as Record<string, unknown>);
      if ('out' in p) return p.out;
      if (!picks.some((x) => pickKey(x) === pickKey(p))) picks.push(p);
    }
    ctx.commands.setPicks(picks);
    return done(true, picks.length === 0 ? 'picked nothing' : `picked ${plural(picks.length, 'item')}`, `pick ${picks.length}`);
  },
};

const copy: ToolDef = {
  name: 'copy',
  description: "Copy workflows (circles), steps and caches for paste: the ids given, or the picked ones when none is given. A paste makes new ones with every field the same but the name (and a cache's root, unique, named on like the name); the wires among copied steps are copied; a workflow copied alone pastes alone (no entry arrows, cache lines or assignments, like a step alone); copied with steps or caches it keeps its entry steps, caches and assignments (shared rows), joined to the copies of those copied with it. A step copied without its workflow gets no payloads.",
  parameters: { type: 'object', properties: {
    workflow_ids: { type: 'array', items: { type: 'string' } },
    step_ids: { type: 'array', items: { type: 'string' } },
    cache_ids: { type: 'array', items: { type: 'string' } },
  }, additionalProperties: false },
  async run(ctx, args) {
    const ids = (k: string) => (Array.isArray(args[k]) ? (args[k] as unknown[]).map(String) : null);
    const given = [['workflow', ids('workflow_ids')], ['step', ids('step_ids')], ['cache', ids('cache_ids')]] as const;
    let refs: ItemRef[];
    if (given.some(([, xs]) => xs !== null)) {
      refs = [];
      for (const [kind, xs] of given) {
        for (const id of xs ?? []) { const t = onBoard(ctx, kind, id, 'copy'); if ('out' in t) return t.out; refs.push({ kind, id }); }
      }
    } else {
      // [user, 2026-11-26] no Copy on schemas, and a processor is never copied: a pick with a card copies nothing
      if (ctx.commands.picks().some((p) => p.kind === 'schema' || p.kind === 'processor')) {
        return fail('schemas and processors are never copied: pick only workflows, steps or caches', 'copy');
      }
      refs = ctx.commands.picks().flatMap((p) => (p.kind === 'workflow' || p.kind === 'step' || p.kind === 'cache' ? [{ kind: p.kind, id: p.id }] : []));
    }
    const clip = copyClip(ctx.store.state(), refs);
    if (!clip) return fail('nothing to copy: pick workflows, steps or caches, or give their ids', 'copy');
    writeClip(ctx.session, clip);
    const msg = copyMessage(clip);
    ctx.output.log(msg, 'ok');
    return done(true, msg, 'copy');
  },
};

const paste: ToolDef = {
  name: 'paste', description: 'Paste what was copied as new workflows, steps and caches on free board (new names, every other field the same, unsaved; links and payloads as copy says) and pick them.',
  parameters: NO_ARGS,
  async run(ctx) {
    const clip = readClip(ctx.session);
    if (!clip) return fail('nothing copied yet', 'paste');
    let pasted: PastedRef[] = [];
    let notes: string[] = [];
    const out = applyState(ctx, (b) => { const r = pasteClip(b, clip, ctx.newId); pasted = r.pasted; notes = r.notes; return r.state; }, 'paste', '');
    if (!out.ok) return out;
    writeClip(ctx.session, { ...clip, pasted: clip.pasted + 1 });
    ctx.commands.setPicks(pasted.map((p) => ({ ...p })));
    const s = ctx.store.state();
    const names = pasted.map((p) => `${p.kind} ${(p.kind === 'step' ? s.steps : p.kind === 'cache' ? s.caches : s.workflows)[p.id]!.name}`).join(', ');
    const msg = pasteMessage(pasted);
    ctx.output.log(msg, 'ok');
    for (const note of notes) ctx.output.log(note, 'warn');
    const n = (k: ItemRef['kind']) => pasted.filter((p) => p.kind === k).length;
    return done(true, `pasted ${countWords({ workflows: n('workflow'), steps: n('step'), caches: n('cache') })}: ${names}; they are picked and not saved yet`, 'paste');
  },
};

const describePicks = (picks: Pick[]): string => {
  const n = (k: Pick['kind']) => picks.filter((p) => p.kind === k).length;
  return ([['workflow', 'workflow'], ['step', 'step'], ['cache', 'cache'], ['wire', 'wire'], ['entry', 'entry arrow'], ['cacheLink', 'cache line'], ['schema', 'orphan schema'], ['processor', 'processor']] as const)
    .flatMap(([k, w]) => (n(k) > 0 ? [plural(n(k), w)] : [])).join(', ');
};

const parsePicks = (pin: string | undefined): Pick[] | null => {
  try { const v: unknown = JSON.parse(pin ?? ''); return Array.isArray(v) ? (v as Pick[]) : null; } catch { return null; }
};

const deletePicked: ToolDef = {
  name: 'delete_picked',
  description: 'Delete what is picked: workflows (with the payloads only they use), steps (with their wires, entry arrows and payloads), caches, wires, entry arrows and cache lines, as one change; or, picked on their own, orphan schemas. Each is a ghost until Save. Nothing is deleted when a picked workflow runs (or its run state is not known), nor when the picks hold a wired or held schema, a processor (never deleted), or orphan schemas mixed with other items. The user is asked first; what they confirm is exactly what was picked then.',
  parameters: NO_ARGS,
  async run(ctx, _args, answer, pin) {
    const asked = answer === undefined;
    const picks = asked ? ctx.commands.picks() : parsePicks(pin);
    if (picks === null) return fail('the question lost what it named: pick again', 'delete picked');
    const live = livePicks(picks, ctx.store.state());
    if (live.length === 0) return fail('nothing is picked: pick what to delete first', 'delete picked');
    const refused = [...cardDeleteRefusal(live, ctx.store.state()), ...deleteRefusal(live, ctx.store.state(), ctx.store.base(), (wf) => statusOf(ctx.live.getState(), wf))];
    if (refused.length) {
      for (const line of refused) ctx.output.log(line, 'warn');
      return fail(refused.join('; '), 'delete picked refused');
    }
    if (asked) return { kind: 'ask', question: { text: `Delete ${describePicks(live)}?`, choices: ['Delete', 'Cancel'], pin: JSON.stringify(live) } };
    if (answer !== 'Delete') return fail('the user declined', 'user declined: delete picked');
    const out = applyState(ctx, (b) => deletePicks(b, live), 'delete picked', `deleted ${describePicks(live)}`);
    if (out.kind === 'done' && out.ok) ctx.commands.setPicks([]);
    return out;
  },
};

function history(ctx: ToolContext, way: 'undo' | 'redo'): ToolOutcome {
  const before = ctx.store.state();
  const mark = ctx.output.lines().at(-1);
  if (way === 'undo') ctx.store.undo(); else ctx.store.redo();
  const lines = linesSince(ctx, mark);
  const entries = lines.map((l) => ({ kind: 'output' as const, text: l.text, level: l.level, name: 'board' }));
  if (ctx.store.state() === before) return fail(lines.map((l) => l.text).join('; ') || `nothing to ${way}`, `${way} failed`, entries);
  return done(true, `${way === 'undo' ? 'undid' : 'redid'} the last change on the board`, way, entries);
}

const undo: ToolDef = {
  name: 'undo', description: "Undo the last change on the board (the one history the user's Undo uses).",
  parameters: NO_ARGS, run: async (ctx) => history(ctx, 'undo'),
};
const redo: ToolDef = {
  name: 'redo', description: 'Redo the change last undone on the board.',
  parameters: NO_ARGS, run: async (ctx) => history(ctx, 'redo'),
};

/** The name a ghost shows on the board (a link: its two ends). */
export function ghostName(g: GhostItem, lookup: (key: string) => GhostItem | undefined): string {
  const named = (key: string, id: string) => { const x = lookup(key); return x && 'row' in x ? x.row.name : id; };
  switch (g.kind) {
    case 'step': case 'cache': case 'workflow': case 'schema': return g.row.name;
    case 'wire': return `${named(`step:${g.from}`, g.from)} > ${named(`step:${g.to}`, g.to)}`;
    case 'entry': return `${named(`workflow:${g.workflowId}`, g.workflowId)} > ${named(`step:${g.stepId}`, g.stepId)}`;
    case 'cacheLink': return `${named(`workflow:${g.workflowId}`, g.workflowId)} > ${named(`cache:${g.cacheId}`, g.cacheId)}`;
  }
}

const GHOSTS_ARG = {
  type: 'object',
  properties: { ghosts: { type: 'array', items: { type: 'string' }, description: 'Ghost keys (list_ghosts gives them, e.g. step:<id>) or the names of deleted steps, caches or workflows.' } },
  required: ['ghosts'], additionalProperties: false,
};

/** The ghosts the call names, by key or by name (a name must match exactly one ghost), or the failed outcome. */
function ghostsOf(ctx: ToolContext, args: Record<string, unknown>, action: string): GhostItem[] | { out: ToolOutcome } {
  const store = ctx.ghosts;
  if (!store) return { out: fail('no ghosts here', action) };
  const wanted = Array.isArray(args.ghosts) ? args.ghosts.map(String) : [];
  if (wanted.length === 0) return { out: fail('no ghosts given', action) };
  const out: GhostItem[] = [];
  for (const w of wanted) {
    const byKey = store.get(w);
    const hits = byKey ? [byKey] : store.ghosts().filter((g) => ghostName(g, store.get) === w);
    if (hits.length === 0) return { out: fail(`no ghost ${w}: list_ghosts gives them`, action) };
    if (hits.length > 1) return { out: fail(`${hits.length} ghosts are named ${w}: give a key (${hits.map((g) => g.key).join(', ')})`, action) };
    if (!out.includes(hits[0]!)) out.push(hits[0]!);
  }
  return out;
}

const restoreGhostsTool: ToolDef = {
  name: 'restore_ghosts',
  description: "Put deleted items (ghosts) back on the board as one undoable edit, as the ghost toolbar's Restore does: the same row when BaseAPI still has it (an unsaved delete), else a new unsaved row. A restored step brings back its ghost wires (in and out) whose other end is on the board. A wire, entry arrow or cache line restored on its own comes back only when both its ends are on the board (else refused: restore <name> first).",
  parameters: GHOSTS_ARG,
  async run(ctx, args) {
    const items = ghostsOf(ctx, args, 'restore ghosts');
    if ('out' in items) return items.out;
    const store = ctx.ghosts!;
    const names = items.map((g) => ghostName(g, store.get)).join(', ');
    // what comes back must be seen: a restored item can be hidden by its workflows [spec rule 14]; a wire, entry or cache line by its ends
    for (const g of withTheirWires(ctx.store.state(), items, store.ghosts())) {
      if (g.kind === 'step' || g.kind === 'cache' || g.kind === 'workflow') toReveal.push({ kind: g.kind, id: g.row.id });
      else if (g.kind === 'wire') toReveal.push({ kind: 'step', id: g.from }, { kind: 'step', id: g.to });
      else if (g.kind === 'entry') toReveal.push({ kind: 'workflow', id: g.workflowId }, { kind: 'step', id: g.stepId });
      else if (g.kind === 'cacheLink') toReveal.push({ kind: 'workflow', id: g.workflowId }, { kind: 'cache', id: g.cacheId });
    }
    return applyEdit(ctx, (b) => restoreGhosts(b, ctx.store.base(), withTheirWires(b, items, store.ghosts()), store.get), 'restore ghosts', `restored ${names}; not saved yet`);
  },
};

const removeGhostsTool: ToolDef = {
  name: 'remove_ghosts',
  description: "Drop ghosts from the draft, as the ghost toolbar's Remove does. Nothing changes in BaseAPI and it is not an undo step.",
  parameters: GHOSTS_ARG,
  async run(ctx, args) {
    const items = ghostsOf(ctx, args, 'remove ghosts');
    if ('out' in items) return items.out;
    const store = ctx.ghosts!;
    const names = items.map((g) => ghostName(g, store.get)).join(', ');
    store.remove(items.map((g) => g.key));
    return done(true, `removed the ghost${items.length === 1 ? '' : 's'} ${names}`, 'remove ghosts');
  },
};

const SECTION = (what: string, groups: string | null) => ({
  type: 'object',
  description: `Which ${what} to show or hide. An entry is an id${groups ? `, an exact name (any case) or a group: ${groups}` : ' or an exact name (any case)'}.`,
  properties: {
    show: { type: 'array', items: { type: 'string' } }, hide: { type: 'array', items: { type: 'string' } },
    all: { type: 'boolean', description: 'Show every row first.' }, none: { type: 'boolean', description: 'Hide every row (after all).' },
  },
  additionalProperties: false,
});

interface Section { show: string[]; hide: string[]; all: boolean; none: boolean }
function sectionOf(raw: unknown, name: string): Section | string {
  if (raw === undefined) return { show: [], hide: [], all: false, none: false };
  if (typeof raw !== 'object' || raw === null || Array.isArray(raw)) return `${name} must be an object`;
  const r = raw as Record<string, unknown>;
  const list = (k: string): string[] | string => {
    if (r[k] === undefined) return [];
    return Array.isArray(r[k]) && (r[k] as unknown[]).every((x) => typeof x === 'string') ? (r[k] as string[]) : `${name}.${k} must be a list of text`;
  };
  const flag = (k: string): boolean | string => (r[k] === undefined ? false : typeof r[k] === 'boolean' ? (r[k] as boolean) : `${name}.${k} must be true or false`);
  const show = list('show'), hide = list('hide'), all = flag('all'), none = flag('none');
  for (const v of [show, hide, all, none]) if (typeof v === 'string') return v;
  return { show: show as string[], hide: hide as string[], all: all as boolean, none: none as boolean };
}

/** The ids an entry names: an id, an exact name (any case) or a group; none when it is unknown. */
function match<R extends { id: string; name: string; group: string }>(rows: R[], entry: string, groups: string[]): string[] {
  const e = entry.trim().toLowerCase();
  const byGroup = groups.includes(e) ? rows.filter((r) => (r.group === 'none' ? 'no-workflow' : r.group) === e) : [];
  const direct = rows.filter((r) => r.id === entry || r.id.toLowerCase() === e || r.name.toLowerCase() === e);
  return [...new Set([...byGroup, ...direct].map((r) => r.id))];
}

const setShownTool: ToolDef = {
  name: 'set_shown',
  description: "Change what the board shows, as the Show ▾ menu above the board does (the browser remembers it; no board change, so undo does not reverse it). `workflows`, `caches` and `schemas` are all optional, and so is every field in them: `all` then `none` apply first, then `show`, then `hide`. A workflow shown draws its workflow circle, its steps and its caches; a hidden one draws none of them (a step several workflows reach is drawn while one is shown). A cache has its own tick that only hides: a cache is drawn while its tick is on and a workflow listing it is shown (one no workflow lists follows no-workflow). A schema is drawn only while shown (a wired one also needs a shown step); a schema shown turns the Schemas mode on, and the processors no step uses that hold it are drawn as cards. Entries are ids, exact names (any case) or groups: running, stopped, no-workflow (steps in no workflow) for workflows; orphan, held, wired for schemas; caches have no groups. Unknown entries are listed in the answer; when every entry is unknown nothing changes. read_shown gives the rows.",
  parameters: {
    type: 'object',
    properties: {
      workflows: SECTION('workflows', 'running, stopped, no-workflow'),
      caches: SECTION('caches', null),
      schemas: SECTION('schemas', 'orphan, held, wired'),
    },
    additionalProperties: false,
  },
  async run(ctx, args) {
    const action = 'show';
    const w = sectionOf(args.workflows, 'workflows');
    const sc = sectionOf(args.schemas, 'schemas');
    const ca = sectionOf(args.caches, 'caches');
    if (typeof w === 'string') return fail(w, action);
    if (typeof sc === 'string') return fail(sc, action);
    if (typeof ca === 'string') return fail(ca, action);
    const given = (s: Section) => s.show.length + s.hide.length > 0 || s.all || s.none;
    if (!given(w) && !given(sc) && !given(ca)) return fail('nothing to change: give workflows, caches and/or schemas with show, hide, all or none', action);

    const rows = shownRows(ctx);
    const wfRows = rows.workflows;
    let next = ctx.commands.shown();
    const unknown: string[] = [];
    let entries = 0;
    const resolve = <R extends { id: string; name: string; group: string }>(list: R[], entry: string, groups: string[]) => {
      entries++;
      const ids = match(list, entry, groups);
      if (ids.length === 0) unknown.push(entry);
      return ids;
    };
    const run = (s: Section, list: { id: string; name: string; group: string }[], groups: string[], set: (ids: string[], show: boolean) => void) => {
      if (s.all) set(list.map((r) => r.id), true);
      if (s.none) set(list.map((r) => r.id), false);
      for (const e of s.show) set(resolve(list, e, groups), true);
      for (const e of s.hide) set(resolve(list, e, groups), false);
    };
    run(w, wfRows, ['running', 'stopped', 'no-workflow'], (ids, show) => { next = setWorkflows(next, ids, show); });
    run(ca, rows.caches.map((x) => ({ id: x.id, name: x.name, group: 'cache' })), [], (ids, show) => { next = setCaches(next, ids, show); });
    run(sc, rows.schemas, ['orphan', 'held', 'wired'], (ids, show) => {
      // an untick that leaves only a deleted schema's ghost ticked turns the mode off, as the menu's does
      next = show ? setSchemas(next, ids, true) : dropLoneGhostTicks(setSchemas(next, ids, false), ctx.store.state());
    });
    if (entries > 0 && unknown.length === entries && !w.all && !w.none && !sc.all && !sc.none && !ca.all && !ca.none) {
      return fail(`nothing changed: no workflow, cache or schema matches ${unknown.join(', ')} (read_shown gives the rows; an entry is an id, an exact name or a group)`, action);
    }
    ctx.commands.setShown(next);
    const now = ctx.commands.shown();
    const realIds = Object.keys(ctx.store.state().workflows);
    const hidden = new Set(now.hiddenWorkflows);
    const n = realIds.filter((id) => !hidden.has(id)).length;
    const schemas = now.shownSchemas.length > 0 ? `${now.shownSchemas.length} shown` : 'off';
    const cacheIds = Object.keys(ctx.store.state().caches);
    const offCaches = new Set(now.hiddenCaches);
    const ticked = cacheIds.filter((id) => !offCaches.has(id)).length;
    const caches = ticked < cacheIds.length ? ` · ${ticked} of ${cacheIds.length} caches ticked` : '';
    const tail = unknown.length > 0 ? ` · unknown: ${unknown.join(', ')}` : '';
    return done(true, `${n} of ${realIds.length} workflows shown${caches} · schemas: ${schemas}${tail}`, action);
  },
};

export const DESIGN_TOOLS: ToolDef[] = [
  addStepTool, addCacheTool, connect, disconnect, bendWireTool, setLinePointsTool, bendEntryTool, setEntry, removeEntry, setEntryCronTool, linkCacheTool, unlinkCacheTool, bendCacheLineTool,
  moveBlocks, pickTool, copy, paste, deletePicked, undo, redo, restoreGhostsTool, removeGhostsTool, setShownTool,
];
