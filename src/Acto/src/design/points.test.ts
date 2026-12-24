import { describe, expect, it } from 'vitest';
import { stepDto, workflowDto } from '../api/fixtures';
import { stepRowFromDto, workflowRowFromDto } from '../api/toModel';
import { copyClip, pasteClip } from '../operate/clipboard';
import type { BoardState, Edit } from './board';
import { board } from './boardFixtures';
import { boardChanges, affectedWorkflows } from './changes';
import { changeLines } from './changeLines';
import { addEntry, addWire, deleteSteps, linkCache, removeWires, setLinePoints } from './edits';
import { createGhostStore, restoreGhosts } from './ghosts';
import { createBoardStore } from './boardStore';
import { createOutputStore } from '../output/outputStore';
import { mergeBoards } from './merge';

const stateOf = (e: Edit): BoardState => { if ('refused' in e) throw new Error(e.refused); return e.state; };
const pointed = (): BoardState => setLinePoints(board(), { kind: 'wire', from: 'fetch', to: 'expand' }, { from: 1, to: 3 });

describe('line points', () => {
  it('toModel reads point lists, skipping malformed entries', () => {
    const s = stepRowFromDto(stepDto('fetch', { wirePoints: [{ nextStepId: 'b', from: 7 }, { nextStepId: 'c', from: 1, to: 2 }, { nextStepId: 'd', from: 0 }, { nextStepId: 'e' }, { from: 1 }, { nextStepId: 'f', to: 1.5 }] } as never));
    expect(s.points).toEqual({ c: { from: 1, to: 2 }, d: { from: 0 } });
    const w = workflowRowFromDto(workflowDto({ entryPoints: [{ stepId: 's1', to: 3 }], cachePoints: [{ cacheId: 'c1', from: 11, to: 0 }, { cacheId: 'c2', from: 1, to: 4 }] } as never));
    expect(w.entryPoints).toEqual({ s1: { to: 3 } });
    expect(w.cachePoints).toEqual({ c1: { from: 11, to: 0 } });
  });

  it('changes send the point lists of existing lines only', () => {
    const b = board();
    const base = { ...b, steps: { ...b.steps, fetch: { ...b.steps.fetch!, points: {} } } };
    const cur = pointed();
    const withWire = boardChanges(base, { ...cur, steps: { ...cur.steps, fetch: { ...cur.steps.fetch!, points: { ...cur.steps.fetch!.points, ghost: { from: 2 } } } } });
    expect((withWire[0]!.row as Record<string, unknown>).wirePoints).toEqual([{ nextStepId: 'expand', from: 1, to: 3 }]);
    // wire removed: its points are not sent, the list is empty
    const cut = removeWires(cur, [['fetch', 'expand']]);
    expect((boardChanges(base, cut)[0]!.row as Record<string, unknown>).wirePoints).toEqual([]);
    // a row that never had points sends none
    expect((boardChanges(b, { ...b, steps: { ...b.steps, fetch: { ...b.steps.fetch!, name: 'x' } } })[0]!.row as Record<string, unknown>)).not.toHaveProperty('wirePoints');
    // workflow lists, a missing end as null
    let w = setLinePoints(board(), { kind: 'entry', wf: 'daily', step: 'fetch' }, { to: 5 });
    w = setLinePoints(w, { kind: 'cache', wf: 'daily', cache: 'c1' }, { from: 9, to: 2 });
    const body = boardChanges(board(), w)[0]!.row as Record<string, unknown>;
    expect(body.entryPoints).toEqual([{ stepId: 'fetch', from: null, to: 5 }]);
    expect(body.cachePoints).toEqual([{ cacheId: 'c1', from: 9, to: 2 }]);
    expect(body).not.toHaveProperty('rotation');
  });

  it('moved ends count as layout: only the layout words, and no workflow is affected with ignoreLayout', () => {
    const cur = pointed();
    expect(affectedWorkflows(board(), cur, { ignoreLayout: true })).toEqual([]);
    expect(affectedWorkflows(board(), cur)).not.toEqual([]);
    const line = changeLines(board(), cur).find((l) => l.key === 'step:fetch');
    expect(line?.effect).toBe('layout');
    expect(JSON.stringify(line)).toContain('moved wire ends');
  });

  it('merge keeps their points and my bend', () => {
    const b = board();
    const fetch = (extra: object) => ({ ...b, steps: { ...b.steps, fetch: { ...b.steps.fetch!, ...extra } } });
    const base = fetch({}), mine = fetch({ bends: { expand: { x: 5, y: 0 } } }), theirs = fetch({ points: { expand: { from: 1 } } });
    const m = mergeBoards(base, mine, theirs);
    expect(m.conflicts).toEqual([]);
    expect(m.present.steps.fetch).toMatchObject({ bends: { expand: { x: 5, y: 0 } }, points: { expand: { from: 1 } } });
  });

  it('both sides placing the same wire differently is mine, no conflict', () => {
    const b = board();
    const fetch = (points: Record<string, { from?: number }>) => ({ ...b, steps: { ...b.steps, fetch: { ...b.steps.fetch!, points } } });
    const m = mergeBoards(fetch({}), fetch({ expand: { from: 2 } }), fetch({ expand: { from: 3 } }));
    expect(m.conflicts).toEqual([]);
    expect(m.present.steps.fetch!.points).toEqual({ expand: { from: 2 } });
  });

  it('ghost restore keeps points: a wire deleted then restored has its points on the step row', () => {
    const out = createOutputStore(null, () => '00:00:00');
    const store = createBoardStore(out, null);
    store.load(board());
    const ghosts = createGhostStore(store);
    store.edit(() => pointed());
    store.edit((b) => removeWires(b, [['fetch', 'expand']]));
    expect(store.state().steps.fetch!.points).toEqual({ expand: { from: 1, to: 3 } });
    const after = stateOf(restoreGhosts(store.state(), store.base(), [ghosts.get('wire:fetch:expand')!]));
    expect(after.steps.fetch!.nextStepIds).toContain('expand');
    expect(after.steps.fetch!.points).toEqual({ expand: { from: 1, to: 3 } });
    // a deleted step's wire too
    store.edit((b) => deleteSteps(b, ['expand']));
    expect(ghosts.get('wire:fetch:expand')).toBeDefined();
  });

  it('paste keeps a copied wire\'s points, under the new ids', () => {
    const clip = copyClip(pointed(), [{ kind: 'step', id: 'fetch' }, { kind: 'step', id: 'expand' }])!;
    let n = 0;
    const { state, pasted } = pasteClip(board(), clip, () => `new${++n}`);
    const [f, e] = pasted.map((p) => p.id);
    expect(state.steps[f!]!.nextStepIds).toEqual([e]);
    expect(state.steps[f!]!.points).toEqual({ [e!]: { from: 1, to: 3 } });
  });

  it('paste keeps the points of a workflow\'s entry arrow and cache line to copied items', () => {
    let b = setLinePoints(board(), { kind: 'entry', wf: 'daily', step: 'fetch' }, { to: 6 });
    b = setLinePoints(b, { kind: 'cache', wf: 'daily', cache: 'c1' }, { from: 4 });
    const clip = copyClip(b, [{ kind: 'workflow', id: 'daily' }, { kind: 'step', id: 'fetch' }, { kind: 'cache', id: 'c1' }])!;
    let n = 0;
    const { state, pasted } = pasteClip(b, clip, () => `new${++n}`);
    const w = state.workflows[pasted.find((p) => p.kind === 'workflow')!.id]!;
    expect(w.entryPoints).toEqual({ [pasted.find((p) => p.kind === 'step')!.id]: { to: 6 } });
    expect(w.cachePoints).toEqual({ [pasted.find((p) => p.kind === 'cache')!.id]: { from: 4 } });
  });

  it('addWire stores the points it is given; a redrawn wire takes the new points', () => {
    const b = board();
    const first = stateOf(addWire(b, 'fetch', 'lonely', { from: 2, to: 0 }));
    expect(first.steps.fetch!.points).toEqual({ lonely: { from: 2, to: 0 } });
    const cut = removeWires(first, [['fetch', 'lonely']]);
    expect(cut.steps.fetch!.points).toEqual({ lonely: { from: 2, to: 0 } }); // outlives the wire in the draft
    expect(stateOf(addWire(cut, 'fetch', 'lonely', { from: 1 })).steps.fetch!.points).toEqual({ lonely: { from: 1 } });
    expect(stateOf(addWire(cut, 'fetch', 'lonely')).steps.fetch!.points).toEqual({});
  });

  it('addEntry and linkCache store the points given and clear stale ones', () => {
    const b = board();
    const e = stateOf(addEntry(b, 'hourly', 'expand', { to: 3 }));
    expect(e.workflows.hourly!.entryPoints).toEqual({ expand: { to: 3 } });
    const l = stateOf(linkCache(b, 'hourly', 'c1', { from: 8 }));
    expect(l.workflows.hourly!.cachePoints).toEqual({ c1: { from: 8 } });
  });

  it('setLinePoints with no end clears the entry; a line that does not exist changes nothing', () => {
    const b = pointed();
    expect(setLinePoints(b, { kind: 'wire', from: 'fetch', to: 'expand' }, {}).steps.fetch!.points).toEqual({});
    expect(setLinePoints(b, { kind: 'wire', from: 'fetch', to: 'lonely' }, { from: 1 })).toBe(b);
    expect(setLinePoints(b, { kind: 'entry', wf: 'daily', step: 'lonely' }, { from: 1 })).toBe(b);
  });
});
