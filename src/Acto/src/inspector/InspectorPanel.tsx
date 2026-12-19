import { useState, useSyncExternalStore, type MutableRefObject } from 'react';
import type { ActoApi } from '../api/client';
import { pickKey } from '../board/picks';
import { synced, type Pick } from '../board/selection';
import type { BoardState, ItemRef, Slot } from '../design/board';
import type { BoardStore } from '../design/boardStore';
import type { GhostStore } from '../design/ghosts';
import { useLive, useLiveStore } from '../live/LiveContext';
import { hasChip } from '../board/metrics/chipSteps';
import { statusOf } from '../live/liveState';
import { rankOf, usageOf, waitsOf, type RankWorkflow } from '../metrics/rank';
import type { MetricsState, ProcessorMetrics } from '../metrics/useMetrics';
import { activeChild, activeTab, chooseChild, chooseTab, focusKey, focusOf, keepChosen, listOf, processorTabsOf, stepTabsOf, tabsOf, type ChildId, type Chosen, type TabId } from './tabs';
import { AssignmentTab } from './tabs/AssignmentTab';
import { CacheTab } from './tabs/CacheTab';
import { GhostTab, ghostName } from './tabs/GhostTab';
import { HideButton } from '../shell/HideButton';
import { LinkTab } from './tabs/LinkTab';
import { derive, problemsOf } from '../metrics/derive';
import { conclusionPrompt } from '../metrics/conclusion';
import { ConclusionBlock } from './tabs/ConclusionBlock';
import { MetricsTab, type SeriesFetch } from './tabs/MetricsTab';
import { ProcessorCardTab } from './tabs/ProcessorCardTab';
import { ProcessorTab } from './tabs/ProcessorTab';
import { SchemaCardTab } from './tabs/SchemaCardTab';
import { SchemaTab } from './tabs/SchemaTab';
import { stepName, type Edit, type Go } from './tabs/shared';
import { StepTab } from './tabs/StepTab';
import { WorkflowTab } from './tabs/WorkflowTab';

type Id = string;
export interface InspectorSelection { workflows: Id[]; picks: Pick[] }
type Ghosts = { get: GhostStore['get']; ghosts: GhostStore['ghosts']; subscribe: GhostStore['subscribe'] };

/**
 * The Metrics overlay as the Inspector reads it (spec §6): the poll's readings, the chip steps (step id → processor id),
 * each running workflow with its chip steps (rank and usage), the poll interval, and the sparklines' series read (tests).
 * Absent or null: the overlay is off, so no Metrics tab.
 */
export interface InspectorMetrics {
  state: MetricsState; steps: ReadonlyMap<string, string>; workflows: readonly RankWorkflow[]; intervalS: number; series?: SeriesFetch;
  /** The chat model's fetch and the clock for the conclusion (tests inject them). */
  ai?: typeof fetch; now?: () => number;
  /** The sticky processors and how to stick or unstick one (the tab's tick) [user, 2026-12-17]. */
  sticky?: { ids: readonly string[]; set: (processorId: string, on: boolean) => void };
}

/** Metrics shows under Processor while the overlay is on and the processor has a chip (spec §6.1). */
const metricsOn = (m: InspectorMetrics | null | undefined, processorId: string | null): boolean => hasChip(m?.steps, processorId);

/** Before the first poll answers a processor has no reading yet: no data, with no time (the header shows –, spec §7). */
const NOT_YET: ProcessorMetrics = { state: 'nodata', readings: null, at: 0, staleSince: null };

function MetricsChild({ state, processorId, stepId, m }: { state: BoardState; processorId: string; stepId: string | null; m: InspectorMetrics }) {
  const p = state.processors[processorId];
  if (!p) return null;
  const cur = m.state.byProcessor.get(processorId) ?? NOT_YET;
  const usage = usageOf(processorId, m.workflows);
  const rank = rankOf(processorId, m.workflows, waitsOf(m.state), stepId ?? undefined);
  const build = () => {
    const r = cur.readings;
    if (!r) return [];
    const d = derive(r);
    return conclusionPrompt(p.name, r, d, problemsOf(r, d), rank?.text ?? null, usage);
  };
  return (
    <MetricsTab processorId={processorId} processorName={p.name} version={p.version} metrics={cur}
      usage={usage} rank={rank} intervalS={m.intervalS}
      conclusion={<ConclusionBlock key={processorId} state={cur.state} readingsKey={JSON.stringify(cur.readings)} now={m.now ?? Date.now}
        build={build} {...(m.ai ? { fetchFn: m.ai } : {})} />} {...(m.series ? { series: m.series } : {})}
      {...(m.sticky ? { sticky: { on: m.sticky.ids.includes(processorId), set: (on: boolean) => m.sticky!.set(processorId, on) } } : {})} />
  );
}

function BoardSummary({ state }: { state: BoardState }) {
  const live = useLiveStore();
  useLive((s) => s.running);
  useLive((s) => s.workflows);
  const ids = Object.keys(state.workflows);
  const running = ids.filter((id) => statusOf(live.getState(), id) === 'running').length;
  return (
    <p className="none">Select a workflow, step or wire to see and edit it here.<br /><br />
      <span>{`Board: ${ids.length} workflow${ids.length === 1 ? '' : 's'}, ${running} running`}</span>.</p>
  );
}

export function pickName(p: Pick, b: BoardState, ghosts: Ghosts): string | null {
  switch (p.kind) {
    case 'workflow': return b.workflows[p.id]?.name ?? null;
    case 'step': return b.steps[p.id]?.name ?? null;
    case 'cache': return b.caches[p.id]?.name ?? null;
    case 'wire': return `${stepName(b, p.from)} → ${stepName(b, p.to)}`;
    case 'entry': return `${b.workflows[p.workflowId]?.name ?? p.workflowId} → ${stepName(b, p.stepId)}`;
    case 'cacheLink': return `${b.workflows[p.workflowId]?.name ?? p.workflowId} → ${b.caches[p.cacheId]?.name ?? p.cacheId}`;
    case 'schema': return b.schemas[p.id]?.name ?? null;
    case 'processor': return b.processors[p.id]?.name ?? null;
    case 'ghost': { const g = ghosts.get(p.key); return g ? ghostName(g, b, ghosts) : null; }
  }
}

function PickList({ picks, state, ghosts }: { picks: Pick[]; state: BoardState; ghosts: Ghosts }) {
  return (
    <>
      <p className="none">{`${picks.length} things are selected. The toolbar acts on all of them; pick one alone to edit it here.`}</p>
      <ol className="in-picks">
        {picks.map((p) => {
          const n = pickName(p, state, ghosts);
          return n === null ? null : <li key={pickKey(p)} data-kind={p.kind}>{n}</li>;
        })}
      </ol>
    </>
  );
}

/** `locked`: a schema or processor card is the focus, which has no history of its own, so Undo and Redo are off whatever the board holds. */
function Header({ store, kind, locked }: { store: BoardStore; kind: string; locked?: boolean }) {
  return (
    <div className="ph"><span>Inspector</span><span className="cnt">{kind}</span><span className="sp" />
      <button type="button" className="pbtn" disabled={locked === true || !store.canUndo()} onClick={() => store.undo()}>Undo</button>
      <button type="button" className="pbtn" disabled={locked === true || !store.canRedo()} onClick={() => store.redo()}>Redo</button>
      <HideButton />
    </div>
  );
}

/** A row of tabs: the Inspector's own (`ins-tab`) or a parent's children (`ins-subtab`, a lighter second row; none chosen = null). */
function TabBar<T extends string>({ tabs, active, choose, label = 'Inspector tabs', cls = 'ins-tab', panel = 'ins-tabpanel' }: {
  tabs: readonly { id: T; label: string; hue?: string }[]; active: T | null; choose: (t: T) => void; label?: string; cls?: string; panel?: string;
}) {
  return (
    <div className={`${cls}s`} role="tablist" aria-label={label}>
      {tabs.map((t) => (
        <button key={t.id} type="button" role="tab" id={`${cls}-${t.id}`} aria-selected={t.id === active} aria-controls={panel}
          className={t.id === active ? `${cls} on` : cls} onClick={() => choose(t.id)}>
          {t.hue && <i className="dot" style={{ background: t.hue }} />}{t.label}
        </button>
      ))}
    </div>
  );
}

/**
 * Step and Processor, the two parents [user, 2026-11-18]: the parent's own fields, or the chosen child's (Step: an
 * assignment, Processor: a schema). The child row is drawn only when it has tabs; none is chosen at first.
 */
function ParentTab({ tab, ctx, sel, stepId, child, choose, metrics }: {
  tab: 'step' | 'processor' | 'stepless'; ctx: { state: BoardState; base: BoardState; edit: Edit; go?: Go }; sel: InspectorSelection; stepId: string;
  child: ChildId | null; choose: (c: ChildId) => void; metrics?: InspectorMetrics | null;
}) {
  const stepless = tab === 'stepless';
  const processorId = stepless ? stepId : ctx.state.steps[stepId]?.processorId ?? null;
  const children = tab === 'step' ? stepTabsOf(sel, ctx.state, stepId) : processorTabsOf(ctx.state, processorId, metricsOn(metrics, processorId));
  const own = tab === 'step' ? <StepTab {...ctx} id={stepId} sel={sel} />
    : stepless ? <ProcessorCardTab state={ctx.state} id={stepId} {...(ctx.go ? { go: ctx.go } : {})} /> : <ProcessorTab {...ctx} stepId={stepId} />;
  if (children.length === 0) return own;
  return (
    <>
      <TabBar tabs={children} active={child} choose={choose} label={tab === 'step' ? 'Step tabs' : 'Processor tabs'} cls="ins-subtab" panel="ins-subpanel" />
      {child === null ? own : (
        <div role="tabpanel" id="ins-subpanel" aria-labelledby={`ins-subtab-${child}`}>
          {child === 'metrics'
            ? (metrics && processorId !== null ? <MetricsChild state={ctx.state} processorId={processorId} stepId={stepless ? null : stepId} m={metrics} /> : null)
            : child.startsWith('assignment:')
            ? <AssignmentTab key={child} {...ctx} stepId={stepId} workflowId={child.slice('assignment:'.length)} />
            : <SchemaTab key={child} {...ctx} stepId={stepless ? null : stepId} {...(stepless ? { processorId: stepId, readOnly: true } : {})} slot={child.slice('schema:'.length) as Slot} />}
        </div>
      )}
    </>
  );
}

function TabBody({ tab, focus, state, base, edit, ghosts, sel, child, choose, go, api, metrics }: {
  tab: TabId; focus: Pick; state: BoardState; base: BoardState; edit: Edit; ghosts: Ghosts;
  sel: InspectorSelection; child: ChildId | null; choose: (c: ChildId) => void; go?: Go; api?: ActoApi;
  metrics?: InspectorMetrics | null;
}) {
  const ctx = { state, base, edit, ...(go ? { go } : {}) };
  if (tab === 'workflow' && focus.kind === 'workflow') return <WorkflowTab {...ctx} id={focus.id} />;
  if (tab === 'cache' && focus.kind === 'cache') return <CacheTab {...ctx} api={api} id={focus.id} />;
  if (tab === 'link' && (focus.kind === 'wire' || focus.kind === 'entry' || focus.kind === 'cacheLink')) return <LinkTab state={state} edit={edit} pick={focus} />;
  if (tab === 'ghost' && focus.kind === 'ghost') {
    const g = ghosts.get(focus.key);
    return g ? <GhostTab state={state} ghosts={ghosts} item={g} /> : null;
  }
  if (focus.kind === 'step' && (tab === 'step' || tab === 'processor')) {
    return <ParentTab tab={tab} ctx={ctx} sel={sel} stepId={focus.id} child={child} choose={choose} metrics={metrics} />;
  }
  if (tab === 'schema' && focus.kind === 'schema') return <SchemaCardTab state={state} id={focus.id} {...(go ? { go } : {})} />;
  if (tab === 'stepless' && focus.kind === 'processor') return <ParentTab tab={tab} ctx={ctx} sel={sel} stepId={focus.id} child={child} choose={choose} metrics={metrics} />;
  return null;
}

/**
 * The Inspector (spec §5): tabs for what is picked, read from and edited through the board store (one state, one
 * history). A new pick opens its first tab with no child; the chosen tab and child are kept while the same thing stays
 * picked and they still exist. Rule 2: one thing, or one triangle with one step, shows tabs; anything else the numbered pick list.
 */
export function InspectorPanel({ store, selection: given, ghosts, onPicks, onCenter, api, openRef, metrics }: {
  store: BoardStore; selection: InspectorSelection; ghosts: Ghosts; onPicks?: (picks: Pick[]) => void;
  /** Centres an item on the board: a chip's link centres the step (or cache) it opens [user, 2026-11-19]. */
  onCenter?: (ref: ItemRef) => void;
  /** Reads a cache's stored items page by page; absent, the Cache tab shows only the unsaved ones. */
  api?: ActoApi;
  /**
   * Filled by the Inspector: moves the selection to `picks` and opens the tab (and Step's child) named, as a chip's link
   * does but without centring the board (a step's key label is clicked where it is) [user, 2026-12-13].
   */
  openRef?: MutableRefObject<Go | null>;
  /** The Metrics overlay while it is on: adds Metrics under Processor for a processor with a chip (spec §6.1). */
  metrics?: InspectorMetrics | null;
}) {
  // one shape: the selected workflows are the picked triangles (rule 1)
  const selection = synced(given);
  const state = useSyncExternalStore(store.subscribe, store.state);
  useSyncExternalStore(ghosts.subscribe, ghosts.ghosts);
  const [chosen, setChosen] = useState<Chosen | null>(null);
  const edit: Edit = (fn, merge) => store.edit(fn, merge);
  const focus = focusOf(selection, state);
  const key = focusKey(selection, state);
  // a new pick forgets the chosen tab, so the item opens on its first tab even when it was picked before (spec §5)
  const [seen, setSeen] = useState<string | null>(key);
  if (seen !== key) {
    setSeen(key);
    const kept = keepChosen(chosen, key);
    if (kept !== chosen) setChosen(kept);
  }
  const list = listOf(selection, state);
  const tabs = tabsOf(selection, state, ghosts);
  const tab = activeTab(tabs, key, chosen);
  const stepProcessor = focus?.kind === 'step' ? state.steps[focus.id]?.processorId ?? null : null;
  const children = focus?.kind === 'step' && tab === 'step' ? stepTabsOf(selection, state, focus.id)
    : focus?.kind === 'step' && tab === 'processor' ? processorTabsOf(state, stepProcessor, metricsOn(metrics, stepProcessor))
      : focus?.kind === 'processor' && tab === 'stepless' ? processorTabsOf(state, focus.id, metricsOn(metrics, focus.id)) : [];
  const child = activeChild(children, key, tab, chosen);
  // a chip's name [user, 2026-11-19]: the selection moves to its picks, and the tab (and Step's child) it names opens
  const openAt = (picks: Pick[], open: Parameters<Go>[1], center: boolean) => {
    if (!onPicks) return;
    const next = focusKey({ workflows: [], picks }, store.state());
    setChosen(open ? { key: next, tab: open.tab, children: open.child ? { [open.tab]: open.child as ChildId } : {} } : null);
    setSeen(next);
    onPicks(picks);
    if (!center) return;
    const target = picks.find((p) => p.kind === 'step') ?? picks.find((p) => p.kind === 'cache');
    if (target && (target.kind === 'step' || target.kind === 'cache')) onCenter?.({ kind: target.kind, id: target.id });
  };
  const go: Go | undefined = onPicks && ((picks, open) => openAt(picks, open, true));
  if (openRef) openRef.current = onPicks ? (picks, open) => openAt(picks, open, false) : null;
  return (
    <>
      <Header store={store} locked={!list && (focus?.kind === 'schema' || focus?.kind === 'processor')} kind={list ? `${list.length} selected` : tab !== null && focus ? focus.kind : ''} />
      {!list && tab !== null && focus && <TabBar tabs={tabs} active={tab} choose={(t) => setChosen(chooseTab(chosen, key, tab, t))} />}
      <div className="pb" {...(!list && tab !== null ? { role: 'tabpanel', id: 'ins-tabpanel', 'aria-labelledby': `ins-tab-${tab}` } : {})}>
        {list ? <PickList picks={list} state={state} ghosts={ghosts} />
          : tab !== null && focus ? <TabBody key={`${key}|${tab}|${child ?? ''}`} tab={tab} focus={focus} state={state} base={store.base()} edit={edit} ghosts={ghosts}
            sel={selection} child={child} choose={(c) => { if (tab === 'step' || tab === 'processor' || tab === 'stepless') setChosen(chooseChild(chosen, key, tab, c)); }}
            {...(go ? { go } : {})} {...(api ? { api } : {})} metrics={metrics} />
          : <BoardSummary state={state} />}
      </div>
    </>
  );
}
