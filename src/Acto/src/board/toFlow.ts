import { Position, type Edge, type Node } from '@xyflow/react';
import { CLASSIC, cardPoint, circlePoint, circlePosition, handleId, sidePosition } from './points';
import type { LiveStatus } from '../api/liveStatus';
import type { BoardState, LinePoints, Slot } from '../design/board';
import { schemaRefs, schemaStates, steplessProcessors } from '../design/schemaStates';
import { reachableStepIds } from '../model/reachability';
import type { GhostItem } from '../design/ghosts';
import { assignmentOf } from '../design/payloads';
import type { Id } from '../model/graph';
import { payloadKeyCount } from '../model/assignments';
import { PROCESSOR_H, PROCESSOR_W, SCHEMA_H, SCHEMA_W } from '../model/geometry';
import { CACHE_H, CACHE_W, CIRCLE_D, CIRCLE_X, STEP_H, STEP_W, WORKFLOW_H, WORKFLOW_W } from './geometry';
import { nodeId } from './connect';
import { stepPointRoles } from '../design/roles';
import { hueOf } from './hues';
import type { Pick } from './selection';
import type { Visible } from './visible';

/** What the board shows besides the rows: the selected workflows, the picks, the live reading of each workflow and the ghosts. */
export interface BoardView {
  /** The selected workflows, in selection order: each carries its hue. Nothing dims. */
  workflows: Id[];
  /** Everything picked, in pick order. */
  picks: Pick[];
  live: (workflowId: Id) => LiveStatus;
  /** The problems the workflow's last dry run found (the circle's badge); none without it. */
  problems?: (workflowId: Id) => number;
  /** Whether the last Save failed on this item (`workflow:<id>`, `step:<id>`, `cache:<id>`): its failure outline. */
  failed?: (key: string) => boolean;
  /** Whether the item (`workflow:<id>`, `step:<id>`, `cache:<id>`) has unsaved changes: its unsaved mark. */
  unsaved?: (key: string) => boolean;
  /** Deleted items seen earlier this session: drawn faded at their last place, draggable, not connectable. */
  ghosts?: GhostItem[];
  /** What the board draws, from the Show state [spec rules 1-3]. Absent: everything, and the Schemas mode off (today's board). */
  visible?: Visible;
  /** The schema card under the pointer: its reference wires are drawn thicker. */
  hotSchema?: Id | null;
}

export interface PickInfo { no: number; solo: boolean }
/** One selected workflow's payload on a step, in its hue; a click opens that assignment [user, 2026-12-13]. */
export interface StepChip { text: string; hue: string; workflowId: Id }

export const edgeIdOf = {
  wire: (from: Id, to: Id) => `wire:${from}:${to}`,
  entry: (wf: Id, step: Id) => `entry:${wf}:${step}`,
  cacheLink: (wf: Id, cache: Id) => `cache:${wf}:${cache}`,
  schemaRef: (ownerKind: 'step' | 'processor', ownerId: Id, slot: Slot, schemaId: Id) => `sr:${ownerKind}:${ownerId}:${slot}:${schemaId}`,
};

/** A slot's letter: on a reference wire's pill and in its source handle's id (`ref-I`, `ref-O`, `ref-C`). */
export const SLOT_LETTER: Readonly<Record<Slot, 'I' | 'O' | 'C'>> = { input: 'I', output: 'O', config: 'C' };

/** The React Flow node or edge id of a ghost item key. */
const ghostId = (key: string) => `ghost:${key}`;

/** The React Flow node or edge id of a pick. */
export function flowIdOf(p: Pick): string {
  switch (p.kind) {
    case 'workflow': case 'step': case 'cache': return nodeId(p.kind, p.id);
    case 'wire': return edgeIdOf.wire(p.from, p.to);
    case 'entry': return edgeIdOf.entry(p.workflowId, p.stepId);
    case 'cacheLink': return edgeIdOf.cacheLink(p.workflowId, p.cacheId);
    case 'schema': case 'processor': return nodeId(p.kind, p.id);
    case 'ghost': return ghostId(p.key);
  }
}

/** Declared up front so edges can be placed before the DOM is measured (and under jsdom, which measures nothing). */
const handle = (type: 'source' | 'target', id: string, position: Position, x: number, y: number): NonNullable<Node['handles']>[number] =>
  ({ type, id, position, x, y, width: 1, height: 1 });
/**
 * Each point is declared as a source and as a target. The DOM handles are sources and the board's Loose mode makes each a
 * target too, but React Flow places the first edges before the board's Loose mode reaches its store: with no declared
 * target it logged error 008 ("Couldn't create edge for target handle") once per edge on the first load.
 */
const both = (id: string, position: Position, x: number, y: number) => [handle('source', id, position, x, y), handle('target', id, position, x, y)];
/** A card's four points [user, 2026-12-24], one in the middle of each side. */
const cardHandles = (w: number, h: number) => [0, 1, 2, 3].flatMap((side) => { const at = cardPoint(w, h, side); return both(handleId(side), sidePosition(side), at.x, at.y); });
/** The circle's twelve points, each facing the side of the node it is nearest. */
const WORKFLOW_HANDLES = Array.from({ length: 12 }, (_, i) => {
  const at = circlePoint(CIRCLE_D, i);
  return both(handleId(i), circlePosition(i), CIRCLE_X + at.x, at.y);
}).flat();
const STEP_HANDLES = cardHandles(STEP_W, STEP_H);
const CACHE_HANDLES = cardHandles(CACHE_W, CACHE_H);
/** The three reference sources along a block's bottom, at 30 %, 50 % and 70 % of its width: I, O, C. */
const refSources = (w: number, h: number) => (['I', 'O', 'C'] as const).map((l, i) => handle('source', `ref-${l}`, Position.Bottom, w * (0.3 + 0.2 * i), h));
const SCHEMA_HANDLES = [handle('target', 'ref', Position.Top, SCHEMA_W / 2, 0)];
const PROCESSOR_HANDLES = refSources(PROCESSOR_W, PROCESSOR_H);

// ghosts layer exactly as live items do [user, 2026-12-24: "ghost steps, wire, etc. must behave the same as non ghost"]
const GHOST = { draggable: true, connectable: false, className: 'ghost' } as const;
/**
 * Every line is drawn above every card, always [user, 2026-12-24: "apply the left column named now as mock shows"; "the wire
 * always be on top and not under"]: wires, entry arrows, cache lines and their ghosts, over picked cards (React Flow lifts those
 * by 1000) and over a card being dragged (Board's LIFTED_Z, 3000). The line being drawn is lifted the same way (board.css).
 */
export const LINE_Z = 4000;

/** The `Never` entry condition: the step is never entered, by a wire or by a fire. */
const NEVER = 5;

/**
 * Why an entry arrow never fires, or null when it does [user, 2026-11-25]. `frozen`: the step is Never, so the fire skips it (it wins
 * over a missing cron: it is the operator's deliberate act, and its fix is on the step). `unscheduled`: the arrow has no cron, so
 * the orchestrator schedules nothing for it (a blank cron counts as none).
 */
export type EntryIdle = 'frozen' | 'unscheduled' | null;
export function idleOf(b: BoardState, workflowId: Id, stepId: Id): EntryIdle {
  if (b.steps[stepId]?.entryCondition === NEVER) return 'frozen';
  return (b.workflows[workflowId]?.entryCrons?.[stepId] ?? '').trim() === '' ? 'unscheduled' : null;
}

/** A chip's text: a workflow's payload on a step in a few words. */
function chipText(payload: string, suffix: string): string {
  const n = payloadKeyCount(payload);
  return `◆ ${n === null ? 'payload' : `${n} key${n === 1 ? '' : 's'}`}${suffix}`;
}

/**
 * The steps of `b` that run: a step runs, and its wires flow, while a running workflow reaches it through what actually fires
 * [user, 2026-11-25]: an entry arrow fires only with a cron (none: the orchestrator schedules nothing for it) into a step that is
 * not Never (the fire skips a frozen entry step), and a wire never fires into a Never step. So a Never step never runs, nor does
 * anything only it leads to.
 */
export function runningStepIds(b: BoardState, live: (workflowId: Id) => LiveStatus): Set<Id> {
  return new Set(firedSteps(b, (id) => live(id) === 'running').keys());
}

/** Each step some workflow of `which` reaches through what fires, with those workflows. */
function firedSteps(b: BoardState, which: (workflowId: Id) => boolean = () => true): Map<Id, Id[]> {
  const out = new Map<Id, Id[]>();
  const steps = new Map(Object.values(b.steps).map((s) => [s.id, { nextStepIds: s.nextStepIds.filter((to) => b.steps[to]?.entryCondition !== NEVER) }]));
  for (const w of Object.values(b.workflows)) {
    if (!which(w.id)) continue;
    const firing = [...new Set(w.entryStepIds)].filter((sid) => b.steps[sid] && idleOf(b, w.id, sid) === null);
    for (const sid of reachableStepIds(firing, steps)) out.set(sid, [...(out.get(sid) ?? []), w.id]);
  }
  return out;
}

export function toFlow(b: BoardState, view: BoardView): { nodes: Node[]; edges: Edge[] } {
  const selected = view.workflows.filter((w) => b.workflows[w]);
  const hue = (wf: Id) => hueOf({ workflows: view.workflows }, wf);
  const order = new Map(view.picks.map((p, i) => [flowIdOf(p), i + 1]));
  const failed = (key: string) => view.failed?.(key) ?? false;
  const unsaved = (key: string) => view.unsaved?.(key) ?? false;
  const pickOf = (id: string): PickInfo | undefined => { const no = order.get(id); return no === undefined ? undefined : { no, solo: view.picks.length === 1 }; };
  const running = (wf: Id) => view.live(wf) === 'running';
  const vis = view.visible;
  const schemasOn = vis?.schemasOn ?? false;

  const fired = firedSteps(b);
  const stepRuns = (sid: Id) => (fired.get(sid) ?? []).some(running);
  /** The workflows that fire a line, and the live ones: it moves as their rings do (edges/useLineFlow). */
  const moversOf = (ids: Id[]) => ({ movers: ids, liveMovers: ids.filter(running) });

  const nodes: Node[] = [];
  for (const w of Object.values(b.workflows)) {
    if (vis && !vis.workflows.has(w.id)) continue;
    const id = nodeId('workflow', w.id);
    const pick = pickOf(id);
    nodes.push({
      id, type: 'workflow', position: { ...(w.at ?? { x: 0, y: 0 }) }, width: WORKFLOW_W, height: WORKFLOW_H, style: { width: WORKFLOW_W, height: WORKFLOW_H },
      handles: WORKFLOW_HANDLES, selected: pick !== undefined,
      data: {
        workflowId: w.id, name: w.name, status: view.live(w.id), hue: hue(w.id), problems: view.problems?.(w.id) ?? 0,
        failed: failed(`workflow:${w.id}`), unsaved: unsaved(`workflow:${w.id}`), ...(pick ? { pick } : {}),
      },
    });
  }
  for (const s of Object.values(b.steps)) {
    if (vis && !vis.steps.has(s.id)) continue;
    const id = nodeId('step', s.id);
    const pick = pickOf(id);
    const chips: StepChip[] = [];
    for (const w of selected) {
      const a = assignmentOf(b, w, s.id);
      if (!a) continue;
      // the full workflow name (R10): the card's width truncates it with an ellipsis, the chip's title holds it whole
      const suffix = selected.length > 1 ? ` · ${b.workflows[w]!.name}` : '';
      chips.push({ text: chipText(a.payload, suffix), hue: hue(w)!, workflowId: w });
    }
    nodes.push({
      id, type: 'step', position: { ...(s.at ?? { x: 0, y: 0 }) }, width: STEP_W, height: STEP_H, style: { width: STEP_W, height: STEP_H },
      handles: schemasOn ? [...STEP_HANDLES, ...refSources(STEP_W, STEP_H)] : STEP_HANDLES, selected: pick !== undefined,
      data: {
        stepId: s.id, name: s.name, processor: s.processorId ? b.processors[s.processorId]?.name ?? null : null, processorId: s.processorId,
        condition: s.entryCondition, running: stepRuns(s.id), chips, failed: failed(`step:${s.id}`), unsaved: unsaved(`step:${s.id}`), ...(pick ? { pick } : {}),
        ...(schemasOn ? { refs: true } : {}),
      },
    });
  }
  for (const c of Object.values(b.caches)) {
    if (vis && !vis.caches.has(c.id)) continue;
    const id = nodeId('cache', c.id);
    const pick = pickOf(id);
    nodes.push({
      id, type: 'cache', position: { ...(c.at ?? { x: 0, y: 0 }) }, width: CACHE_W, height: CACHE_H, style: { width: CACHE_W, height: CACHE_H },
      handles: CACHE_HANDLES, selected: pick !== undefined,
      data: { cacheId: c.id, name: c.name, failed: failed(`cache:${c.id}`), unsaved: unsaved(`cache:${c.id}`), ...(pick ? { pick } : {}) },
    });
  }
  if (schemasOn) {
    const states = schemaStates(b);
    for (const row of Object.values(b.schemas)) {
      if (vis && !vis.schemas.has(row.id)) continue;
      const id = nodeId('schema', row.id);
      const pick = pickOf(id);
      nodes.push({
        id, type: 'schema', position: { ...(row.at ?? { x: 0, y: 0 }) }, width: SCHEMA_W, height: SCHEMA_H, style: { width: SCHEMA_W, height: SCHEMA_H },
        handles: SCHEMA_HANDLES, selected: pick !== undefined,
        data: { row, state: states[row.id] ?? 'orphan', ...(pick ? { pick } : {}) },
      });
    }
    for (const pid of steplessProcessors(b)) {
      if (vis && !vis.processors.has(pid)) continue;
      const row = b.processors[pid]!;
      const id = nodeId('processor', pid);
      const pick = pickOf(id);
      nodes.push({
        id, type: 'processor', position: { ...(row.at ?? { x: 0, y: 0 }) }, width: PROCESSOR_W, height: PROCESSOR_H, style: { width: PROCESSOR_W, height: PROCESSOR_H },
        handles: PROCESSOR_HANDLES, selected: pick !== undefined,
        data: { row, ...(pick ? { pick } : {}) },
      });
    }
  }

  const edges: Edge[] = [];
  for (const s of Object.values(b.steps)) {
    if (vis && !vis.steps.has(s.id)) continue;
    for (const to of new Set(s.nextStepIds)) {
      const t = b.steps[to];
      if (!t || (vis && !(vis.steps.has(s.id) && vis.steps.has(to)))) continue;
      const id = edgeIdOf.wire(s.id, to);
      const pick = pickOf(id);
      edges.push({
        id, type: 'wire', source: nodeId('step', s.id), target: nodeId('step', to), ...lineEnds(s.points?.[to], CLASSIC.wire), zIndex: LINE_Z,
        selected: pick !== undefined,
        // a wire into a Never step never fires, so it never moves [user, 2026-11-23 item 4]
        data: { ...endsOf(s.points?.[to], CLASSIC.wire, false), condition: t.entryCondition, from: s.id, to, running: stepRuns(s.id) && t.entryCondition !== NEVER,
          ...moversOf(t.entryCondition === NEVER ? [] : fired.get(s.id) ?? []), ...(pick ? { pick } : {}) },
      });
    }
  }
  for (const w of Object.values(b.workflows)) {
    for (const sid of new Set(w.entryStepIds)) {
      if (!b.steps[sid] || (vis && !(vis.workflows.has(w.id) && vis.steps.has(sid)))) continue;
      const id = edgeIdOf.entry(w.id, sid);
      const pick = pickOf(id);
      const idle = idleOf(b, w.id, sid);
      edges.push({
        id, type: 'entry', source: nodeId('workflow', w.id), target: nodeId('step', sid), ...lineEnds(w.entryPoints?.[sid], CLASSIC.entry), zIndex: LINE_Z,
        selected: pick !== undefined,
        data: {
          ...endsOf(w.entryPoints?.[sid], CLASSIC.entry, true), workflowId: w.id, stepId: sid, hue: hue(w.id), running: running(w.id) && idle === null, idle,
          ...moversOf(idle === null ? [w.id] : []),
          ...(pick ? { pick } : {}),
        },
      });
    }
  }
  for (const w of Object.values(b.workflows)) {
    for (const cid of new Set(w.cacheIds)) {
      if (!b.caches[cid] || (vis && !(vis.workflows.has(w.id) && vis.caches.has(cid)))) continue;
      const id = edgeIdOf.cacheLink(w.id, cid);
      const pick = pickOf(id);
      edges.push({
        id, type: 'cacheLink', source: nodeId('workflow', w.id), target: nodeId('cache', cid), ...lineEnds(w.cachePoints?.[cid], CLASSIC.cache), zIndex: LINE_Z,
        selected: pick !== undefined,
        data: { ...endsOf(w.cachePoints?.[cid], CLASSIC.cache, true), workflowId: w.id, cacheId: cid, hue: hue(w.id), ...(pick ? { pick } : {}) },
      });
    }
  }

  if (schemasOn) {
    // drawn from the data, never by hand: not pickable, not deletable [spec rule 4]
    const drawn = (kind: 'step' | 'processor', id: Id) => (kind === 'step' ? b.steps[id] && vis?.steps.has(id) !== false : vis?.processors.has(id) !== false);
    for (const r of schemaRefs(b)) {
      if (!drawn(r.owner.kind, r.owner.id) || (vis && !vis.schemas.has(r.schemaId))) continue;
      edges.push({
        id: edgeIdOf.schemaRef(r.owner.kind, r.owner.id, r.slot, r.schemaId), type: 'schemaRef',
        source: nodeId(r.owner.kind, r.owner.id), sourceHandle: `ref-${SLOT_LETTER[r.slot]}`, target: nodeId('schema', r.schemaId), targetHandle: 'ref',
        selectable: false, deletable: false, data: { slot: r.slot, lit: view.hotSchema === r.schemaId },
      });
    }
  }

  // ghosts: deleted items at their last place; a ghost edge is drawn only when both ends are on the board (real or ghost)
  const ghosts = (view.ghosts ?? []).filter((g) => {
    if (vis && !vis.ghost(g)) return false;
    if (g.kind === 'step') return !b.steps[g.row.id];
    if (g.kind === 'cache') return !b.caches[g.row.id];
    if (g.kind === 'workflow') return !b.workflows[g.row.id];
    if (g.kind === 'schema') return schemasOn && !b.schemas[g.row.id]; // a schema ghost shows only in the Schemas mode
    return true;
  });
  const ghostNodes = new Set(ghosts.filter((g) => g.kind === 'step' || g.kind === 'cache' || g.kind === 'workflow').map((g) => g.key));
  const endOf = (kind: 'step' | 'cache' | 'workflow', id: Id): string | null => {
    const real = kind === 'step' ? b.steps[id] : kind === 'cache' ? b.caches[id] : b.workflows[id];
    if (real) return nodeId(kind, id);
    return ghostNodes.has(`${kind}:${id}`) ? ghostId(`${kind}:${id}`) : null;
  };
  const ghostBase = (key: string) => ({ ...GHOST, selected: pickOf(ghostId(key)) !== undefined });
  // a ghost line is a line too: above the cards [user, 2026-12-24]; ghost cards stay below
  const ghostLine = (key: string) => ({ ...ghostBase(key), zIndex: LINE_Z });
  for (const g of ghosts) {
    const id = ghostId(g.key);
    const pick = pickOf(id);
    const extra = { ghost: true, ghostKey: g.key, ...(pick ? { pick } : {}) };
    if (g.kind === 'step') {
      const s = g.row;
      nodes.push({
        id, type: 'step', position: { ...(s.at ?? { x: 0, y: 0 }) }, width: STEP_W, height: STEP_H, style: { width: STEP_W, height: STEP_H },
        handles: STEP_HANDLES, ...ghostBase(g.key),
        data: {
          stepId: s.id, name: s.name, processor: s.processorId ? b.processors[s.processorId]?.name ?? null : null, processorId: s.processorId,
          condition: s.entryCondition, running: false, chips: [], failed: false, unsaved: false, ...extra,
        },
      });
    } else if (g.kind === 'cache') {
      nodes.push({
        id, type: 'cache', position: { ...(g.row.at ?? { x: 0, y: 0 }) }, width: CACHE_W, height: CACHE_H, style: { width: CACHE_W, height: CACHE_H },
        handles: CACHE_HANDLES, ...ghostBase(g.key), data: { cacheId: g.row.id, name: g.row.name, failed: false, unsaved: false, ...extra },
      });
    } else if (g.kind === 'workflow') {
      nodes.push({
        id, type: 'workflow', position: { ...(g.row.at ?? { x: 0, y: 0 }) }, width: WORKFLOW_W, height: WORKFLOW_H, style: { width: WORKFLOW_W, height: WORKFLOW_H },
        handles: WORKFLOW_HANDLES, ...ghostBase(g.key),
        data: { workflowId: g.row.id, name: g.row.name, status: 'stopped', hue: null, problems: 0, failed: false, unsaved: false, ...extra },
      });
    } else if (g.kind === 'schema') {
      nodes.push({
        id, type: 'schema', position: { ...(g.row.at ?? { x: 0, y: 0 }) }, width: SCHEMA_W, height: SCHEMA_H, style: { width: SCHEMA_W, height: SCHEMA_H },
        handles: SCHEMA_HANDLES, ...ghostBase(g.key), data: { row: g.row, state: 'orphan', ...extra },
      });
    }
  }
  for (const g of ghosts) {
    const id = ghostId(g.key);
    const pick = pickOf(id);
    const extra = { ghost: true, ghostKey: g.key, ...(pick ? { pick } : {}) };
    if (g.kind === 'wire') {
      const source = endOf('step', g.from), target = endOf('step', g.to);
      if (!source || !target) continue;
      const pts = b.steps[g.from]?.points?.[g.to];
      edges.push({ id, type: 'wire', source, target, ...lineEnds(pts, CLASSIC.wire), ...ghostLine(g.key), data: { ...endsOf(pts, CLASSIC.wire, false), condition: g.condition, from: g.from, to: g.to, running: false, ...extra } });
    } else if (g.kind === 'entry') {
      const source = endOf('workflow', g.workflowId), target = endOf('step', g.stepId);
      if (!source || !target) continue;
      const pts = b.workflows[g.workflowId]?.entryPoints?.[g.stepId];
      edges.push({ id, type: 'entry', source, target, ...lineEnds(pts, CLASSIC.entry), ...ghostLine(g.key), data: { ...endsOf(pts, CLASSIC.entry, true), workflowId: g.workflowId, stepId: g.stepId, hue: null, running: false, ...extra } });
    } else if (g.kind === 'cacheLink') {
      const source = endOf('workflow', g.workflowId), target = endOf('cache', g.cacheId);
      if (!source || !target) continue;
      const pts = b.workflows[g.workflowId]?.cachePoints?.[g.cacheId];
      edges.push({ id, type: 'cacheLink', source, target, ...lineEnds(pts, CLASSIC.cache), ...ghostLine(g.key), data: { ...endsOf(pts, CLASSIC.cache, true), workflowId: g.workflowId, cacheId: g.cacheId, hue: null, ...extra } });
    }
  }
  markUsed(nodes, edges);
  markRoles(nodes, b);
  return { nodes, edges };
}

/** A line's two handles: the points its row names, else its classic ones. */
function lineEnds(p: LinePoints | undefined, classic: Required<LinePoints>) {
  return { sourceHandle: handleId(p?.from ?? classic.from), targetHandle: handleId(p?.to ?? classic.to) };
}

/**
 * Where a line's ends sit, for its edge to draw: a card end names its side (`fromSide`, `toSide`), a circle end its point
 * (`fromCircle`). Every line on a side meets at the side's one point: no spread [user, 2026-12-24].
 */
export interface LineEnds { fromSide?: number; fromCircle?: number; toSide: number }
function endsOf(p: LinePoints | undefined, classic: Required<LinePoints>, fromCircle: boolean): LineEnds {
  const from = p?.from ?? classic.from;
  return { ...(fromCircle ? { fromCircle: from } : { fromSide: from }), toSide: p?.to ?? classic.to };
}

/** Each node learns which of its points carry a line (`used`): an unused point, on a card or the circle, shows only on hover. */
function markUsed(nodes: Node[], edges: Edge[]) {
  const used = new Map<string, Set<number>>();
  const use = (node: string, point: number) => used.set(node, (used.get(node) ?? new Set()).add(point));
  for (const e of edges) {
    if (e.type !== 'wire' && e.type !== 'entry' && e.type !== 'cacheLink') continue;
    const d = e.data as unknown as LineEnds;
    use(e.source, d.fromCircle ?? d.fromSide ?? 0);
    use(e.target, d.toSide);
  }
  for (const n of nodes) {
    const u = used.get(n.id);
    if (u && (n.type === 'workflow' || n.type === 'step' || n.type === 'cache')) n.data = { ...n.data, used: [...u].sort((a, b) => a - b) };
  }
}

/**
 * Each step learns its input and output points (`ins`, `outs`; design/roles), each circle the points its entry arrows
 * leave (`outs`): their marks [user, 2026-12-24]. From the lines on the board only, never a ghost's; a point used both ways
 * (a board that came so from BaseAPI) gets no mark. A cache line has no direction: it marks neither end.
 */
function markRoles(nodes: Node[], b: BoardState) {
  const roles = stepPointRoles(b);
  const circles = new Map<string, Set<number>>();
  for (const w of Object.values(b.workflows)) {
    for (const step of w.entryStepIds) {
      if (!b.steps[step]) continue;
      const set = circles.get(w.id) ?? new Set<number>();
      circles.set(w.id, set.add(w.entryPoints?.[step]?.from ?? CLASSIC.entry.from));
    }
  }
  const sorted = (xs: Iterable<number>) => [...xs].sort((x, y) => x - y);
  for (const n of nodes) {
    if (n.type === 'step' && n.id === nodeId('step', String(n.data.stepId))) {
      const m = roles.get(String(n.data.stepId));
      if (!m) continue;
      const pick = (r: 'in' | 'out') => sorted([...m].filter(([, x]) => x === r).map(([p]) => p));
      n.data = { ...n.data, ins: pick('in'), outs: pick('out') };
    } else if (n.type === 'workflow' && n.id === nodeId('workflow', String(n.data.workflowId))) {
      const o = circles.get(String(n.data.workflowId));
      if (o) n.data = { ...n.data, outs: sorted(o) };
    }
  }
}
