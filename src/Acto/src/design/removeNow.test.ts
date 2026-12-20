import { describe, expect, it, vi } from 'vitest';
import type { ActoApi } from '../api/client';
import type { LiveStatus } from '../api/liveStatus';
import { createOutputStore } from '../output/outputStore';
import { board } from './boardFixtures';
import { createBoardStore } from './boardStore';
import { createGhostStore } from './ghosts';
import { deletePicks, heldByBase, removedLine, removeQuestion, type Pick } from '../board/picks';
import { removeNow } from './removeNow';
import type { BoardState } from './board';

vi.mock('../board/loadBoard', () => ({ loadBoard: vi.fn() }));
import { loadBoard } from '../board/loadBoard';
const T2 = '2026-12-17T00:00:00Z';
/** BaseAPI after the remove: the base without the picks, every row the delete updated stamped T2. */
function readBack(base: BoardState, picks: readonly Pick[]): BoardState {
  const after = deletePicks(base, picks);
  const out = structuredClone(after);
  for (const t of ['workflows', 'steps', 'caches', 'assignments', 'schemas'] as const) {
    for (const [id, row] of Object.entries(after[t])) if (JSON.stringify(row) !== JSON.stringify((base[t] as Record<string, unknown>)[id])) (out[t] as Record<string, { updatedAt: string | null }>)[id]!.updatedAt = T2;
  }
  return out;
}

function setup(status: LiveStatus = 'stopped') {
  const output = createOutputStore(null, () => '00:00:00');
  const store = createBoardStore(output, null);
  store.load(board());
  const ghosts = createGhostStore(store);
  vi.mocked(loadBoard).mockReset();
  vi.mocked(loadBoard).mockImplementation(async () => ({ ok: true, value: readBack(board(), (vi.mocked(loadBoard) as unknown as { picks: Pick[] }).picks ?? []) }));
  const api = {
    applyModel: vi.fn(async () => ({ ok: true as const, value: { ok: true, applied: true, results: [], made: {} } })),
    publishDiagram: vi.fn(async () => ({ ok: true as const, value: null })),
  };
  return { output, store, ghosts, api, acto: api as unknown as ActoApi, status: () => status };
}
const texts = (o: ReturnType<typeof createOutputStore>) => o.lines().map((l) => l.text);
const sent = (api: ReturnType<typeof setup>['api']) =>
  ((api.applyModel.mock.calls as unknown as unknown[][])[0]![0] as { op: string; table: string; id: string }[]).map((c) => `${c.op} ${c.table} ${c.id}`);
const rename = (t: ReturnType<typeof setup>, wf: string, name: string) =>
  t.store.edit((b) => ({ ...b, workflows: { ...b.workflows, [wf]: { ...b.workflows[wf]!, name } } }));

describe('removeNow [user, 2026-12-17]: one stage, no ghost, no Push', () => {
  it('sends only the step delete (and the wire into it), takes it off base and board, keeps another unsaved edit, leaves no ghost', async () => {
    const t = setup();
    rename(t, 'hourly', 'hourly-2');
    (vi.mocked(loadBoard) as unknown as { picks?: Pick[] }).picks = [{ kind: 'step', id: 'expand' }];
    expect(await removeNow(t.acto, t.store, t.output, t.ghosts, [{ kind: 'step', id: 'expand' }], t.status)).toBe('removed');
    (vi.mocked(loadBoard) as unknown as { picks?: Pick[] }).picks = undefined;
    expect(sent(t.api)).toEqual(['update steps fetch', 'delete steps expand']);
    expect(t.store.base().steps.expand).toBeUndefined();
    expect(t.store.state().steps.expand).toBeUndefined();
    expect(t.store.base().steps.fetch!.nextStepIds).toEqual([]);
    expect([...t.store.unsaved()]).toEqual(['workflow:hourly']);
    expect(t.store.state().workflows.hourly!.name).toBe('hourly-2');
    expect(t.ghosts.ghosts()).toEqual([]);
    expect(texts(t.output)).toContain('Removed step expand from BaseAPI, with its wire');
    // no undo brings it back
    t.store.undo();
    expect(t.store.state().steps.expand).toBeUndefined();
    expect(t.store.saving()).toBe(false);
  });

  it('an item with an unsaved edit of its own is removed all the same', async () => {
    const t = setup();
    t.store.edit((b) => ({ ...b, steps: { ...b.steps, lonely: { ...b.steps.lonely!, name: 'lonely-2' } } }));
    expect(await removeNow(t.acto, t.store, t.output, t.ghosts, [{ kind: 'step', id: 'lonely' }], t.status)).toBe('removed');
    expect(sent(t.api)).toEqual(['delete steps lonely']);
    expect(t.store.state().steps.lonely).toBeUndefined();
    expect(t.store.unsaved().size).toBe(0);
    expect(t.ghosts.ghosts()).toEqual([]);
  });

  it('a BaseAPI refusal changes nothing and says why in red', async () => {
    const t = setup();
    const before = t.store.state();
    t.api.applyModel.mockResolvedValue({ ok: true, value: { ok: false, applied: false, made: {},
      results: [{ index: 0, op: 'delete', table: 'steps', id: 'lonely', ok: false, status: 409, problem: { title: 'Conflict', detail: 'the step is in a running workflow' } }] } } as never);
    expect(await removeNow(t.acto, t.store, t.output, t.ghosts, [{ kind: 'step', id: 'lonely' }], t.status)).toBe('refused');
    expect(t.store.state()).toBe(before);
    expect(t.store.base().steps.lonely).toBeDefined();
    expect(t.output.lines().some((l) => l.level === 'error' && l.text.startsWith('Remove refused'))).toBe(true);
    expect(t.ghosts.ghosts()).toEqual([]);
  });

  it('a running workflow is refused before anything is sent', async () => {
    const t = setup('running');
    expect(await removeNow(t.acto, t.store, t.output, t.ghosts, [{ kind: 'workflow', id: 'daily' }], t.status)).toBe('refused');
    expect(t.api.applyModel).not.toHaveBeenCalled();
    expect(texts(t.output)).toContain('daily is running — stop it first');
  });

  it('a workflow goes with the assignments only it links, its entry arrows and cache lines; its diagram is not published', async () => {
    const t = setup();
    expect(await removeNow(t.acto, t.store, t.output, t.ghosts, [{ kind: 'workflow', id: 'daily' }], t.status)).toBe('removed');
    expect(sent(t.api)).toContain('delete workflows daily');
    expect(sent(t.api)).toContain('delete assignments a-daily-fetch');
    expect(t.store.state().workflows.daily).toBeUndefined();
    expect(t.api.publishDiagram).not.toHaveBeenCalled();
  });

  it('a wire removed republishes the diagram of every workflow it changed', async () => {
    const t = setup();
    expect(await removeNow(t.acto, t.store, t.output, t.ghosts, [{ kind: 'wire', from: 'fetch', to: 'expand' }], t.status)).toBe('removed');
    expect(sent(t.api)).toEqual(['update steps fetch']);
    expect(t.api.publishDiagram.mock.calls.map((c) => (c as unknown[])[0]).sort()).toEqual(['daily', 'hourly']);
  });

  it('takes BaseAPI\'s new stamp of every row the remove updated, keeping the unsaved edit on it, so the next Push is not stale', async () => {
    const t = setup();
    rename(t, 'daily', 'daily-2');
    const picks: Pick[] = [{ kind: 'entry', workflowId: 'daily', stepId: 'fetch' }];
    (vi.mocked(loadBoard) as unknown as { picks: Pick[] }).picks = picks;
    expect(await removeNow(t.acto, t.store, t.output, t.ghosts, picks, t.status)).toBe('removed');
    expect(sent(t.api)).toEqual(['update workflows daily']);
    expect(t.store.base().workflows.daily).toMatchObject({ updatedAt: T2, entryStepIds: [], name: 'daily' });
    expect(t.store.state().workflows.daily).toMatchObject({ updatedAt: T2, entryStepIds: [], name: 'daily-2' });
    expect([...t.store.unsaved()]).toEqual(['workflow:daily']);
    t.store.undo();
    expect(t.store.state().workflows.daily).toMatchObject({ updatedAt: T2, entryStepIds: [], name: 'daily' });
    (vi.mocked(loadBoard) as unknown as { picks?: Pick[] }).picks = undefined;
  });

  it('refused while a Push runs', async () => {
    const t = setup();
    t.store.setSaving(true);
    expect(await removeNow(t.acto, t.store, t.output, t.ghosts, [{ kind: 'step', id: 'lonely' }], t.status)).toBe('refused');
    expect(t.api.applyModel).not.toHaveBeenCalled();
  });
});

describe('removeQuestion and removedLine', () => {
  const b = board();
  it('names the kind and the item and what goes with it', () => {
    expect(removeQuestion([{ kind: 'step', id: 'fetch' }], b))
      .toBe('Remove step fetch-orders from BaseAPI now? Its wire, 2 entry arrows and 2 payloads go too. This cannot be undone.');
    expect(removeQuestion([{ kind: 'step', id: 'lonely' }], b)).toBe('Remove step lonely from BaseAPI now? This cannot be undone.');
    expect(removeQuestion([{ kind: 'cache', id: 'c1' }], b)).toBe('Remove cache c1 from BaseAPI now? Its cache line goes too. This cannot be undone.');
    expect(removeQuestion([{ kind: 'workflow', id: 'daily' }], b))
      .toBe('Remove workflow daily from BaseAPI now? Its payload goes too. This cannot be undone.');
    expect(removeQuestion([{ kind: 'wire', from: 'fetch', to: 'expand' }], b)).toBe('Remove the wire fetch-orders → expand from BaseAPI now? This cannot be undone.');
    expect(removeQuestion([{ kind: 'entry', workflowId: 'daily', stepId: 'fetch' }], b)).toBe('Remove the entry arrow daily → fetch-orders from BaseAPI now? This cannot be undone.');
    expect(removeQuestion([{ kind: 'cacheLink', workflowId: 'daily', cacheId: 'c1' }], b)).toBe('Remove the cache line daily ⇢ c1 from BaseAPI now? This cannot be undone.');
    expect(removeQuestion([{ kind: 'step', id: 'lonely' }, { kind: 'cache', id: 'c1' }], b))
      .toBe('Remove these 2 items from BaseAPI now (step lonely, cache c1)? What goes with them goes too. This cannot be undone.');
  });
  it('several picks: names the first 3, then counts the rest, so the selection bar stays on the board [user, 2026-12-20]', () => {
    const three: Pick[] = [{ kind: 'step', id: 'lonely' }, { kind: 'cache', id: 'c1' }, { kind: 'step', id: 'fetch' }];
    expect(removeQuestion(three, b))
      .toBe('Remove these 3 items from BaseAPI now (step lonely, cache c1, step fetch-orders)? What goes with them goes too. This cannot be undone.');
    expect(removeQuestion([...three, { kind: 'step', id: 'expand' }], b))
      .toBe('Remove these 4 items from BaseAPI now (step lonely, cache c1, step fetch-orders and 1 more)? What goes with them goes too. This cannot be undone.');
    expect(removeQuestion([...three, { kind: 'step', id: 'expand' }, { kind: 'workflow', id: 'daily' }], b))
      .toBe('Remove these 5 items from BaseAPI now (step lonely, cache c1, step fetch-orders and 2 more)? What goes with them goes too. This cannot be undone.');
  });
  it('the Output line after it', () => {
    expect(removedLine([{ kind: 'step', id: 'fetch' }], b)).toBe('Removed step fetch-orders from BaseAPI, with its wire, 2 entry arrows and 2 payloads');
    expect(removedLine([{ kind: 'step', id: 'lonely' }, { kind: 'cache', id: 'c1' }], b)).toBe('Removed step lonely, cache c1 from BaseAPI');
  });
  it('heldByBase: only what BaseAPI holds can be removed', () => {
    expect(heldByBase({ kind: 'step', id: 'fetch' }, b)).toBe(true);
    expect(heldByBase({ kind: 'step', id: 'new' }, b)).toBe(false);
    expect(heldByBase({ kind: 'ghost', key: 'step:x' }, b)).toBe(false);
    expect(heldByBase({ kind: 'processor', id: 'p1' }, b)).toBe(false);
  });
});
