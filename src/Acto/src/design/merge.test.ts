import { describe, expect, it } from 'vitest';
import { board } from './boardFixtures';
import { mergeBoards, mergeRow } from './merge';

/** The git pattern [user, 2026-12-01]: base = ancestor, mine = the board, theirs = BaseAPI now. */
describe('mergeRow: field by field', () => {
  const b = { id: 'x', name: 'a', description: 'd', at: null, updatedAt: 't1' };
  it('a field only I changed is mine; only they changed, theirs; both the same, that value', () => {
    const r = mergeRow(b, { ...b, name: 'mine' }, { ...b, description: 'theirs', updatedAt: 't2' });
    expect(r).toEqual({ row: { id: 'x', name: 'mine', description: 'theirs', at: null, updatedAt: 't2' }, conflicts: [] });
    expect(mergeRow(b, { ...b, name: 'same' }, { ...b, name: 'same' }).conflicts).toEqual([]);
  });
  it('both changed one field differently: a conflict, mine on the board meanwhile', () => {
    const r = mergeRow(b, { ...b, name: 'mine' }, { ...b, name: 'theirs' });
    expect(r.row.name).toBe('mine');
    expect(r.conflicts).toEqual([{ field: 'name', mine: 'mine', theirs: 'theirs' }]);
  });
  it('layout is last write wins: both moved it, mine, no conflict', () => {
    const r = mergeRow(b, { ...b, at: { x: 1, y: 1 } }, { ...b, at: { x: 9, y: 9 } });
    expect(r).toMatchObject({ row: { at: { x: 1, y: 1 } }, conflicts: [] });
  });
  it('id lists merge as sets: theirs, plus my adds, minus my removals', () => {
    const base = { id: 's', nextStepIds: ['a', 'b'] };
    const r = mergeRow(base, { id: 's', nextStepIds: ['b', 'c'] }, { id: 's', nextStepIds: ['a', 'b', 'd'] });
    expect(r).toEqual({ row: { id: 's', nextStepIds: ['b', 'd', 'c'] }, conflicts: [] });
  });
  it('maps merge per key; one key changed both ways is a conflict named by key', () => {
    const base = { id: 'w', entryCrons: { s1: '* * * * *', s2: '0 * * * *' } };
    const r = mergeRow(base, { id: 'w', entryCrons: { s1: 'mine', s2: '0 * * * *' } }, { id: 'w', entryCrons: { s1: 'theirs', s2: '0 * * * *', s3: 'new' } });
    expect(r.row.entryCrons).toEqual({ s1: 'mine', s2: '0 * * * *', s3: 'new' });
    expect(r.conflicts).toEqual([{ field: 'entryCrons.s1', mine: 'mine', theirs: 'theirs' }]);
  });
  it('item edits are mine; item count and stamps theirs, never a conflict', () => {
    const base = { id: 'c', itemCount: 1, itemEdits: { set: {}, removed: [] }, updatedAt: 't1' };
    const r = mergeRow(base, { ...base, itemEdits: { set: { k: 'v' }, removed: [] } }, { ...base, itemCount: 5, updatedAt: 't2' });
    expect(r).toEqual({ row: { id: 'c', itemCount: 5, itemEdits: { set: { k: 'v' }, removed: [] }, updatedAt: 't2' }, conflicts: [] });
  });
  it('a value taken from theirs comes with the board placement of it', () => {
    const r = mergeRow({ ...b }, { ...b }, { ...b }, { ...b, at: { x: 5, y: 5 } });
    expect(r.row.at).toEqual({ x: 5, y: 5 });
  });
});

describe('mergeBoards: rows', () => {
  it('the analyst example: a processor config schema changed elsewhere, my edit elsewhere in the board: both, no conflict', () => {
    const base = board();
    const mine = board(); mine.steps.fetch = { ...mine.steps.fetch!, name: 'fetch-2' }; mine.processors.p1 = { ...mine.processors.p1!, at: { x: 1, y: 2 } };
    const theirs = board(); theirs.processors.p1 = { ...theirs.processors.p1!, configSchemaId: 'cfg-v3', updatedAt: 't2' };
    const m = mergeBoards(base, mine, theirs);
    expect(m.conflicts).toEqual([]);
    expect(m.present.processors.p1).toMatchObject({ configSchemaId: 'cfg-v3', at: { x: 1, y: 2 } });
    expect(m.base.processors.p1!.updatedAt).toBe('t2');
    expect(m.present.steps.fetch!.name).toBe('fetch-2');
    expect(m.fromElsewhere).toBe(1);
  });
  it('created elsewhere appears; created here stays; deleted elsewhere and untouched here goes', () => {
    const base = board(), mine = board(), theirs = board();
    theirs.steps.new1 = { ...theirs.steps.lonely!, id: 'new1', name: 'new1' };
    mine.steps.mine1 = { ...mine.steps.lonely!, id: 'mine1', name: 'mine1', updatedAt: null };
    delete theirs.steps.lonely;
    const m = mergeBoards(base, mine, theirs);
    expect(Object.keys(m.present.steps).sort()).toEqual(['expand', 'fetch', 'mine1', 'new1']);
    expect(m.base.steps.lonely).toBeUndefined();
    expect(m.conflicts).toEqual([]);
  });
  it('deleted elsewhere but changed here: a conflict (gone), mine kept on the board', () => {
    const base = board(), mine = board(), theirs = board();
    mine.steps.lonely = { ...mine.steps.lonely!, name: 'edited' };
    delete theirs.steps.lonely;
    const m = mergeBoards(base, mine, theirs);
    expect(m.conflicts).toEqual([{ table: 'steps', id: 'lonely', why: 'gone', fields: [] }]);
    expect(m.present.steps.lonely!.name).toBe('edited');
  });
});
