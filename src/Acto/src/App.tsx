import { useCallback, useEffect, useMemo, useReducer, useRef, useState, useSyncExternalStore } from 'react';
import { createApi, type ActoApi } from './api/client';
import { describeError } from './api/describeError';
import { Board, type BoardCenter, type BoardFocus } from './board/Board';
import type { ConnectionKind } from './board/connect';
import { loadBoard } from './board/loadBoard';
import type { ToolbarActions } from './board/nodes/boardContext';
import { deletePicks, deleteRefusal, heldByBase, livePicks, pickKey, removeQuestion } from './board/picks';
import { removeNow } from './design/removeNow';
import { placeMissing, settledPlaces } from './board/placement';
import { nudgeBlocked, occupied, rectAt } from './board/occupied';
import { pushAside } from './board/overlap';
import { selectPick, synced, withPicks, type Pick, type SelectionState } from './board/selection';
import { withBox } from './board/boxSelect';
import { barOf } from './board/selectionBar';
import { orphanCount, schemaStates, steplessProcessors } from './design/schemaStates';
import { SelectionBar } from './board/SelectionBarView';
import { ringMotion } from './board/ringMotion';
import { toolbarFor } from './board/Toolbar';
import type { BoardView } from './board/toFlow';
import { chipProcessorIds, chipStepsOf, chipWorkflowsOf, hasChip } from './board/metrics/chipSteps';
import { menuRows, pickVisible, revealFor, showCounts, visibleOf } from './board/visible';
import { hueOf } from './board/hues';
import { dropLoneGhostTicks, isDefault, readShown, reconcile, setCaches, setSchemas, setWorkflows, withGroups, writeShown, type Shown } from './shell/shown';
import { readLayers, writeLayers, type Layers } from './metrics/layers';
import { readSticky, setSticky, writeSticky } from './metrics/sticky';
import { useMetrics } from './metrics/useMetrics';
import { ChatHost } from './chat/ChatHost';
import { sendToChat } from './chat/useChat';
import { createChatStore, type ChatStore } from './chat/chatStore';
import type { ToolContext } from './chat/toolTypes';
import type { BoardState, ItemRef, LinePoints } from './design/board';
import { NO_AUDIT } from './design/board';
import { createBoardStore, useBoardState, type BoardStore } from './design/boardStore';
import { addEntry, addWire, endsOfLine, linkCache, moveItems, moveLine, type LineRef } from './design/edits';
import { newId } from './design/ids';
import { nudgeKey, pasteKey, undoRedoKey } from './design/keys';
import { unsavedMarks } from './design/changes';
import { changeLines, type ChangeLine } from './design/changeLines';
import { ChangesMenu } from './shell/ChangesMenu';
import { createGhostStore, keepGhosts, restoreGhosts, withTheirWires, type GhostItem, type GhostStore } from './design/ghosts';
import { keepMine, pullAll, saveBoard, takeStored } from './design/saveBoard';
import { InspectorPanel, pickName } from './inspector/InspectorPanel';
import type { Go } from './inspector/tabs/shared';
import { createLiveStore, type LiveStore } from './live/liveClient';
import { LiveStoreProvider } from './live/LiveContext';
import { statusOf } from './live/liveState';
import { signalRHub } from './live/signalrHub';
import type { Point } from './model/geometry';
import type { Id } from './model/graph';
import { copyClip, copyMessage, pasteClip, pasteMessage, readClip, writeClip, type PastedRef } from './operate/clipboard';
import { runPending, runWorkflow } from './operate/runWorkflow';
import { watchTransitions } from './operate/transitions';
import { OutputPanel } from './output/OutputPanel';
import { failLine } from './output/failure';
import { createOutputStore, OutputProvider, type OutputStore } from './output/outputStore';
import { readView, writeView, type SavedView } from './session/view';
import { ConflictGroup, DiscardButton, PullButton, SaveButton } from './shell/SaveButton';
import { I_MOON, I_SUN } from './shell/icons';
import { Shell } from './shell/Shell';
import type { PanelId } from './shell/panelLayout';
import { applyTheme, saveTheme, savedTheme, type Theme } from './shell/theme';
import { applyEnvironment, fetchEnvironment, type Environment } from './shell/environment';
import { dropOnBoard, parseToolboxDrag } from './toolbox/drag';
import { ToolboxPanel } from './toolbox/ToolboxPanel';
import { StickyMetrics } from './shell/StickyMetrics';
import './app.css';

export interface AppProps { api?: ActoApi; live?: LiveStore; storage?: Storage | null; session?: Storage | null;
  /** The chat's fetch for /ai (tests); the browser's by default. */
  aiFetch?: typeof fetch }

function browserStorage(): Storage | null {
  try { return window.localStorage; } catch { return null; }
}

function browserSession(): Storage | null {
  try { return window.sessionStorage; } catch { return null; }
}

/** No processor to read (Metrics off, or no step with a chip): one array, so the poll's key never churns. */
const NO_IDS: readonly string[] = [];
const NO_CHIPS: ReadonlyMap<string, string> = new Map();
const NONE: SelectionState = { workflows: [], picks: [] };
const plural = (n: number, word: string) => `${n} ${word}${n === 1 ? '' : 's'}`;

/** A free spot for a new triangle: where placement would put one with no location. */
function freeTriangleSpot(b: BoardState): Point {
  const probe = '\u0000new';
  const placed = placeMissing({ ...b, workflows: { ...b.workflows, [probe]: {
    id: probe, name: '', version: '', description: null, entryStepIds: [], entryCrons: {}, assignmentIds: [], cacheIds: [], at: null, updatedAt: null, ...NO_AUDIT,
  } } });
  return placed.workflows[probe]?.at ?? { x: 0, y: 0 };
}

/** The selection with whatever left the board (or the ghosts, restored or removed) taken out (the same object when nothing did). */
function trimmed(s: SelectionState, b: BoardState, ghosts: readonly GhostItem[]): SelectionState {
  const keys = new Set(ghosts.map((g) => g.key));
  const picks = livePicks(s.picks, b).filter((p) => p.kind !== 'ghost' || keys.has(p.key));
  const workflows = s.workflows.filter((id) => b.workflows[id]);
  return picks.length === s.picks.length && workflows.length === s.workflows.length ? s : { workflows, picks };
}

/** Whether a schema card or a card of a processor no step uses has no place yet (Discard, say, brought back BaseAPI's nulls). */
function unplacedCards(b: BoardState): boolean {
  return Object.values(b.schemas).some((s) => !s.at) || steplessProcessors(b).some((id) => !b.processors[id]!.at);
}

export function App(props: AppProps) {
  const [api] = useState<ActoApi>(() => props.api ?? createApi());
  const [live] = useState<LiveStore>(() => props.live ?? createLiveStore({ api, hub: signalRHub() }));
  const [storage] = useState<Storage | null>(() => (props.storage === undefined ? browserStorage() : props.storage));
  const [output] = useState<OutputStore>(() => createOutputStore(storage));
  const [session] = useState<Storage | null>(() => (props.session === undefined ? browserSession() : props.session));
  const [store] = useState<BoardStore>(() => createBoardStore(output, storage));
  // the draft and its ghosts live in localStorage: they outlive the tab and belong to the draft [user, 2026-11-23]
  const [ghostStore] = useState<GhostStore>(() => createGhostStore(store, storage));
  useEffect(() => keepGhosts(ghostStore, storage, output), [ghostStore, storage, output]);
  const [saved] = useState<SavedView | null>(() => readView(storage));
  // the chat: this tab's sessionStorage, mirrored to localStorage (a new tab picks the conversation up)
  const [chat] = useState<ChatStore>(() => createChatStore(session, storage));

  // the deployment (ACTO_ENV via /env/config): tints the page and labels the logo [user, 2026-12-14]
  const [env, setEnv] = useState<Environment | null>(null);
  useEffect(() => { let on = true; void fetchEnvironment().then((e) => { if (on) { setEnv(e); applyEnvironment(e); } }); return () => { on = false; }; }, []);

  const [theme, setTheme] = useState<Theme>(() => savedTheme(storage));
  const toggleTheme = useCallback(() => {
    const next: Theme = theme === 'dark' ? 'light' : 'dark';
    setTheme(next); applyTheme(next); saveTheme(next, storage);
  }, [theme, storage]);

  const state = useBoardState(store);
  // problems, failures and saving change without a new board state: count every store change
  const [tick, bump] = useReducer((n: number) => n + 1, 0);
  useEffect(() => store.subscribe(bump), [store]);
  const liveState = useSyncExternalStore(live.subscribe, live.getState);
  const ghosts = useSyncExternalStore(ghostStore.subscribe, ghostStore.ghosts);
  const pendingRuns = useSyncExternalStore(runPending.subscribe, runPending.version);
  const ringMoves = useSyncExternalStore(ringMotion.subscribe, ringMotion.version);
  // for the tabs of hidden panels: a dot on Output / Chat when something new comes in
  const outputLines = useSyncExternalStore(output.subscribe, output.lines);
  const chatEntries = useSyncExternalStore(chat.subscribe, () => chat.getState().entries);
  // Output's Ask chat [user, 2026-12-01]: a red line sent to the chat as it would be pasted; the chat panel is shown
  const chatBusy = useSyncExternalStore(chat.subscribe, () => chat.getState().busy || chat.getState().question !== null);
  const reveal = useRef<((id: PanelId) => void) | null>(null);
  const askChat = useCallback((text: string) => { reveal.current?.('chat'); sendToChat(chat, text); }, [chat]);

  const [loaded, setLoaded] = useState(false);
  // the board was read at startup: what is shown is reconciled only with a board BaseAPI gave (a failed load is empty)
  const boardRead = useRef(false);
  // what the board shows [spec rules 1-3, 8]: remembered per browser; refs for the key handlers and the chat
  const [shown, setShownState] = useState<Shown>(() => readShown(storage));
  const [layers, setLayersState] = useState<Layers>(() => readLayers(storage));
  // the processors whose numbers stay on the top bar, in the user's order [user, 2026-12-17]: remembered per browser
  const [stuck, setStuckState] = useState<string[]>(() => readSticky(storage));
  const changeStuck = useCallback((ids: string[]) => { setStuckState(ids); writeSticky(storage, ids); }, [storage]);
  const stickOne = useCallback((id: string, on: boolean) => setStuckState((cur) => { const ids = setSticky(cur, id, on); writeSticky(storage, ids); return ids; }), [storage]);
  // the steps the Metrics overlay reads [spec §2.2]: from the saved board (the store's base) and the live status; one rule feeds
  // the Metrics tab and the board poll's ids. tick: the base changes with the store, not always with `state`
  const chipSteps = useMemo(() => (layers.metrics ? chipStepsOf(store.base(), (wf) => statusOf(liveState, wf)) : NO_CHIPS),
    [layers.metrics, store, liveState, tick]);
  const chipIdsKey = chipProcessorIds(chipSteps).join('\n');
  const chipIds = useMemo(() => (chipIdsKey === '' ? NO_IDS : chipIdsKey.split('\n')), [chipIdsKey]);
  const metrics = useMetrics(layers.metrics, layers.intervalS, chipIds);
  // Metrics on in effect [spec §2.3]: switched on and Prometheus known to be ready. Unready (or not yet known), the
  // Inspector shows no Metrics tab and the chat no readings; useMetrics itself polls only when ready.
  const metricsOn = layers.metrics && metrics.available === true;
  // the Inspector's Metrics tab [spec §6]: the same steps, plus each running workflow's chip steps for rank and usage
  const inspectorMetrics = useMemo(() => (metricsOn
    ? { state: metrics, steps: chipSteps, intervalS: layers.intervalS, workflows: chipWorkflowsOf(store.base(), (wf) => statusOf(liveState, wf), chipSteps),
      sticky: { ids: stuck, set: stickOne } }
    : null), [metricsOn, layers.intervalS, metrics, chipSteps, store, liveState, tick, stuck, stickOne]);
  // the chat's read_selection asks the Inspector's own rule (Metrics under Processor) of the steps shown now
  const chipStepsRef = useRef<ReadonlyMap<string, string> | null>(null);
  chipStepsRef.current = inspectorMetrics ? inspectorMetrics.steps : null;
  const changeLayers = useCallback((l: Layers) => { setLayersState(l); writeLayers(storage, l); }, [storage]);
  const shownRef = useRef(shown);
  const schemasOn = shown.shownSchemas.length > 0;
  const schemasRef = useRef(schemasOn);
  // what the board draws: only a board, ghost or tick change recomputes it, not a pick, a live state or a problem
  const visible = useMemo(() => visibleOf(state, ghosts, shown), [state, ghosts, shown]);
  const visibleRef = useRef({ visible, shown });
  visibleRef.current = { visible, shown };
  // the names rule 10 showed since the chat last asked [spec rule 14]
  const revealed = useRef<string[]>([]);
  const [sel, setSel] = useState<SelectionState>(() => saved?.selection ?? NONE);
  const selRef = useRef(sel);
  selRef.current = sel;
  const viewport = useRef<{ x: number; y: number; zoom: number } | null>(saved && { x: saved.x, y: saved.y, zoom: saved.zoom });
  const boardFocus = useRef<BoardFocus | null>(null);
  const boardCenter = useRef<BoardCenter | null>(null);
  const inspectorOpen = useRef<Go | null>(null);
  // a nudge session: a press and the repeats of its held key; a new press or a selection change starts the next one
  const nudgeSeq = useRef(0);

  useEffect(() => { live.start(); return () => live.stop(); }, [live]);
  useEffect(() => watchTransitions(live, output,
    (id) => store.state().workflows[id]?.name ?? store.base().workflows[id]?.name ?? null), [live, output, store]);

  /**
   * Discard [user, 2026-11-25]: the board back to what a fresh load shows (BaseAPI's rows, every unplaced item given a spot),
   * as one undo step. Output says how many changes went and that Ctrl+Z brings them back.
   */
  const discard = useCallback(() => {
    const n = store.discard(placeMissing(store.base()));
    if (n > 0) output.log(`Discarded ${plural(n, 'unsaved change')} — Ctrl+Z brings ${n === 1 ? 'it' : 'them'} back`, 'ok');
  }, [store, output]);

  // startup: BaseAPI's lists, every unplaced item given a spot, then the store (which restores an unsaved board over it)
  useEffect(() => {
    let cancelled = false;
    void loadBoard(api).then((r) => {
      if (cancelled) return;
      if (r.ok) {
        // base stays BaseAPI's rows (nulls kept): the placed locations are unsaved, go out with the next Save, and are no undo step
        store.load(r.value, placeMissing(r.value));
        boardRead.current = true;
        output.log(`Board loaded: ${plural(Object.keys(r.value.workflows).length, 'workflow')}`, 'ok');
      } else output.log(failLine({ what: 'Could not load the board', reason: describeError(r.error), fix: 'reload the page once BaseAPI answers', by: 'user' }), 'error');
      setLoaded(true);
    });
    return () => { cancelled = true; };
  }, [api, output, store]);

  // a Pull (button or chat) after a failed first load brings BaseAPI's board: what is shown is reconciled with it from then on
  useEffect(() => store.onRebase(() => { boardRead.current = true; }), [store]);

  const persist = useCallback((s: SelectionState) => {
    const v = viewport.current;
    if (v) writeView(storage, { ...v, selection: s });
  }, [storage]);

  /**
   * What is shown changes [spec rule 8]: saved, and the Schemas mode turned on places the cards with no place, or lying
   * over a block, first, as a layout change (saved with the next Save, no undo step) [2026-11-26 rules 9, 10].
   */
  /** The schema ids the last reconcile saw; null until the first one (the stored state is not yet in line with the board). */
  const prevSchemaIds = useRef<ReadonlySet<Id> | null>(null);
  const commitShown = useCallback((given: Shown) => {
    const was = shownRef.current;
    // the fully ticked groups follow every tick, so the next Pull knows them [spec rule 7]; not before the first reconcile,
    // which would lose a migrated "every group" state
    const next = prevSchemaIds.current === null ? given : withGroups(given, store.state());
    if (next === was) return;
    shownRef.current = next;
    schemasRef.current = next.shownSchemas.length > 0;
    setShownState(next);
    writeShown(storage, next);
    if (was.shownSchemas.length === 0 && next.shownSchemas.length > 0) store.place(settledPlaces(store.state(), ghostStore.ghosts()));
  }, [storage, store, ghostStore]);

  /** Shows what the picks need first [spec rule 10]: ticks only add, so nothing picked goes out of view. */
  const showPicks = useCallback((picks: readonly Pick[]) => {
    const r = revealFor(store.state(), ghostStore.ghosts(), shownRef.current, picks);
    if (r.names.length === 0) return;
    revealed.current.push(...r.names);
    commitShown(r.shown);
  }, [store, ghostStore, commitShown]);

  const setSelection = useCallback((next: SelectionState) => {
    showPicks([...next.picks, ...next.workflows.map((id): Pick => ({ kind: 'workflow', id }))]);
    selRef.current = next; setSel(next); persist(next);
    nudgeSeq.current++;
  }, [persist, showPicks]);

  /** A change of what is shown, from the menu, the chat or a Pull: picks on what it hides are dropped [spec rule 9]. */
  const applyShown = useCallback((next: Shown) => {
    if (next === shownRef.current) return;
    commitShown(next);
    const ghostsNow = ghostStore.ghosts();
    const vis = visibleOf(store.state(), ghostsNow, next);
    const picks = selRef.current.picks.filter((p) => pickVisible(p, vis, ghostsNow));
    if (picks.length !== selRef.current.picks.length) setSelection(withPicks(selRef.current, picks));
  }, [commitShown, ghostStore, store, setSelection]);

  // the board changed (load, Pull, Discard, an edit): rows that went lose their ticks, new ones start as rule 7 says
  useEffect(() => {
    if (!loaded || !boardRead.current) return;
    const first = prevSchemaIds.current === null;
    // a deleted schema keeps its tick while its ghost waits, and loses it when the ghost goes [spec rule 3]
    const ghostSchemas = new Set(ghosts.flatMap((g) => (g.kind === 'schema' ? [g.row.id] : [])));
    const next = reconcile(shownRef.current, state, prevSchemaIds.current, ghostSchemas);
    prevSchemaIds.current = new Set(Object.keys(state.schemas));
    if (next !== shownRef.current) applyShown(next);
    else if (first) writeShown(storage, next); // the migrated state is kept under its new key at once
  }, [loaded, state, ghosts, applyShown, storage]);

  // a picked thing that leaves the board (deleted, undone away) leaves the selection; so does a ghost restored or removed,
  // and a thing a board change alone hides (a Pull or an edit; nothing is shown again for it) [spec rule 9]
  useEffect(() => {
    if (!loaded) return;
    const s0 = trimmed(selRef.current, state, ghosts);
    // the render's own (state, ghosts, shown) unless a tick in an earlier effect of this commit moved on from it
    const drawn = visibleRef.current;
    const vis = drawn.shown === shownRef.current ? drawn.visible : visibleOf(state, ghosts, shownRef.current);
    const picks = s0.picks.filter((p) => pickVisible(p, vis, ghosts));
    const workflows = s0.workflows.filter((id) => vis.workflows.has(id));
    const s = picks.length === s0.picks.length && workflows.length === s0.workflows.length ? s0 : { workflows, picks };
    if (s !== selRef.current) { selRef.current = s; setSel(s); persist(s); }
  }, [loaded, state, ghosts, persist]);

  // the mode left on: the board as loaded is settled once; later, a card that lost its place (Discard) is given one
  const settledAtLoad = useRef(false);
  useEffect(() => {
    if (!loaded || !schemasOn) return;
    if (settledAtLoad.current && !unplacedCards(state)) return;
    settledAtLoad.current = true;
    store.place(settledPlaces(store.state(), ghostStore.ghosts()));
  }, [loaded, schemasOn, state, store, ghostStore]);

  const onInspectorPicks = useCallback((picks: Pick[]) => setSelection(withPicks(selRef.current, picks)), [setSelection]);
  /**
   * A step's key label [user, 2026-12-13]: every picked workflow stays picked, the label's step replaces any other pick (as
   * a plain click on a step), and the Inspector opens Step › that workflow's assignment.
   */
  const onKeyChip = useCallback((stepId: Id, workflowId: Id) => {
    const picks: Pick[] = [...synced(selRef.current).picks.filter((p) => p.kind === 'workflow'), { kind: 'step', id: stepId }];
    if (inspectorOpen.current) inspectorOpen.current(picks, { tab: 'step', child: `assignment:${workflowId}` });
    else setSelection(withPicks(selRef.current, picks));
  }, [setSelection]);
  /**
   * A sticky entry on the top bar [user, 2026-12-17]: a running step that uses the processor is picked (the one already
   * picked if it does, else the first), as the key label picks, and the Inspector opens Processor › Metrics.
   */
  const onStickyOpen = useCallback((processorId: string) => {
    if (![...chipSteps.values()].includes(processorId)) return;
    // the processor itself, not a step of it: no step card lights up on the board [user, 2026-12-20]
    const picks: Pick[] = [{ kind: 'processor', id: processorId }];
    if (inspectorOpen.current) inspectorOpen.current(picks, { tab: 'stepless', child: 'metrics' });
    else setSelection(withPicks(selRef.current, picks));
  }, [chipSteps, setSelection]);
  const onPick = useCallback((p: Pick | null, additive: boolean) => setSelection(selectPick(selRef.current, p, additive)), [setSelection]);
  /** A right-button box: its picks replace the selection, or (Ctrl) join it; an empty box clears it (with Ctrl, changes nothing). */
  const onBoxPick = useCallback((picks: Pick[], additive: boolean) =>
    setSelection(withPicks(selRef.current, withBox(synced(selRef.current).picks, picks, additive))), [setSelection]);
  const onViewChange = useCallback((v: { x: number; y: number; zoom: number }) => {
    viewport.current = v;
    persist(selRef.current);
  }, [persist]);

  // Ctrl+Z / Ctrl+Y: the one board history
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      const act = undoRedoKey(e);
      if (!act) return;
      e.preventDefault();
      if (act === 'undo') store.undo(); else store.redo();
    };
    document.addEventListener('keydown', onKey);
    return () => document.removeEventListener('keydown', onKey);
  }, [store]);

  const copyItems = useCallback((refs: ItemRef[]) => {
    const clip = copyClip(store.state(), refs);
    if (!clip) { output.log('Nothing to copy — pick workflows, steps or caches', 'warn'); return; }
    writeClip(session, clip);
    output.log(copyMessage(clip), 'ok');
  }, [store, output, session]);

  // Ctrl+V pastes the copied triangles, steps and caches as new ones on free board, and picks them
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (!pasteKey(e)) return;
      e.preventDefault();
      const clip = readClip(session);
      if (!clip) { output.log('Nothing copied yet', 'warn'); return; }
      let pasted: PastedRef[] = [];
      let notes: string[] = [];
      store.edit((b) => { const r = pasteClip(b, clip, newId); pasted = r.pasted; notes = r.notes; return r.state; });
      if (pasted.length === 0) return;
      writeClip(session, { ...clip, pasted: clip.pasted + 1 });
      const triangles = pasted.flatMap((p) => (p.kind === 'workflow' ? [p.id] : []));
      setSelection({ workflows: triangles.length > 0 ? triangles : selRef.current.workflows, picks: pasted.map((p) => ({ ...p })) });
      output.log(pasteMessage(pasted), 'ok');
      for (const n of notes) output.log(n, 'warn');
    };
    document.addEventListener('keydown', onKey);
    return () => document.removeEventListener('keydown', onKey);
  }, [store, output, session, setSelection]);

  // arrows nudge the picked triangles, steps and caches by 8 px: one history step while a key repeats
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      const d = nudgeKey(e);
      if (!d) return;
      const refs: ItemRef[] = selRef.current.picks.flatMap((p) =>
        p.kind === 'workflow' || p.kind === 'step' || p.kind === 'cache' || (schemasRef.current && (p.kind === 'schema' || p.kind === 'processor'))
          ? [{ kind: p.kind, id: p.id }] : []);
      if (refs.length === 0) return;
      e.preventDefault();
      if (!e.repeat) nudgeSeq.current++;
      // the first press says the board is saving; its repeats need not say it again
      if (e.repeat && store.saving()) return;
      const b0 = store.state();
      const moves = refs.flatMap((ref) => {
        const row = (ref.kind === 'step' ? b0.steps : ref.kind === 'cache' ? b0.caches : ref.kind === 'schema' ? b0.schemas
          : ref.kind === 'processor' ? b0.processors : b0.workflows)[ref.id];
        return row?.at ? [{ ref, at: { x: row.at.x + d.dx, y: row.at.y + d.dy } }] : [];
      });
      // a nudge stops against another item (a ghost included) rather than going over it [user, 2026-11-25]
      const others = occupied(b0, ghostStore.ghosts(), new Set(refs.map((r) => `${r.kind}:${r.id}`)), schemasRef.current);
      if (nudgeBlocked(moves.map((m) => rectAt(m.ref.kind, m.at)), others)) return;
      store.edit((b) => moveItems(b, moves), `nudge:${nudgeSeq.current}`);
    };
    // capture, so it runs before the board stops the arrow reaching React Flow's own node movement
    window.addEventListener('keydown', onKey, true);
    return () => window.removeEventListener('keydown', onKey, true);
  }, [store, ghostStore]);

  /**
   * Delete of triangles, steps, caches, wires, entry arrows and cache lines: one edit, one undo step, ghosts until Save
   * [user, 2026-11-23]. A pick holding a running workflow (or one whose state is not known) deletes nothing at all.
   */
  const removePicks = useCallback((picks: readonly Pick[]) => {
    const refused = deleteRefusal(picks, store.state(), store.base(), (wf) => statusOf(live.getState(), wf));
    if (refused.length) { for (const line of refused) output.log(line, 'warn'); return; }
    const before = store.state();
    store.edit((b) => deletePicks(b, picks));
    if (store.state() !== before) setSelection({ workflows: selRef.current.workflows, picks: [] });
  }, [store, setSelection, live, output]);

  /** Restore: the ghosts back as one board edit (one undo step); a refusal (`restore <name> first`) is an Output warning. */
  const restore = useCallback((keys: string[]) => {
    const items = keys.flatMap((k) => { const g = ghostStore.get(k); return g ? [g] : []; });
    if (items.length === 0) return;
    store.editOrRefuse((b) => restoreGhosts(b, store.base(), withTheirWires(b, items, ghostStore.ghosts()), ghostStore.get));
  }, [store, ghostStore]);
  /** Dismiss (was Remove): the ghosts leave the board for this page session; BaseAPI is not touched and it is no undo step. */
  const removeGhosts = useCallback((keys: string[]) => ghostStore.remove(keys), [ghostStore]);

  /**
   * Remove [user, 2026-12-17]: the toolbar's (a pick's key) or the selection bar's (`bar`) question, waiting for its confirm.
   * Any change of the picks takes it away.
   */
  const [confirmKey, setConfirmKey] = useState<string | null>(null);
  const picksKey = sel.picks.map(pickKey).join('|');
  useEffect(() => { setConfirmKey(null); }, [picksKey]);
  const removePicksNow = useCallback(async (picks: readonly Pick[]) => {
    setConfirmKey(null);
    const done = await removeNow(api, store, output, ghostStore, picks, (wf) => statusOf(live.getState(), wf));
    if (done === 'removed') setSelection({ workflows: selRef.current.workflows, picks: [] });
  }, [api, store, output, ghostStore, live, setSelection]);

  const run = useCallback((wf: Id, op: 'start' | 'stop') => { void runWorkflow(api, store, output, live, wf, op); }, [api, store, output, live]);
  // ■ Stop comes with the ring's first turn, ▶ Start once the ring is at rest [user, 2026-12-26]
  const runWait = useCallback((wf: Id) => runPending.get(wf) ?? ringMotion.pending(wf, statusOf(live.getState(), wf)), [live]);
  const toolbar = useMemo<ToolbarActions>(() => (p) => toolbarFor(p, {
    picks: sel.picks,
    run: (wf) => statusOf(live.getState(), wf),
    saved: (wf) => !!store.base().workflows[wf],
    pending: runWait,
    start: (wf) => run(wf, 'start'),
    stop: (wf) => run(wf, 'stop'),
    copy: (ref) => copyItems([ref]),
    remove: (x) => removePicks([x]),
    restore, removeGhosts,
    schemaState: (id) => schemaStates(store.state())[id] ?? 'orphan',
    held: (x) => heldByBase(x, store.base()),
    question: (x) => (confirmKey === pickKey(x) ? removeQuestion([x], store.base()) : null),
    askRemove: (x) => setConfirmKey(pickKey(x)),
    removeNow: (x) => { void removePicksNow([x]); },
    cancelRemove: () => setConfirmKey(null),
  }), [sel.picks, live, run, copyItems, removePicks, restore, removeGhosts, store, pendingRuns, ringMoves, runWait, confirmKey, removePicksNow]);

  const bar = barOf(sel.picks, store.state(), store.base());
  const ghostKeys = () => selRef.current.picks.flatMap((p) => (p.kind === 'ghost' ? [p.key] : []));
  const triangleIds = () => selRef.current.picks.flatMap((p) => (p.kind === 'workflow' ? [p.id] : []));
  const barView = bar && (
    <SelectionBar bar={bar} startDisabled={bar.run && triangleIds().some((id) => !store.base().workflows[id])}
      pending={triangleIds().map(runWait).find((op) => op !== null) ?? null}
      confirm={confirmKey === 'bar' ? { text: removeQuestion(sel.picks, store.base()), yes: () => { void removePicksNow(selRef.current.picks); }, no: () => setConfirmKey(null) } : null}
      actions={{
      copy: () => copyItems(selRef.current.picks.flatMap((p) => (p.kind === 'step' || p.kind === 'cache' || p.kind === 'workflow' ? [{ kind: p.kind, id: p.id }] : []))),
      del: () => removePicks(selRef.current.picks),
      removeNow: () => setConfirmKey('bar'),
      restore: () => restore(ghostKeys()),
      dismiss: () => removeGhosts(ghostKeys()),
      start: () => { for (const wf of triangleIds()) run(wf, 'start'); },
      stop: () => { for (const wf of triangleIds()) run(wf, 'stop'); },
    }} />
  );

  const onMove = useCallback((moved: { ref: ItemRef; at: Point }[]) => store.edit((b) => moveItems(b, moved)), [store]);
  const onMoveGhosts = useCallback((moved: { key: string; at: Point }[]) => ghostStore.moveGhosts(moved), [ghostStore]);
  const onRefuse = useCallback((reason: string) => output.log(reason, 'warn'), [output]);
  const onConnect = useCallback((kind: ConnectionKind, a: Id, b: Id, points: LinePoints) => {
    if (kind === 'wire') store.editOrRefuse((s) => addWire(s, a, b, points));
    else if (kind === 'entry') store.editOrRefuse((s) => addEntry(s, a, b, points));
    else store.editOrRefuse((s) => linkCache(s, a, b, points));
  }, [store]);
  /** A picked line's end moved [user, 2026-12-26]: one undo step, the line stays picked, Output says what moved. */
  const onMoveLine = useCallback((line: LineRef, to: { a: Id; b: Id; points: LinePoints }) => {
    const before = store.state();
    store.editOrRefuse((s) => moveLine(s, line, to), 'move');
    const now = store.state();
    if (now === before) return;
    const name = (id: Id) => (now.steps[id] ?? now.workflows[id] ?? now.caches[id])?.name ?? id;
    const [a, b] = endsOfLine(line);
    const was = `${name(a)} → ${name(b)}`;
    output.log(a === to.a && b === to.b ? `Moved: ${was} now uses another point` : `Moved: ${was} is now ${name(to.a)} → ${name(to.b)}`);
    setSelection(withPicks(selRef.current, [line.kind === 'wire' ? { kind: 'wire', from: to.a, to: to.b }
      : line.kind === 'entry' ? { kind: 'entry', workflowId: to.a, stepId: to.b } : { kind: 'cacheLink', workflowId: to.a, cacheId: to.b }]));
  }, [store, output, setSelection]);
  const onDropData = useCallback((raw: string, at: Point) => {
    const d = parseToolboxDrag(raw);
    if (!d || !Number.isFinite(at.x) || !Number.isFinite(at.y)) return;
    const r0 = dropOnBoard(store.state(), d, at, newId);
    if ('refused' in r0) { output.log(r0.refused, 'warn'); return; }
    // a new item dropped on another (a ghost included) slides to the nearest free place, as a dragged one does [user, 2026-11-25]
    const r = (() => {
      const p = r0.pick;
      if (p.kind !== 'workflow' && p.kind !== 'step' && p.kind !== 'cache') return r0;
      const row = (p.kind === 'step' ? r0.state.steps : p.kind === 'cache' ? r0.state.caches : r0.state.workflows)[p.id];
      if (!row?.at) return r0;
      const off = pushAside([rectAt(p.kind, row.at)], occupied(r0.state, ghostStore.ghosts(), new Set([`${p.kind}:${p.id}`]), schemasRef.current));
      if (off.x === 0 && off.y === 0) return r0;
      return { ...r0, state: moveItems(r0.state, [{ ref: { kind: p.kind, id: p.id }, at: { x: row.at.x + off.x, y: row.at.y + off.y } }]) };
    })();
    store.edit(() => r.state);
    if (store.state() !== r.state) return; // refused while saving
    if (r.pick.kind === 'workflow') output.log(`${r.state.workflows[r.pick.id]!.name} created — it is stored only when you push`, 'ok');
    // a drop selects only the new item, so the Inspector is on it at once (it is named next)
    setSelection(withPicks(selRef.current, [r.pick]));
  }, [store, output, setSelection, ghostStore]);

  const unsavedKeys = store.unsaved();
  const marks = useMemo(() => unsavedMarks(store.base(), state, unsavedKeys), [store, state, unsavedKeys]);
  const view = useMemo<BoardView>(() => ({
    workflows: sel.workflows, picks: sel.picks,
    live: (wf) => statusOf(liveState, wf),
    problems: (wf) => store.problems(wf),
    failed: (key) => store.failures().has(key),
    unsaved: (key) => marks.has(key),
    ghosts,
    visible,
  // tick: the problems and failures are read through the store, so a change of theirs is a new view
  }), [sel, liveState, store, tick, marks, ghosts, visible]);

  // the Show menu's rows and counts [spec rule 6]; no board chip [user, 2026-12-14]
  // the rows are made only while the menu is open (a live state change would remake them); the button needs counts
  const rows = useCallback(() => menuRows(state, shown, (wf) => statusOf(liveState, wf) === 'running'), [state, shown, liveState]);
  const counts = useMemo(() => showCounts(state, shown), [state, shown]);
  const showMenu = {
    rows, counts, orphans: orphanCount(state), isDefault: isDefault(shown),
    onWorkflows: (ids: string[], on: boolean) => applyShown(setWorkflows(shownRef.current, ids, on)),
    onCaches: (ids: Id[], on: boolean) => applyShown(setCaches(shownRef.current, ids, on)),
    // an untick that leaves only a deleted schema's ghost ticked turns the mode off [spec rule 3]
    onSchemas: (ids: Id[], on: boolean) => applyShown(on ? setSchemas(shownRef.current, ids, true)
      : dropLoneGhostTicks(setSchemas(shownRef.current, ids, false), store.state())),
    hue: (wf: string) => hueOf(sel, wf) ?? undefined,
  };
  /** A jump to an item on the board (an Inspector chip, the chat's focus) shows it first [spec rule 10]. */
  const center = useCallback((r: ItemRef) => { showPicks([r]); boardCenter.current?.(r); }, [showPicks]);
  const focus = useCallback((workflowId: Id, stepIds?: Id[]) => {
    showPicks([{ kind: 'workflow', id: workflowId }, ...(stepIds ?? []).map((id): Pick => ({ kind: 'step', id }))]);
    boardFocus.current?.(workflowId, stepIds);
  }, [showPicks]);

  // the list behind Push's count [user, 2026-12-13]: made only while open; a line opens its row as a click on it would
  const lines = useCallback(() => changeLines(store.base(), store.state(), store.unsaved()), [store]);
  const onOpenChange = useCallback((l: ChangeLine) => {
    const now = store.state();
    if (l.kind === 'assignment') {
      const wf = l.workflowIds?.find((w) => now.workflows[w]);
      if (l.stepId && now.steps[l.stepId] && wf) {
        // the assignment's tab exists only under a picked workflow: pick it first when it is not
        if (!synced(selRef.current).picks.some((p) => p.kind === 'workflow' && p.id === wf)) setSelection(withPicks(selRef.current, [{ kind: 'workflow', id: wf }]));
        onKeyChip(l.stepId, wf);
        boardCenter.current?.({ kind: 'step', id: l.stepId });
      }
      else if (wf) center({ kind: 'workflow', id: wf });
      return;
    }
    const ref: ItemRef = { kind: l.kind, id: l.id };
    setSelection(withPicks(selRef.current, [ref]));
    center(ref);
  }, [store, onKeyChip, center, setSelection]);

  const processors = useMemo(() => Object.values(state.processors).sort((a, b) => a.name.localeCompare(b.name)), [state.processors]);
  const stateNow = useCallback(() => store.state(), [store]);

  // what the chat's tools act on: the same store, history and picks as the user's own gestures
  const chatCtx = useMemo<ToolContext>(() => ({
    store, api, output, live, session, newId, ghosts: ghostStore,
    processors: () => Object.values(store.state().processors),
    caches: () => Object.values(store.state().caches),
    metricsOn: (processorId) => hasChip(chipStepsRef.current, processorId),
    commands: {
      focus,
      setPicks: (picks) => setSelection(withPicks(selRef.current, picks)),
      picks: () => selRef.current.picks,
      newWorkflowAt: () => freeTriangleSpot(store.state()),
      shown: () => shownRef.current,
      setShown: applyShown,
      reveal: (refs) => showPicks(refs),
      takeRevealed: () => revealed.current.splice(0),
    },
  }), [store, api, output, live, session, ghostStore, setSelection, applyShown, focus]);

  return (
    <LiveStoreProvider value={live}>
      <OutputProvider store={output}>
        <div className="acto">
          <Shell
            brand={<><span className="brand">Act<span>o</span></span>{env && <span className="env-tag">{env.toUpperCase()}</span>}</>}
            sticky={metricsOn && stuck.length > 0
              ? <StickyMetrics ids={stuck} metrics={metrics} nameOf={(id) => state.processors[id]?.name ?? 'unknown processor'}
                  canOpen={(id) => hasChip(chipSteps, id)} onOpen={onStickyOpen} onMove={changeStuck} />
              : null}
            actions={<>
              <ConflictGroup count={store.stale().length} saving={store.saving()}
                onTake={() => { void takeStored(api, store, output); }} onKeep={() => { void keepMine(api, store, output); }} />
              <div className="tb-grp changes" role="group" aria-label="Changes">
                <DiscardButton unsaved={store.unsaved().size} saving={store.saving()} onDiscard={discard} />
                <PullButton saving={store.saving()} onPull={() => { void pullAll(api, store, output, live).then((r) => { if (r === 'clean') output.log('Pulled: a push would go through', 'ok'); else if (r === 'nothing') output.log('Pulled: nothing to push', 'ok'); }); }} />
                <ChangesMenu count={store.unsaved().size} lit={store.unsaved().size > 0 && !store.saving() && !store.saveBlocked() && store.stale().length === 0} lines={lines}
                  workflowName={(id) => (state.workflows[id] ?? store.base().workflows[id])?.name} onOpen={onOpenChange}>
                  <SaveButton unsaved={store.unsaved().size} saving={store.saving()} blocked={store.saveBlocked()} conflicts={store.stale().length} onSave={() => { void saveBoard(api, store, output, ghostStore); }} />
                </ChangesMenu>
              </div>
              {/* the theme it switches to names it, as its words did before [top bar strip, 2026-12-15] */}
              <button type="button" className="tb-ico theme-toggle" onClick={toggleTheme} aria-label={theme === 'dark' ? 'Light' : 'Dark'} title={theme === 'dark' ? 'Light' : 'Dark'}>
                <svg viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true"><path d={theme === 'dark' ? I_SUN : I_MOON} /></svg>
              </button>
            </>}
            storage={storage}
            marks={{ output: outputLines, chat: chatEntries }}
            layers={{ layers, available: metrics.available, onChange: changeLayers }}
            show={showMenu}
            inspectorNote={sel.picks.length > 1 ? `${sel.picks.length} selected`
              : sel.picks[0] ? (pickName(sel.picks[0], state, ghostStore) ?? '') : ''}
            toolbox={<ToolboxPanel processors={processors} storage={storage} />}
            board={!loaded
              ? <div className="board-wait">Loading the board…</div>
              : <Board state={state} view={view} onPick={onPick} onBoxPick={onBoxPick} onMove={onMove} onMoveGhosts={onMoveGhosts} onConnect={onConnect} onMoveLine={onMoveLine} onRefuse={onRefuse} onDropData={onDropData}
                  onKeyChip={onKeyChip} toolbar={toolbar} bar={barView} settled={loaded} focusRef={boardFocus} centerRef={boardCenter} stateNow={stateNow} onViewChange={onViewChange}
                  {...(saved ? { initialView: { x: saved.x, y: saved.y, zoom: saved.zoom } } : {})} />}
            inspector={<InspectorPanel store={store} selection={sel} ghosts={ghostStore} onPicks={onInspectorPicks} onCenter={center} api={api} openRef={inspectorOpen} metrics={inspectorMetrics} />}
            output={<OutputPanel onAsk={askChat} askBlocked={!loaded ? 'The board is still loading' : chatBusy ? 'The chat is busy: answer or stop it first' : null} />}
            revealRef={reveal}
            chat={<ChatHost chat={chat} ctx={chatCtx} ready={loaded} storage={storage} {...(props.aiFetch ? { fetchFn: props.aiFetch } : {})} />}
          />
        </div>
      </OutputProvider>
    </LiveStoreProvider>
  );
}
