import type { Id } from '../model/graph';
import { reachOf, type BoardState, type Slot } from '../design/board';
import type { GhostItem } from '../design/ghosts';
import { heldBy, schemaRefs, schemaStates, steplessProcessors, type SchemaState } from '../design/schemaStates';
import { NO_WORKFLOW, setCaches, setSchemas, setWorkflows, type Shown } from '../shell/shown';
import type { Pick } from './selection';
import { SLOT_LETTER } from './toFlow';

/** What the board draws, from the Show state [spec rules 1-3]. `ghost` answers for a ghost item. */
export interface Visible {
  workflows: ReadonlySet<Id>; steps: ReadonlySet<Id>; caches: ReadonlySet<Id>;
  schemas: ReadonlySet<Id>; processors: ReadonlySet<Id>; schemasOn: boolean;
  ghost(g: GhostItem): boolean;
}

const pushTo = <K, V>(m: Map<K, V[]>, k: K, v: V) => { const l = m.get(k); if (l) l.push(v); else m.set(k, [v]); };

/** The workflows that reach each step, in workflow-id order; a step no workflow reaches has no key. */
export function workflowsOfStep(b: BoardState): Map<Id, Id[]> {
  const out = new Map<Id, Id[]>();
  for (const wf of Object.keys(b.workflows).sort()) {
    for (const sid of reachOf(b, wf)) pushTo(out, sid, wf);
  }
  return out;
}

/** The workflows that list each cache; a cache none lists has no key. */
function workflowsOfCache(b: BoardState): Map<Id, Id[]> {
  const out = new Map<Id, Id[]>();
  for (const w of Object.values(b.workflows)) for (const c of w.cacheIds) pushTo(out, c, w.id);
  return out;
}
/** Whether a cache's workflows let it be drawn [rule 2], its own tick aside. */
const cacheAllowed = (listing: Map<Id, Id[]>, id: Id, workflows: ReadonlySet<Id>, parkedShown: boolean): boolean => {
  const wfs = listing.get(id);
  return wfs && wfs.length > 0 ? wfs.some((w) => workflows.has(w)) : parkedShown;
};

export function visibleOf(b: BoardState, ghosts: readonly GhostItem[], s: Shown): Visible {
  const hidden = new Set(s.hiddenWorkflows);
  const workflows = new Set(Object.keys(b.workflows).filter((id) => !hidden.has(id)));
  const parkedShown = !hidden.has(NO_WORKFLOW);

  // [rule 1] a step shows when a shown workflow reaches it, or none reaches it and No workflow is shown.
  const reach = workflowsOfStep(b);
  const steps = new Set(Object.keys(b.steps).filter((id) => {
    const wfs = reach.get(id);
    return wfs ? wfs.some((w) => workflows.has(w)) : parkedShown;
  }));

  // [rule 2] a cache shows when a shown workflow lists it; one no workflow lists follows No workflow; an unticked cache never.
  const hiddenCaches = new Set(s.hiddenCaches);
  const listing = workflowsOfCache(b);
  const caches = new Set(Object.keys(b.caches).filter((id) => !hiddenCaches.has(id) && cacheAllowed(listing, id, workflows, parkedShown)));

  // [rule 3] schemas: wired needs a shown step, held and orphan only the tick; a processor card shows with a shown schema.
  const schemasOn = s.shownSchemas.length > 0;
  const ticked = new Set(s.shownSchemas);
  const states = schemaStates(b);
  const refs = schemaRefs(b);
  const onShownStep = new Set(refs.filter((r) => r.owner.kind === 'step' && steps.has(r.owner.id)).map((r) => r.schemaId));
  const schemas = new Set(Object.keys(b.schemas).filter((id) => ticked.has(id) && (states[id] !== 'wired' || onShownStep.has(id))));
  const heldRefs = new Map<Id, Id[]>();
  for (const r of refs) if (r.owner.kind === 'processor') pushTo(heldRefs, r.owner.id, r.schemaId);
  const processors = new Set(steplessProcessors(b).filter((p) => (heldRefs.get(p) ?? []).some((id) => schemas.has(id))));

  const ghostByKey = new Map(ghosts.map((g) => [g.key, g]));
  const ghostWorkflow = (id: Id) => ghostByKey.get(`workflow:${id}`)?.kind === 'workflow';
  const workflowShown = (id: Id) => workflows.has(id) || ghostWorkflow(id);
  const listingLive = (cacheId: Id) => Object.values(b.workflows).filter((w) => w.cacheIds.includes(cacheId));

  function ghost(g: GhostItem): boolean {
    switch (g.kind) {
      case 'workflow': return true;
      case 'step': {
        const asg = g.assignments;
        return !asg || asg.length === 0 || asg.some((a) => a.workflowIds.some(workflowShown));
      }
      case 'cache': {
        if (hiddenCaches.has(g.row.id)) return false;
        const live = listingLive(g.row.id);
        return live.length === 0 || live.some((w) => workflows.has(w.id));
      }
      case 'schema': return schemasOn;
      case 'wire': return stepEnd(g.from) && stepEnd(g.to);
      case 'entry': return workflowShown(g.workflowId) && stepEnd(g.stepId);
      case 'cacheLink': return workflowShown(g.workflowId) && cacheEnd(g.cacheId);
    }
  }
  const stepEnd = (id: Id): boolean => {
    if (b.steps[id]) return steps.has(id);
    const g = ghostByKey.get(`step:${id}`);
    return g !== undefined && ghost(g);
  };
  const cacheEnd = (id: Id): boolean => {
    if (b.caches[id]) return caches.has(id);
    const g = ghostByKey.get(`cache:${id}`);
    return g !== undefined && ghost(g);
  };
  return { workflows, steps, caches, schemas, processors, schemasOn, ghost };
}

export interface WorkflowRowView { id: string; name: string; group: 'running' | 'stopped' | 'none'; steps: number; shown: boolean }
/** A cache row: `shown` is its tick; `blocked` when ticked but its workflows are all hidden (or No workflow is, for a cache none lists). */
export interface CacheRowView { id: Id; name: string; where: string; shown: boolean; blocked: boolean }
export interface SchemaRowView { id: Id; name: string; version: string; group: SchemaState; where: string; shown: boolean }

/** Ids: a plain order, for ties. */
const cmp = (a: string, b: string) => (a < b ? -1 : a > b ? 1 : 0);
/** Names: A-Z ignoring case and accents. */
const az = (a: string, b: string) => a.localeCompare(b, undefined, { sensitivity: 'base' });
const SLOT_ORDER: Slot[] = ['input', 'output', 'config'];
const GROUP_ORDER: SchemaState[] = ['orphan', 'held', 'wired'];

/** The Show menu's rows: workflows (running, stopped, then No workflow), caches A-Z, and schemas (orphan, held, wired), A-Z in a group. */
export function menuRows(b: BoardState, s: Shown, running: (wf: Id) => boolean): { workflows: WorkflowRowView[]; caches: CacheRowView[]; schemas: SchemaRowView[] } {
  const hidden = new Set(s.hiddenWorkflows);
  const reach = workflowsOfStep(b);
  const wf: WorkflowRowView[] = Object.values(b.workflows).map((w) => ({
    id: w.id, name: w.name, group: running(w.id) ? 'running' : 'stopped', steps: reachOf(b, w.id).size, shown: !hidden.has(w.id),
  }));
  const rank = { running: 0, stopped: 1, none: 2 } as const;
  wf.sort((x, y) => rank[x.group] - rank[y.group] || az(x.name, y.name) || cmp(x.id, y.id));
  wf.push({
    id: NO_WORKFLOW, name: 'steps in no workflow', group: 'none',
    steps: Object.keys(b.steps).filter((id) => !reach.has(id)).length, shown: !hidden.has(NO_WORKFLOW),
  });

  const shownWfs = new Set(Object.keys(b.workflows).filter((id) => !hidden.has(id)));
  const hiddenCaches = new Set(s.hiddenCaches);
  const listing = workflowsOfCache(b);
  const ca: CacheRowView[] = Object.values(b.caches).map((c) => {
    const names = [...new Set(listing.get(c.id) ?? [])].map((w) => b.workflows[w]!.name).sort(az);
    const shown = !hiddenCaches.has(c.id);
    return {
      id: c.id, name: c.name, where: names.length > 0 ? names.join(', ') : 'no workflow', shown,
      blocked: shown && !cacheAllowed(listing, c.id, shownWfs, !hidden.has(NO_WORKFLOW)),
    };
  });
  ca.sort((x, y) => az(x.name, y.name) || cmp(x.id, y.id));

  const states = schemaStates(b);
  const uses = new Map<Id, { step: string; slot: Slot }[]>();
  for (const r of schemaRefs(b)) {
    if (r.owner.kind !== 'step') continue;
    pushTo(uses, r.schemaId, { step: b.steps[r.owner.id]!.name, slot: r.slot });
  }
  const ticked = new Set(s.shownSchemas);
  const where = (id: Id): string => {
    if (states[id] === 'wired') {
      return (uses.get(id) ?? [])
        .sort((x, y) => az(x.step, y.step) || SLOT_ORDER.indexOf(x.slot) - SLOT_ORDER.indexOf(y.slot))
        .map((u) => `${SLOT_LETTER[u.slot]} · ${u.step}`).join(', ');
    }
    if (states[id] === 'held') return `held by ${heldBy(b, id).map((p) => b.processors[p]!.name).sort(az).join(', ')}`;
    return 'no processor';
  };
  const sc: SchemaRowView[] = Object.values(b.schemas).map((x) => ({
    id: x.id, name: x.name, version: x.version, group: states[x.id]!, where: where(x.id), shown: ticked.has(x.id),
  }));
  sc.sort((x, y) => GROUP_ORDER.indexOf(x.group) - GROUP_ORDER.indexOf(y.group) || az(x.name, y.name) || az(x.version, y.version) || cmp(x.id, y.id));
  return { workflows: wf, caches: ca, schemas: sc };
}

/** What the Show button and the board chip need while the menu is closed: the counts of `menuRows`, without its rows. */
export interface ShowCounts { workflows: number; workflowsShown: number; anyHidden: boolean; schemasShown: number; cachesHidden: number }

export function showCounts(b: BoardState, s: Shown): ShowCounts {
  const hidden = new Set(s.hiddenWorkflows);
  const ids = Object.keys(b.workflows);
  const workflowsShown = ids.filter((id) => !hidden.has(id)).length;
  return {
    workflows: ids.length, workflowsShown, anyHidden: workflowsShown < ids.length || hidden.has(NO_WORKFLOW),
    schemasShown: new Set(s.shownSchemas.filter((id) => Object.hasOwn(b.schemas, id))).size,
    cachesHidden: new Set(s.hiddenCaches.filter((id) => Object.hasOwn(b.caches, id))).size,
  };
}

/** Whether a pick is drawn [spec rule 9]: a wire, entry arrow or cache line by both its ends; a ghost no longer there counts as drawn. */
export function pickVisible(p: Pick, vis: Visible, ghosts: readonly GhostItem[]): boolean {
  switch (p.kind) {
    case 'workflow': return vis.workflows.has(p.id);
    case 'step': return vis.steps.has(p.id);
    case 'cache': return vis.caches.has(p.id);
    case 'schema': return vis.schemas.has(p.id);
    case 'processor': return vis.processors.has(p.id);
    case 'wire': return vis.steps.has(p.from) && vis.steps.has(p.to);
    case 'entry': return vis.workflows.has(p.workflowId) && vis.steps.has(p.stepId);
    case 'cacheLink': return vis.workflows.has(p.workflowId) && vis.caches.has(p.cacheId);
    case 'ghost': { const g = ghosts.find((x) => x.key === p.key); return !g || vis.ghost(g); }
  }
}

/**
 * Jumping to hidden items brings them back [spec rule 10]: a step's first workflow A-Z by name (No workflow for a step in
 * none), a cache its own tick and its first listing workflow A-Z, a workflow itself, a schema its own row (a wired one also a step that
 * uses it), a processor card the first schema it holds. A ghost is left as it is. `names` are the rows shown, in order.
 */
export function revealFor(b: BoardState, ghosts: readonly GhostItem[], s: Shown, picks: readonly Pick[]): { shown: Shown; names: string[] } {
  let cur = s;
  const names: string[] = [];
  const reach = workflowsOfStep(b);
  // what is drawn, recomputed only after a tick changes `cur`
  let seen = cur;
  let drawn = visibleOf(b, ghosts, cur);
  const vis = () => { if (seen !== cur) { seen = cur; drawn = visibleOf(b, ghosts, cur); } return drawn; };
  const firstByName = (ids: readonly Id[]) => [...ids].sort((x, y) => az(b.workflows[x]!.name, b.workflows[y]!.name) || cmp(x, y))[0];
  const workflow = (id: string) => {
    if (id !== NO_WORKFLOW && !b.workflows[id]) return;
    if (!cur.hiddenWorkflows.includes(id)) return;
    cur = setWorkflows(cur, [id], true);
    names.push(id === NO_WORKFLOW ? 'steps in no workflow' : b.workflows[id]!.name);
  };
  const step = (id: Id) => {
    if (!b.steps[id] || vis().steps.has(id)) return;
    workflow(firstByName(reach.get(id) ?? []) ?? NO_WORKFLOW);
  };
  const cache = (id: Id) => {
    if (!b.caches[id] || vis().caches.has(id)) return;
    if (cur.hiddenCaches.includes(id)) {
      cur = setCaches(cur, [id], true);
      names.push(b.caches[id]!.name);
      if (vis().caches.has(id)) return;
    }
    workflow(firstByName(Object.values(b.workflows).filter((w) => w.cacheIds.includes(id)).map((w) => w.id)) ?? NO_WORKFLOW);
  };
  const schema = (id: Id) => {
    if (!b.schemas[id] || vis().schemas.has(id)) return;
    if (!cur.shownSchemas.includes(id)) {
      cur = setSchemas(cur, [id], true);
      names.push(`${b.schemas[id]!.name} ${b.schemas[id]!.version}`);
    }
    if (vis().schemas.has(id)) return;
    const users = schemaRefs(b).filter((r) => r.owner.kind === 'step' && r.schemaId === id).map((r) => r.owner.id)
      .sort((x, y) => az(b.steps[x]!.name, b.steps[y]!.name) || cmp(x, y));
    if (users[0]) step(users[0]);
  };
  for (const p of picks) {
    switch (p.kind) {
      case 'workflow': workflow(p.id); break;
      case 'step': step(p.id); break;
      case 'cache': cache(p.id); break;
      case 'schema': schema(p.id); break;
      case 'processor': {
        if (vis().processors.has(p.id)) break;
        const held = schemaRefs(b).filter((r) => r.owner.kind === 'processor' && r.owner.id === p.id).map((r) => r.schemaId).sort();
        if (held[0]) schema(held[0]);
        break;
      }
      case 'wire': step(p.from); step(p.to); break;
      case 'entry': workflow(p.workflowId); step(p.stepId); break;
      case 'cacheLink': workflow(p.workflowId); cache(p.cacheId); break;
      case 'ghost': break;
    }
  }
  return { shown: cur, names };
}
