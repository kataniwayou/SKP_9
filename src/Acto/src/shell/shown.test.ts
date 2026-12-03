import { describe, expect, it } from 'vitest';
import { memoryStorage } from '../test/memoryStorage';
import { schemaBoard } from '../design/boardFixtures';
import { DEFAULT_SHOWN, isDefault, readShown, reconcile, setSchemas, setWorkflows, withGroups, writeShown, type Shown } from './shown';

const base = (over: Partial<Shown> = {}): Shown => ({ ...DEFAULT_SHOWN, ...over });
const throwing = { getItem: () => { throw new Error('blocked'); }, setItem: () => { throw new Error('blocked'); }, removeItem: () => { throw new Error('blocked'); } } as unknown as Storage;

describe('shown', () => {
  it('reads the default when nothing is stored, junk is stored, or storage throws', () => {
    expect(readShown(memoryStorage())).toEqual(DEFAULT_SHOWN);
    expect(readShown(null)).toEqual(DEFAULT_SHOWN);
    expect(readShown(throwing)).toEqual(DEFAULT_SHOWN);
    for (const junk of ['not json', '[]', '{"hiddenWorkflows":1}', '{"hiddenWorkflows":[],"shownSchemas":[],"schemaGroupsAll":["bogus"]}',
      '{"hiddenWorkflows":[2],"shownSchemas":[],"schemaGroupsAll":[]}', '{"hiddenWorkflows":[]}']) {
      expect(readShown(memoryStorage({ 'acto.shown': junk }))).toEqual(DEFAULT_SHOWN);
    }
  });

  it('migrates acto.schemas=1 to every schema ticked and removes the old key', () => {
    const st = memoryStorage({ 'acto.schemas': '1' });
    const s = readShown(st);
    expect(s).toEqual({ hiddenWorkflows: [], shownSchemas: [], schemaGroupsAll: ['orphan', 'held', 'wired'] });
    expect(st.getItem('acto.schemas')).toBeNull();
    // kept under the new key at once: a first load that fails cannot lose it
    expect(JSON.parse(st.getItem('acto.shown')!)).toEqual(s);
    expect(readShown(st)).toEqual(s);
    const r = reconcile(s, schemaBoard(), null);
    expect([...r.shownSchemas].sort()).toEqual(['sc', 'sh', 'so', 'sx']);
  });

  it('round-trips through acto.shown', () => {
    const st = memoryStorage();
    const s = base({ hiddenWorkflows: ['w1', 'no-workflow'], shownSchemas: ['sx'], schemaGroupsAll: ['held'] });
    writeShown(st, s);
    expect(readShown(st)).toEqual(s);
    expect(() => writeShown(throwing, s)).not.toThrow();
    expect(() => writeShown(null, s)).not.toThrow();
  });

  it('reconcile drops ids that are gone, keeps no-workflow', () => {
    const b = schemaBoard();
    const s = base({ hiddenWorkflows: ['daily', 'gone', 'no-workflow'], shownSchemas: ['sx', 'gone-schema'] });
    const r = reconcile(s, b, new Set(Object.keys(b.schemas)));
    expect(r.hiddenWorkflows).toEqual(['daily', 'no-workflow']);
    expect(r.shownSchemas).toEqual(['sx']);
  });

  it('a schema arriving in a fully ticked group is ticked; in a partly ticked group it is not', () => {
    const b = schemaBoard();
    // wired: sx, sc. Only sx is ticked => partly; sc is new but wired group not "all".
    const partly = base({ shownSchemas: ['sx'] });
    expect(reconcile(partly, b, new Set(['so', 'sh'])).shownSchemas).toEqual(['sx']);
    // wired fully ticked (sx only before sc arrives)
    const full = base({ shownSchemas: ['sx'], schemaGroupsAll: ['wired'] });
    const r = reconcile(full, b, new Set(['sx', 'so', 'sh']));
    expect([...r.shownSchemas].sort()).toEqual(['sc', 'sx']);
    expect(r.schemaGroupsAll).toEqual(['wired']);
  });

  it('a schema that moves into a fully ticked group keeps its tick state', () => {
    const b = schemaBoard();
    // wired: sx (ticked) and sc (known, unticked, e.g. it just moved here from held): the group is "all" from before.
    const s = base({ shownSchemas: ['sx'], schemaGroupsAll: ['wired'] });
    const r = reconcile(s, b, new Set(Object.keys(b.schemas)));
    expect(r.shownSchemas).toEqual(['sx']);
    expect(r.schemaGroupsAll).toEqual([]);
  });

  it('reconcile returns the same object when nothing changes', () => {
    const b = schemaBoard();
    const s = reconcile(base({ shownSchemas: ['sx', 'sc'] }), b, new Set(Object.keys(b.schemas)));
    expect(s.schemaGroupsAll).toEqual(['wired']);
    expect(reconcile(s, b, new Set(Object.keys(b.schemas)))).toBe(s);
    expect(reconcile(DEFAULT_SHOWN, b, new Set(Object.keys(b.schemas)))).toBe(DEFAULT_SHOWN);
  });

  it('withGroups: a tick recomputes the fully ticked groups, so an orphan arriving by Pull after Orphan · all starts ticked', () => {
    const b = schemaBoard();
    // the menu ticks the Orphan group (so) and nothing else: no board change, so no reconcile runs
    const ticked = withGroups(setSchemas(DEFAULT_SHOWN, ['so'], true), b);
    expect(ticked.schemaGroupsAll).toEqual(['orphan']);
    expect(withGroups(ticked, b)).toBe(ticked);
    // a Pull brings a new orphan
    const pulled = { ...b, schemas: { ...b.schemas, sn: { ...b.schemas.so!, id: 'sn', name: 'new-orphan' } } };
    const r = reconcile(ticked, pulled, new Set(Object.keys(b.schemas)));
    expect([...r.shownSchemas].sort()).toEqual(['sn', 'so']);
    expect(r.schemaGroupsAll).toEqual(['orphan']);
    // unticking one breaks the group again
    expect(withGroups(setSchemas(ticked, ['so'], false), b).schemaGroupsAll).toEqual([]);
    // without the recompute the stale [] leaves the newcomer unticked (the bug regression 26 · 7b found)
    expect(reconcile(setSchemas(DEFAULT_SHOWN, ['so'], true), pulled, new Set(Object.keys(b.schemas))).shownSchemas).toEqual(['so']);
  });

  it('isDefault', () => {
    expect(isDefault(DEFAULT_SHOWN)).toBe(true);
    expect(isDefault(setWorkflows(DEFAULT_SHOWN, ['w1'], false))).toBe(false);
    expect(isDefault(setSchemas(DEFAULT_SHOWN, ['s1'], true))).toBe(false);
  });

  it('setWorkflows / setSchemas keep order and dedupe', () => {
    const a = setWorkflows(DEFAULT_SHOWN, ['w1', 'w2', 'w1'], false);
    expect(a.hiddenWorkflows).toEqual(['w1', 'w2']);
    expect(setWorkflows(a, ['w1'], true).hiddenWorkflows).toEqual(['w2']);
    expect(setWorkflows(a, ['w2', 'w3'], false).hiddenWorkflows).toEqual(['w1', 'w2', 'w3']);
    const c = setSchemas(DEFAULT_SHOWN, ['s2', 's1'], true);
    expect(setSchemas(c, ['s1', 's3'], true).shownSchemas).toEqual(['s2', 's1', 's3']);
    expect(setSchemas(c, ['s2'], false).shownSchemas).toEqual(['s1']);
  });
});
