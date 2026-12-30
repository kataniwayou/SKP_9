import { describe, expect, it } from 'vitest';
import type { BoardState, Edit } from './board';
import { board, scheduledBoard } from './boardFixtures';
import { createBoardStore } from './boardStore';
import { moveLine } from './edits';
import { createGhostStore } from './ghosts';
import { droppedConnection, lineMove } from '../board/connect';
import { clearOfKnobs } from '../board/edges/MovingLine';
import { createOutputStore } from '../output/outputStore';

const ok = (e: Edit): BoardState => { if ('refused' in e) throw new Error(e.refused); return e.state; };
const wire = { kind: 'wire', from: 'fetch', to: 'expand' } as const;

describe('moveLine', () => {
  it('a wire goes to another step', () => {
    const s = ok(moveLine(board(), wire, { a: 'fetch', b: 'lonely', points: { from: 0, to: 3 } }));
    expect(s.steps.fetch!.nextStepIds).toEqual(['lonely']);
    expect(s.steps.fetch!.points?.lonely).toEqual({ from: 0, to: 3 });
  });
  it('to another side of the same step only the points change', () => {
    const s = ok(moveLine(board(), wire, { a: 'fetch', b: 'expand', points: { from: 0, to: 1 } }));
    expect(s.steps.fetch!.nextStepIds).toEqual(['expand']);
    expect(s.steps.fetch!.points?.expand).toEqual({ from: 0, to: 1 });
  });
  it('back where it was (its classic points) changes nothing', () => {
    const b = board();
    expect(ok(moveLine(b, wire, { a: 'fetch', b: 'expand', points: { from: 0, to: 2 } }))).toBe(b);
  });
  it('refuses a step it already leads to, an output point and its own start point', () => {
    const b = ok(moveLine(board(), wire, { a: 'fetch', b: 'expand', points: { from: 0, to: 1 } }));
    b.steps.fetch = { ...b.steps.fetch!, nextStepIds: ['expand', 'lonely'] };
    expect(moveLine(b, wire, { a: 'fetch', b: 'lonely', points: { from: 0, to: 3 } })).toEqual({ refused: 'That wire already exists' });
    b.steps.fetch = { ...b.steps.fetch!, nextStepIds: ['expand'] };
    b.steps.lonely = { ...b.steps.lonely!, nextStepIds: ['expand'] };
    expect(moveLine(b, wire, { a: 'fetch', b: 'lonely', points: { from: 0, to: 0 } })).toMatchObject({ refused: expect.stringContaining('is an output') });
    expect(moveLine(b, wire, { a: 'fetch', b: 'fetch', points: { from: 0, to: 0 } })).toMatchObject({ refused: expect.stringContaining('one point cannot be both') });
  });
  it('an entry line takes its cron along', () => {
    const w = ok(moveLine(scheduledBoard('*/5 * * * * *'), { kind: 'entry', wf: 'daily', step: 'fetch' }, { a: 'daily', b: 'lonely', points: { from: 0, to: 2 } })).workflows.daily!;
    expect(w.entryStepIds).toEqual(['lonely']);
    expect(w.entryCrons).toEqual({ lonely: '*/5 * * * * *' });
  });
  it('a cache line goes to another workflow', () => {
    const s = ok(moveLine(board(), { kind: 'cache', wf: 'daily', cache: 'c1' }, { a: 'hourly', b: 'c1', points: { from: 3, to: 3 } }));
    expect(s.workflows.daily!.cacheIds).toEqual([]);
    expect(s.workflows.hourly!.cacheIds).toEqual(['c1']);
    expect(s.workflows.hourly!.cachePoints?.c1).toEqual({ from: 3, to: 3 });
  });
  // the start comes off too [user, 2026-12-30: "symmetric for both sides, same as cache"]
  it("a wire's start goes to another step, or to another side of its own", () => {
    const s = ok(moveLine(board(), wire, { a: 'lonely', b: 'expand', points: { from: 1, to: 2 } }));
    expect(s.steps.fetch!.nextStepIds).toEqual([]);
    expect(s.steps.lonely!.nextStepIds).toEqual(['expand']);
    expect(s.steps.lonely!.points?.expand).toEqual({ from: 1, to: 2 });
    const own = ok(moveLine(board(), wire, { a: 'fetch', b: 'expand', points: { from: 1, to: 2 } }));
    expect(own.steps.fetch!.nextStepIds).toEqual(['expand']);
    expect(own.steps.fetch!.points?.expand).toEqual({ from: 1, to: 2 });
  });
  it("refuses a wire's start on an input point, and on a step that already leads there", () => {
    const b = board();
    b.steps.expand = { ...b.steps.expand!, nextStepIds: ['lonely'], points: { lonely: { from: 0, to: 3 } } };
    expect(moveLine(b, wire, { a: 'lonely', b: 'expand', points: { from: 3, to: 2 } })).toMatchObject({ refused: expect.stringContaining('is an input') });
    b.steps.lonely = { ...b.steps.lonely!, nextStepIds: ['expand'] };
    expect(moveLine(b, wire, { a: 'lonely', b: 'expand', points: { from: 0, to: 2 } })).toEqual({ refused: 'That wire already exists' });
  });
  it("an entry line's start goes to another workflow with its cron, and is refused where that one already starts there", () => {
    const b = scheduledBoard('*/5 * * * * *');
    const entry = { kind: 'entry', wf: 'daily', step: 'fetch' } as const;
    const to = { a: 'hourly', b: 'fetch', points: { from: 4, to: 2 } };
    b.workflows.hourly = { ...b.workflows.hourly!, entryStepIds: ['fetch'] };
    expect(moveLine(b, entry, to)).toMatchObject({ refused: expect.stringContaining('already starts at') });
    b.workflows.hourly = { ...b.workflows.hourly!, entryStepIds: [] };
    const s = ok(moveLine(b, entry, to));
    expect(s.workflows.daily).toMatchObject({ entryStepIds: [], entryCrons: {} });
    expect(s.workflows.hourly).toMatchObject({ entryStepIds: ['fetch'], entryCrons: { fetch: '*/5 * * * * *' }, entryPoints: { fetch: { from: 4, to: 2 } } });
  });
});

describe('lineMove', () => {
  const c = (source: string, sourceHandle: string, target: string, targetHandle: string) => ({ source, sourceHandle, target, targetHandle });
  it('reads a cache line dragged by either end', () => {
    const line = { kind: 'cache', wf: 'daily', cache: 'c1' } as const;
    const want = { a: 'hourly', b: 'c1', points: { from: 9, to: 3 } };
    expect(lineMove(c('wf:hourly', 'p9', 'ca:c1', 'p3'), line, board())).toEqual({ to: want });
    expect(lineMove(c('ca:c1', 'p3', 'wf:hourly', 'p9'), line, board())).toEqual({ to: want });
  });
  it('refuses the wrong kind of item, and what moveLine refuses', () => {
    expect(lineMove(c('wf:daily', 'p0', 'ca:c1', 'p3'), { kind: 'entry', wf: 'daily', step: 'fetch' }, board())).toEqual({ refused: 'This line ends at a step.' });
    expect(lineMove(c('st:fetch', 'p0', 'wf:daily', 'p3'), wire, board())).toEqual({ refused: 'This line ends at a step.' });
    expect(lineMove(c('st:fetch', 'p0', 'st:fetch', 'p0'), wire, board())).toMatchObject({ refused: expect.any(String) });
  });
  it('names the kind of item a moving start needs', () => {
    expect(lineMove(c('st:lonely', 'p0', 'st:fetch', 'p2'), { kind: 'entry', wf: 'daily', step: 'fetch' }, board(), 'source')).toEqual({ refused: 'An entry line starts at a workflow.' });
    expect(lineMove(c('wf:daily', 'p0', 'st:expand', 'p2'), wire, board(), 'source')).toEqual({ refused: 'This line starts at a step.' });
  });
  it('a drop keeps the line its way round: what stays is the end while the start moves', () => {
    const stays = { node: 'st:expand', handle: 'p2' }, on = { node: 'st:lonely', handle: 'p0' };
    expect(droppedConnection(stays, on, 'source')).toEqual(c('st:lonely', 'p0', 'st:expand', 'p2'));
    expect(droppedConnection(stays, on, 'target')).toEqual(c('st:expand', 'p2', 'st:lonely', 'p0'));
  });
});

describe('clearOfKnobs', () => {
  const at = (x: number, y: number) => ({ at: { x, y }, dir: { x: -1, y: 0 }, on: { x, y } });
  it('lifts the toolbar off a dot it would cover, by the zoom, and leaves it alone otherwise', () => {
    expect(clearOfKnobs(0, 100, [at(50, 95)], 1)).toBe(79);
    expect(clearOfKnobs(0, 100, [at(50, 95)], 0.5)).toBe(63);
    expect(clearOfKnobs(0, 100, [at(300, 95)], 1)).toBe(100);
    expect(clearOfKnobs(0, 100, [at(50, 140)], 1)).toBe(100);
    expect(clearOfKnobs(0, 100, [at(50, 20)], 1)).toBe(100);
  });
});

describe('a move and the ghosts', () => {
  it('leaves no ghost, through undo and redo; a delete still does', () => {
    const store = createBoardStore(createOutputStore(null, () => '00:00:00'), null);
    store.load(board());
    const ghosts = createGhostStore(store);
    store.editOrRefuse((s) => moveLine(s, wire, { a: 'fetch', b: 'lonely', points: { from: 0, to: 2 } }), 'move');
    expect(store.state().steps.fetch!.nextStepIds).toEqual(['lonely']);
    expect(ghosts.ghosts()).toEqual([]);
    store.undo();
    expect(store.state().steps.fetch!.nextStepIds).toEqual(['expand']);
    expect(ghosts.ghosts()).toEqual([]);
    store.redo();
    expect(ghosts.ghosts()).toEqual([]);
    store.edit((s) => ({ ...s, steps: { ...s.steps, fetch: { ...s.steps.fetch!, nextStepIds: [] } } }));
    expect(ghosts.ghosts().map((g) => g.key)).toEqual(['wire:fetch:lonely']);
  });
});
