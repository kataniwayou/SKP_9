import { describe, expect, it } from 'vitest';
import { deepEqual, reachOf, type BoardState } from './board';
import { board } from './boardFixtures';
import {
  addCache, addEntry, addStep, addWire, addWorkflow, bendCacheLine, bendWire, deleteCaches, deleteSteps, linkCache, moveItems,
  removeCacheItem, removeEntries, removeWires, setCacheField, setCacheItem, setSlotSchema, setEntryCron, setStepField, setWorkflowField, unlinkCaches,
} from './edits';

describe('edits', () => {
  it('bendWire bends one wire, null straightens it, and a wire the step does not have is left alone', () => {
    const bent = bendWire(board(), 'fetch', 'expand', { x: 30, y: -40 });
    expect(bent.steps.fetch!.bends).toEqual({ expand: { x: 30, y: -40 } });
    expect(bendWire(bent, 'fetch', 'expand', null).steps.fetch!.bends).toEqual({});
    expect(bendWire(board(), 'fetch', 'lonely', { x: 1, y: 1 })).toEqual(board());
  });
  it('a bend outlives its wire in the draft (a restored ghost gets it back), but a wire drawn anew starts straight', () => {
    const bent = bendWire(board(), 'fetch', 'expand', { x: 30, y: -40 });
    const cut = removeWires(bent, [['fetch', 'expand']]);
    expect(cut.steps.fetch!.bends).toEqual({ expand: { x: 30, y: -40 } });
    const redrawn = (addWire(cut, 'fetch', 'expand') as { state: BoardState }).state;
    expect(redrawn.steps.fetch!.bends).toEqual({});
  });
  it('bendCacheLine bends one cache line, null straightens it, and a cache the workflow does not use is left alone', () => {
    const bent = bendCacheLine(board(), 'daily', 'c1', { x: -60, y: 25 });
    expect(bent.workflows.daily!.cacheBends).toEqual({ c1: { x: -60, y: 25 } });
    expect(bendCacheLine(bent, 'daily', 'c1', null).workflows.daily!.cacheBends).toEqual({});
    expect(bendCacheLine(board(), 'hourly', 'c1', { x: 1, y: 1 })).toEqual(board());
  });
  it('a cache-line bend outlives its line in the draft (a restored ghost gets it back), but a line linked anew starts straight', () => {
    const bent = bendCacheLine(board(), 'daily', 'c1', { x: -60, y: 25 });
    const cut = unlinkCaches(bent, [['daily', 'c1']]);
    expect(cut.workflows.daily!.cacheBends).toEqual({ c1: { x: -60, y: 25 } });
    const relinked = (linkCache(cut, 'daily', 'c1') as { state: BoardState }).state;
    expect(relinked.workflows.daily!.cacheBends).toEqual({});
  });
  it('setCacheItem refuses a key with a colon, an empty key and an over-long value', () => {
    expect(setCacheItem(board(), 'c1', 'a:b', 'v')).toEqual({ refused: "Key must not contain ':'" });
    expect(setCacheItem(board(), 'c1', '', 'v')).toEqual({ refused: 'Key is empty' });
    expect('refused' in setCacheItem(board(), 'c1', 'k', 'x'.repeat(1_048_577))).toBe(true);
  });
  it('setCacheItem un-removes the key; removeCacheItem of a stored key leaves set', () => {
    const b = removeCacheItem(board(), 'c1', 'k', true);
    expect(b.caches.c1!.itemEdits).toEqual({ set: {}, removed: ['k'] });
    const s = setCacheItem(b, 'c1', 'k', 'v') as { state: BoardState };
    expect(s.state.caches.c1!.itemEdits).toEqual({ set: { k: 'v' }, removed: [] });
    expect(removeCacheItem(s.state, 'c1', 'k', true).caches.c1!.itemEdits).toEqual({ set: {}, removed: ['k'] });
  });
  it('moveItems moves a schema and a processor', () => {
    const b = board();
    const withS: BoardState = { ...b, schemas: { s1: { id: 's1', name: 's', version: '1', description: null, definition: '{}', audit: b.processors.p1!.audit, at: null, updatedAt: null } } };
    const r = moveItems(withS, [{ ref: { kind: 'schema', id: 's1' }, at: { x: 5, y: 6 } }, { ref: { kind: 'processor', id: 'p1' }, at: { x: 7, y: 8 } }]);
    expect(r.schemas.s1!.at).toEqual({ x: 5, y: 6 });
    expect(r.processors.p1!.at).toEqual({ x: 7, y: 8 });
    expect(withS.schemas.s1!.at).toBeNull();
  });
  it('a re-edited unsaved schema copy keeps its place', () => {
    const copy = { id: 'x', name: 'in', version: '1.0.0', description: null, definition: '{}' };
    const s = setSlotSchema(board(), 'p1', 'input', copy, () => 's1');
    const placed = moveItems(s, [{ ref: { kind: 'schema', id: 's1' }, at: { x: 10, y: 20 } }]);
    const t = setSlotSchema(placed, 'p1', 'input', { ...copy, name: 'in2' }, () => 's2');
    expect(t.schemas.s1!.name).toBe('in2');
    expect(t.schemas.s1!.at).toEqual({ x: 10, y: 20 });
  });
  it('adds a wire once; the same wire again is refused', () => {
    const r = addWire(board(), 'fetch', 'lonely');
    expect('state' in r && r.state.steps.fetch.nextStepIds).toEqual(['expand', 'lonely']);
    expect(addWire(board(), 'fetch', 'expand')).toEqual({ refused: 'That wire already exists' });
  });
  it('allows a wire from a step to itself', () => {
    expect('state' in addWire(board(), 'fetch', 'fetch')).toBe(true);
  });
  it('addWire and addEntry refuse a line that breaks a point role [user, 2026-12-24]', () => {
    // fetch: left (2) is an input (entry arrows), right (0) an output (wire to expand)
    expect(addWire(board(), 'fetch', 'lonely', { from: 2 })).toEqual({ refused: 'Step "fetch-orders": its left point is an input; a line cannot leave from it.' });
    expect(addWire(board(), 'lonely', 'fetch', { to: 0 })).toEqual({ refused: 'Step "fetch-orders": its right point is an output; a line cannot come into it.' });
    expect(addWire(board(), 'lonely', 'lonely', { from: 1, to: 1 })).toEqual({ refused: 'Step "lonely": one point cannot be both an input and an output.' });
    expect('state' in addWire(board(), 'lonely', 'lonely', { from: 1, to: 3 })).toBe(true);
    expect(addEntry(board(), 'daily', 'expand', { to: 0 })).toEqual({ state: expect.anything() });
    const w = addWire(board(), 'expand', 'lonely');
    if (!('state' in w)) throw new Error('refused');
    expect(addEntry(w.state, 'daily', 'expand', { to: 0 })).toEqual({ refused: 'Step "expand": its right point is an output; a line cannot come into it.' });
  });
  it('adds an entry arrow once', () => {
    expect(addEntry(board(), 'daily', 'fetch')).toEqual({ refused: 'daily already starts at fetch-orders' });
    const r = addEntry(board(), 'daily', 'lonely');
    expect('state' in r && r.state.workflows.daily.entryStepIds).toEqual(['fetch', 'lonely']);
  });
  it('links a cache once', () => {
    expect(linkCache(board(), 'daily', 'c1')).toEqual({ refused: 'daily already uses c1' });
    const r = linkCache(board(), 'hourly', 'c1');
    expect('state' in r && r.state.workflows.hourly.cacheIds).toEqual(['c1']);
  });
  it('removes wires, entries and cache links', () => {
    expect(removeWires(board(), [['fetch', 'expand']]).steps.fetch.nextStepIds).toEqual([]);
    expect(removeEntries(board(), [['daily', 'fetch']]).workflows.daily.entryStepIds).toEqual([]);
    expect(unlinkCaches(board(), [['daily', 'c1']]).workflows.daily.cacheIds).toEqual([]);
  });
  it('deleting a step removes its wires, the entry arrows into it and every payload on it', () => {
    const s = deleteSteps(board(), ['fetch']);
    expect(s.steps.fetch).toBeUndefined();
    expect(s.workflows.daily.entryStepIds).toEqual([]);
    expect(Object.values(s.assignments).some((a) => a.stepId === 'fetch')).toBe(false);
    expect(s.workflows.daily.assignmentIds.every((id) => s.assignments[id])).toBe(true);
    expect(s.workflows.hourly.assignmentIds).toEqual([]);
    const t = deleteSteps(board(), ['expand']);
    expect(t.steps.fetch.nextStepIds).toEqual([]);
  });
  it('deleting a cache unlinks it from every workflow', () => {
    const s = deleteCaches(board(), ['c1']);
    expect(s.caches.c1).toBeUndefined();
    expect(s.workflows.daily.cacheIds).toEqual([]);
  });
  it('moving changes only the location, and never mutates the input', () => {
    const b = board();
    const before = structuredClone(b);
    const m = moveItems(b, [
      { ref: { kind: 'step', id: 'fetch' }, at: { x: 9, y: 9 } },
      { ref: { kind: 'workflow', id: 'daily' }, at: { x: 1, y: 1 } },
    ]);
    expect(m.steps.fetch.at).toEqual({ x: 9, y: 9 });
    expect(m.workflows.daily.at).toEqual({ x: 1, y: 1 });
    expect(deepEqual({ ...m.steps.fetch, at: null }, { ...before.steps.fetch, at: null })).toBe(true);
    expect(b).toEqual(before);
  });
  it("new names are Studio's: untitled, untitled-2, …; cache, cache-2, … [user, 2026-11-19]", () => {
    let b = addWorkflow(board(), { x: 0, y: 0 }, 'w1');
    expect(b.workflows.w1.name).toBe('untitled');
    expect(b.workflows.w1.version).toBe('1.0.0');
    b = addWorkflow(b, { x: 0, y: 0 }, 'w2');
    expect(b.workflows.w2.name).toBe('untitled-2');
    b = addCache(b, { x: 0, y: 0 }, 'k1');
    expect(b.caches.k1.name).toBe('cache');
    b = addCache(b, { x: 0, y: 0 }, 'k2');
    expect(b.caches.k2.name).toBe('cache-2');
    expect(b.caches.k1.updatedAt).toBeNull();
  });
  it('a new step takes the processor name, made unique board-wide', () => {
    const p = board().processors.p1;
    let b = addStep(board(), { ...p, name: 'expand' }, { x: 1, y: 2 }, 's9');
    expect(b.steps.s9).toMatchObject({
      name: 'expand-2', entryCondition: 1, nextStepIds: [], updatedAt: null, processorId: 'p1', version: '1.0.0',
    });
    b = addStep(b, { ...p, name: 'expand' }, { x: 1, y: 2 }, 's10');
    expect(b.steps.s10.name).toBe('expand-3');
  });
  it('field setters change one field', () => {
    expect(setWorkflowField(board(), 'daily', 'description', 'x').workflows.daily.description).toBe('x');
    expect(setStepField(board(), 'fetch', 'name', 'x').steps.fetch.name).toBe('x');
    expect(setCacheField(board(), 'c1', 'root', 'z').caches.c1.root).toBe('z');
  });
  it('reachOf follows wires from the entry steps only', () => {
    expect(reachOf(board(), 'daily')).toEqual(new Set(['fetch', 'expand']));
  });

describe('entry crons', () => {
  const cron = '*/10 * * * * *';
  it('setEntryCronSetsAndClears', () => {
    const set = setEntryCron(board(), 'daily', 'fetch', cron);
    expect(set.workflows.daily.entryCrons).toEqual({ fetch: cron });
    expect(setEntryCron(set, 'daily', 'fetch', '  ').workflows.daily.entryCrons).toEqual({});
    expect(setEntryCron(set, 'daily', 'fetch', null).workflows.daily.entryCrons).toEqual({});
  });
  it('keeps the text exactly as typed, spaces included; only an all-blank text clears', () => {
    let s = board();
    for (const n of [...'*/10 * * * * *'].keys()) s = setEntryCron(s, 'daily', 'fetch', cron.slice(0, n + 1));
    expect(s.workflows.daily.entryCrons).toEqual({ fetch: cron });
    expect(setEntryCron(s, 'daily', 'fetch', '*/10 ').workflows.daily.entryCrons).toEqual({ fetch: '*/10 ' });
    expect(setEntryCron(s, 'daily', 'fetch', ' 	 ').workflows.daily.entryCrons).toEqual({});
  });
  it('setting the cron of a step that is not an entry changes nothing', () => {
    const b = board();
    expect(setEntryCron(b, 'daily', 'lonely', cron)).toBe(b);
    expect(setEntryCron(b, 'nope', 'fetch', cron)).toBe(b);
  });
  it('removeEntriesDropsTheCron', () => {
    const set = setEntryCron(board(), 'daily', 'fetch', cron);
    expect(removeEntries(set, [['daily', 'fetch']]).workflows.daily.entryCrons).toEqual({});
  });
  it('deleting a step drops its entry cron', () => {
    const set = setEntryCron(board(), 'daily', 'fetch', cron);
    expect(deleteSteps(set, ['fetch']).workflows.daily.entryCrons).toEqual({});
  });
});
});
