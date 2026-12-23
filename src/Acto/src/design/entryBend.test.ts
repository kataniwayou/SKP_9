import { describe, expect, it } from 'vitest';
import { board } from './boardFixtures';
import { boardChanges } from './changes';
import { addEntry, bendEntry, removeEntries, rotateItems } from './edits';
import { diagramSvg } from './diagramSvg';
import { changeLines } from './changeLines';
import { workflowRowFromDto } from '../api/toModel';
import type { WorkflowReadDto } from '../api/types';

// entry arrows bend [user, 2026-12-23: "the not scheduled wire not response to drag"], as cache lines do
const parse = (svg: string) => new DOMParser().parseFromString(svg, 'image/svg+xml');

describe('entry arrow bends', () => {
  it('bendEntry bends one arrow, null straightens it, and an arrow the workflow does not have is left alone', () => {
    const b = board();
    const bent = bendEntry(b, 'daily', 'fetch', { x: 30, y: -40 });
    expect(bent.workflows.daily!.entryBends).toEqual({ fetch: { x: 30, y: -40 } });
    expect(bendEntry(bent, 'daily', 'fetch', null).workflows.daily!.entryBends).toEqual({});
    expect(bendEntry(b, 'daily', 'expand', { x: 1, y: 1 })).toBe(b);
  });
  it('a removed arrow keeps its bend in the draft (a ghost restores it); one drawn anew starts straight', () => {
    const bent = bendEntry(board(), 'daily', 'fetch', { x: 5, y: 6 });
    const cut = removeEntries(bent, [['daily', 'fetch']]);
    expect(cut.workflows.daily!.entryBends).toEqual({ fetch: { x: 5, y: 6 } });
    const again = addEntry(cut, 'daily', 'fetch');
    expect('state' in again && again.state.workflows.daily!.entryBends).toEqual({});
  });
  it('turning the triangle or the entry step straightens the arrow', () => {
    const bent = bendEntry(board(), 'daily', 'fetch', { x: 5, y: 6 });
    expect(rotateItems(bent, [{ kind: 'workflow', id: 'daily' }]).workflows.daily!.entryBends).toEqual({});
    expect(rotateItems(bent, [{ kind: 'step', id: 'fetch' }]).workflows.daily!.entryBends).toEqual({});
    expect(rotateItems(bent, [{ kind: 'step', id: 'expand' }]).workflows.daily!.entryBends).toEqual({ fetch: { x: 5, y: 6 } });
  });
  it('the save body carries the bends of exactly its entry arrows; a workflow that never had bends sends none; it is layout', () => {
    const b = board();
    const base = { ...b, workflows: { ...b.workflows, daily: { ...b.workflows.daily!, entryBends: {} } } };
    const cur = bendEntry(base, 'daily', 'fetch', { x: -60, y: 25 });
    const cs = boardChanges(base, cur);
    expect(cs).toHaveLength(1);
    expect((cs[0]!.row as Record<string, unknown>).entryBends).toEqual([{ stepId: 'fetch', x: -60, y: 25 }]);
    const cut = removeEntries(cur, [['daily', 'fetch']]);
    expect((boardChanges(base, cut)[0]!.row as Record<string, unknown>).entryBends).toEqual([]);
    const renamed = { ...b, workflows: { ...b.workflows, daily: { ...b.workflows.daily!, name: 'renamed' } } };
    expect('entryBends' in (boardChanges(b, renamed)[0]!.row as Record<string, unknown>)).toBe(false);
    expect(JSON.stringify(changeLines(base, cur))).toMatch(/entry arrow bends/);
  });
  it('a read row gives its bends by entry step and skips a malformed one', () => {
    const row = workflowRowFromDto({ id: 'w', name: 'w', version: '1', entryStepIds: ['s'], entryBends: [{ stepId: 's', x: 1, y: 2 }, { stepId: 't' }] } as WorkflowReadDto);
    expect(row.entryBends).toEqual({ s: { x: 1, y: 2 } });
  });
  it('the Kibana picture draws a bent entry arrow bent (two halves) and grows to hold it', () => {
    const plain = parse(diagramSvg(board(), 'daily'));
    const doc = parse(diagramSvg(bendEntry(board(), 'daily', 'fetch', { x: 0, y: 900 }), 'daily'));
    const d = doc.querySelector('path[data-part="entry"]')!.getAttribute('d')!;
    expect(d.match(/ C /g)).toHaveLength(2);
    const h = (x: Document) => Number(x.documentElement.getAttribute('viewBox')!.split(' ')[3]);
    expect(h(doc)).toBeGreaterThan(h(plain) + 300);
  });
});
