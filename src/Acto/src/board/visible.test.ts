import { describe, expect, it } from 'vitest';
import type { BoardState } from '../design/board';
import type { GhostItem } from '../design/ghosts';
import { DEFAULT_SHOWN, NO_WORKFLOW, type Shown } from '../shell/shown';
import { menuRows, pickVisible, revealFor, showCounts, visibleOf, workflowsOfStep } from './visible';

interface Fx {
  wfs?: Record<string, { entry: string[]; caches?: string[] }>;
  steps?: Record<string, { next?: string[]; proc?: string | null; name?: string }>;
  caches?: string[];
  procs?: Record<string, { i?: string; o?: string; c?: string; name?: string }>;
  schemas?: Record<string, { name?: string; version?: string }>;
}
function mk(f: Fx): BoardState {
  const workflows = Object.fromEntries(Object.entries(f.wfs ?? {}).map(([id, w]) => [id,
    { id, name: id, entryStepIds: w.entry, cacheIds: w.caches ?? [], assignmentIds: [], entryCrons: {} }]));
  const steps = Object.fromEntries(Object.entries(f.steps ?? {}).map(([id, s]) => [id,
    { id, name: s.name ?? id, nextStepIds: s.next ?? [], processorId: s.proc ?? null, entryCondition: 0 }]));
  const caches = Object.fromEntries((f.caches ?? []).map((id) => [id, { id, name: id }]));
  const processors = Object.fromEntries(Object.entries(f.procs ?? {}).map(([id, p]) => [id,
    { id, name: p.name ?? id, inputSchemaId: p.i ?? null, outputSchemaId: p.o ?? null, configSchemaId: p.c ?? null }]));
  const schemas = Object.fromEntries(Object.entries(f.schemas ?? {}).map(([id, s]) => [id, { id, name: s.name ?? id, version: s.version ?? '1' }]));
  return { workflows, steps, caches, assignments: {}, processors, schemas } as unknown as BoardState;
}
const show = (o: Partial<Shown>): Shown => ({ ...DEFAULT_SHOWN, ...o });
const set = (xs: Iterable<string>) => [...xs].sort();

const chain = mk({
  wfs: { w1: { entry: ['a'], caches: ['c1'] }, w2: { entry: ['b'], caches: ['c2'] } },
  steps: { a: { next: ['b'] }, b: { next: ['c'] }, c: {}, parked: {}, orphanStep: {} },
  caches: ['c1', 'c2', 'free'],
});

describe('visibleOf', () => {
  it('all shown by default; no schemas', () => {
    const v = visibleOf(chain, [], DEFAULT_SHOWN);
    expect(set(v.workflows)).toEqual(['w1', 'w2']);
    expect(set(v.steps)).toEqual(['a', 'b', 'c', 'orphanStep', 'parked']);
    expect(set(v.caches)).toEqual(['c1', 'c2', 'free']);
    expect(v.schemasOn).toBe(false);
    expect(v.schemas.size).toBe(0);
  });

  it('shared step stays, wire to a hidden end goes', () => {
    // w1: a→b; w2: d→b (shared b); parked→a is a wire from a step no workflow reaches.
    const b = mk({
      wfs: { w1: { entry: ['a'] }, w2: { entry: ['d'] } },
      steps: { a: { next: ['b'] }, d: { next: ['b'] }, b: {}, parked: { next: ['a'] } },
    });
    expect(set(workflowsOfStep(b).get('b')!)).toEqual(['w1', 'w2']);
    const wire = (from: string, to: string): GhostItem => ({ key: `wire:${from}:${to}`, kind: 'wire', from, to, condition: 0 });
    const v = visibleOf(b, [], show({ hiddenWorkflows: ['w2', NO_WORKFLOW] }));
    expect(set(v.steps)).toEqual(['a', 'b']);
    expect(v.ghost(wire('a', 'b'))).toBe(true);
    expect(v.ghost(wire('d', 'b'))).toBe(false);
    expect(v.ghost(wire('parked', 'a'))).toBe(false);
  });

  it('no-workflow hides parked and orphan steps', () => {
    const v = visibleOf(chain, [], show({ hiddenWorkflows: [NO_WORKFLOW] }));
    expect(set(v.steps)).toEqual(['a', 'b', 'c']);
  });

  it('cache follows the workflows that link it', () => {
    expect(set(visibleOf(chain, [], show({ hiddenWorkflows: ['w1'] })).caches)).toEqual(['c2', 'free']);
    expect(set(visibleOf(chain, [], show({ hiddenWorkflows: [NO_WORKFLOW] })).caches)).toEqual(['c1', 'c2']);
  });

  it("a cache's own tick only hides: unticked never drawn; ticked still needs its workflows [2026-12-13]", () => {
    expect(set(visibleOf(chain, [], show({ hiddenCaches: ['c1', 'free'] })).caches)).toEqual(['c2']);
    expect(set(visibleOf(chain, [], show({ hiddenWorkflows: ['w2'], hiddenCaches: ['c1'] })).caches)).toEqual(['free']);
    const g = { key: 'cache:c1', kind: 'cache', row: { id: 'c1' } } as unknown as GhostItem;
    expect(visibleOf(chain, [g], show({ hiddenCaches: ['c1'] })).ghost(g)).toBe(false);
    const link: GhostItem = { key: 'cacheLink:w1:c1', kind: 'cacheLink', workflowId: 'w1', cacheId: 'c1' } as unknown as GhostItem;
    expect(visibleOf(chain, [link], show({ hiddenCaches: ['c1'] })).ghost(link)).toBe(false);
  });

  const sb = mk({
    wfs: { w1: { entry: ['a'] } },
    steps: { a: { proc: 'p1' }, other: { proc: 'p3' } },
    procs: { p1: { i: 'wired' }, p2: { o: 'held1', c: 'held2' }, p3: { i: 'wired2' } },
    schemas: { wired: {}, wired2: {}, held1: {}, held2: {}, orph: {} },
  });
  it('wired schema shows only with a shown step; held shows with its processor card; orphan on its own tick', () => {
    const all = Object.keys(sb.schemas);
    let v = visibleOf(sb, [], show({ shownSchemas: all }));
    expect(set(v.schemas)).toEqual(['held1', 'held2', 'orph', 'wired', 'wired2']);
    expect(set(v.processors)).toEqual(['p2']);
    v = visibleOf(sb, [], show({ shownSchemas: all, hiddenWorkflows: ['w1', NO_WORKFLOW] }));
    expect(v.schemas.has('wired')).toBe(false);
    expect(v.schemas.has('wired2')).toBe(false);
    expect(v.schemas.has('held1')).toBe(true);
    v = visibleOf(sb, [], show({ shownSchemas: ['held1'] }));
    expect(set(v.processors)).toEqual(['p2']);
    expect(set(v.schemas)).toEqual(['held1']);
    v = visibleOf(sb, [], show({ shownSchemas: ['orph'] }));
    expect(set(v.schemas)).toEqual(['orph']);
    expect(v.processors.size).toBe(0);
    expect(v.schemasOn).toBe(true);
    // ticked but wired to a step that is not shown
    v = visibleOf(sb, [], show({ shownSchemas: ['wired'], hiddenWorkflows: ['w1'] }));
    expect(v.schemas.size).toBe(0);
  });

  it('a ghost workflow is always shown, and so are ghosts of its steps', () => {
    const hidden = show({ hiddenWorkflows: ['w1', 'w2', NO_WORKFLOW, 'gw'] });
    const gw = { key: 'workflow:gw', kind: 'workflow', row: { id: 'gw' }, assignments: [] } as unknown as GhostItem;
    const gs = { key: 'step:gs', kind: 'step', row: { id: 'gs' }, assignments: [{ row: {}, workflowIds: ['gw'] }] } as unknown as GhostItem;
    const lone = { key: 'step:lone', kind: 'step', row: { id: 'lone' } } as unknown as GhostItem;
    const gone = { key: 'step:gone', kind: 'step', row: { id: 'gone' }, assignments: [{ row: {}, workflowIds: ['w1'] }] } as unknown as GhostItem;
    const entry = { key: 'entry:gw:gs', kind: 'entry', workflowId: 'gw', stepId: 'gs' } as unknown as GhostItem;
    const v = visibleOf(chain, [gw, gs, lone, gone, entry], hidden);
    expect(v.ghost(gw)).toBe(true);
    expect(v.ghost(gs)).toBe(true);
    expect(v.ghost(lone)).toBe(true);
    expect(v.ghost(gone)).toBe(false);
    expect(v.ghost(entry)).toBe(true);
  });

  it('a schema ghost shows only while schemasOn', () => {
    const g = { key: 'schema:s', kind: 'schema', row: { id: 's' } } as unknown as GhostItem;
    expect(visibleOf(chain, [g], DEFAULT_SHOWN).ghost(g)).toBe(false);
    expect(visibleOf(chain, [g], show({ shownSchemas: ['x'] })).ghost(g)).toBe(true);
  });

  it('a cache ghost goes only when every live workflow listing it is hidden', () => {
    const g = { key: 'cache:c1', kind: 'cache', row: { id: 'c1' } } as unknown as GhostItem;
    const free = { key: 'cache:zz', kind: 'cache', row: { id: 'zz' } } as unknown as GhostItem;
    const b = mk({ wfs: { w1: { entry: [], caches: ['c1'] } } });
    expect(visibleOf(b, [g], show({ hiddenWorkflows: ['w1'] })).ghost(g)).toBe(false);
    expect(visibleOf(b, [g], DEFAULT_SHOWN).ghost(g)).toBe(true);
    expect(visibleOf(b, [free], show({ hiddenWorkflows: ['w1'] })).ghost(free)).toBe(true);
  });
});

describe('menuRows', () => {
  const b = mk({
    wfs: { w1: { entry: ['a'] }, w2: { entry: ['b'] }, w3: { entry: [] } },
    steps: { a: { name: 'normalizer', proc: 'p1' }, b: { name: 'x', proc: 'p1' }, parked: {} },
    procs: { p1: { i: 'S1', o: 'S2', name: 'proc1' }, p2: { c: 'H', name: 'holder' } },
    schemas: { S1: { name: 'Beta', version: '2' }, S2: { name: 'Alpha', version: '1' }, H: { name: 'Held' }, O: { name: 'Orph' }, S1b: { name: 'Beta', version: '1' } },
  });
  const rows = menuRows(b, show({ hiddenWorkflows: ['w2'], shownSchemas: ['S1'] }), (id) => id === 'w3');
  it('groups, sorts and describes', () => {
    expect(rows.workflows.map((r) => [r.id, r.group, r.steps, r.shown])).toEqual([
      ['w3', 'running', 0, true],
      ['w1', 'stopped', 1, true],
      ['w2', 'stopped', 1, false],
      [NO_WORKFLOW, 'none', 1, true],
    ]);
    expect(rows.schemas.map((r) => [r.id, r.group, r.where, r.shown])).toEqual([
      ['S1b', 'orphan', 'no processor', false],
      ['O', 'orphan', 'no processor', false],
      ['H', 'held', 'held by holder', false],
      ['S2', 'wired', 'O · normalizer, O · x', false],
      ['S1', 'wired', 'I · normalizer, I · x', true],
    ]);
  });
  it('showCounts gives the counts of the rows, without the rows', () => {
    const counts = (sh: Shown) => {
      const r = menuRows(b, sh, () => false);
      const real = r.workflows.filter((w) => w.group !== 'none');
      return { workflows: real.length, workflowsShown: real.filter((w) => w.shown).length, anyHidden: r.workflows.some((w) => !w.shown), schemasShown: r.schemas.filter((x) => x.shown).length, cachesHidden: r.caches.filter((x) => !x.shown).length };
    };
    for (const sh of [DEFAULT_SHOWN, show({ hiddenWorkflows: ['w2'], shownSchemas: ['S1', 'gone'] }), show({ hiddenWorkflows: [NO_WORKFLOW], shownSchemas: ['H', 'O'] })]) {
      expect(showCounts(b, sh)).toEqual(counts(sh));
    }
  });
  it('cache rows: A-Z, where = the listing workflows A-Z, shown = the tick, blocked = ticked but its workflows keep it off', () => {
    const c = mk({ wfs: { w1: { entry: [], caches: ['x', 'y'] }, w2: { entry: [], caches: ['x'] } }, caches: ['y', 'x', 'free'] });
    c.workflows.w1!.name = 'zulu'; c.workflows.w2!.name = 'alpha';
    c.caches.x!.name = 'beta'; c.caches.y!.name = 'Alpha'; c.caches.free!.name = 'gamma';
    const r = (sh: Shown) => menuRows(c, sh, () => false).caches.map((x) => [x.id, x.where, x.shown, x.blocked]);
    expect(r(DEFAULT_SHOWN)).toEqual([['y', 'zulu', true, false], ['x', 'alpha, zulu', true, false], ['free', 'no workflow', true, false]]);
    expect(r(show({ hiddenWorkflows: ['w1', NO_WORKFLOW], hiddenCaches: ['x'] }))).toEqual([
      ['y', 'zulu', true, true], ['x', 'alpha, zulu', false, false], ['free', 'no workflow', true, true]]);
    expect(showCounts(c, show({ hiddenCaches: ['x', 'gone'] })).cachesHidden).toBe(1);
  });

  it('A-Z ignores case: zeta after alpha and Beta', () => {
    const lower = mk({ wfs: { z: { entry: [] }, a: { entry: [] }, B: { entry: [] } }, schemas: { s1: { name: 'zeta' }, s2: { name: 'Beta' }, s3: { name: 'alpha' } } });
    for (const [id, name] of [['z', 'zeta'], ['a', 'alpha'], ['B', 'Beta']] as const) lower.workflows[id]!.name = name;
    const r = menuRows(lower, DEFAULT_SHOWN, () => false);
    expect(r.workflows.map((w) => w.name)).toEqual(['alpha', 'Beta', 'zeta', 'steps in no workflow']);
    expect(r.schemas.map((x) => x.name)).toEqual(['alpha', 'Beta', 'zeta']);
  });
});

describe('pickVisible and revealFor [spec rules 9, 10]', () => {
  // w-b (named "alpha") and w-a (named "zulu") both reach s; only zulu reaches t; c is listed by both
  const two = mk({
    wfs: { 'w-a': { entry: ['s', 't'], caches: ['c'] }, 'w-b': { entry: ['s'], caches: ['c'] } },
    steps: { s: { proc: 'p' }, t: {}, parked: {} },
    caches: ['c', 'free'],
    procs: { p: { i: 'wired' }, q: { i: 'held' } },
    schemas: { wired: {}, held: {}, orphan: {} },
  });
  two.workflows['w-a']!.name = 'zulu';
  two.workflows['w-b']!.name = 'alpha';
  const none = show({ hiddenWorkflows: ['w-a', 'w-b', NO_WORKFLOW] });

  it('pickVisible follows what is drawn; wires need both ends', () => {
    const v = visibleOf(two, [], show({ hiddenWorkflows: ['w-a'] }));
    expect(pickVisible({ kind: 'step', id: 's' }, v, [])).toBe(true);
    expect(pickVisible({ kind: 'step', id: 't' }, v, [])).toBe(false);
    expect(pickVisible({ kind: 'wire', from: 's', to: 't' }, v, [])).toBe(false);
    expect(pickVisible({ kind: 'entry', workflowId: 'w-b', stepId: 's' }, v, [])).toBe(true);
    expect(pickVisible({ kind: 'schema', id: 'orphan' }, v, [])).toBe(false);
  });

  it('a step: its first workflow by name; a cache: the first listing one; a step in none: No workflow', () => {
    expect(revealFor(two, [], none, [{ kind: 'step', id: 's' }])).toEqual({ shown: show({ hiddenWorkflows: ['w-a', NO_WORKFLOW] }), names: ['alpha'] });
    expect(revealFor(two, [], none, [{ kind: 'cache', id: 'c' }]).names).toEqual(['alpha']);
    expect(revealFor(two, [], none, [{ kind: 'step', id: 'parked' }]).shown.hiddenWorkflows).toEqual(['w-a', 'w-b']);
    expect(revealFor(two, [], none, [{ kind: 'workflow', id: 'w-a' }, { kind: 'step', id: 't' }]).names).toEqual(['zulu']);
  });

  it('a cache: its own tick first, then its first listing workflow when that is still needed', () => {
    expect(revealFor(two, [], show({ hiddenCaches: ['c'] }), [{ kind: 'cache', id: 'c' }])).toEqual({ shown: show({}), names: ['c'] });
    expect(revealFor(two, [], { ...none, hiddenCaches: ['c'] }, [{ kind: 'cacheLink', workflowId: 'w-a', cacheId: 'c' }]).names).toEqual(['zulu', 'c']);
    expect(revealFor(two, [], { ...none, hiddenCaches: ['c'] }, [{ kind: 'cache', id: 'c' }]).names).toEqual(['c', 'alpha']);
  });

  it('a schema ticks its own row; a wired one also shows a step that uses it; shown items change nothing', () => {
    const r = revealFor(two, [], none, [{ kind: 'schema', id: 'wired' }]);
    expect(r.shown.shownSchemas).toEqual(['wired']);
    expect(r.shown.hiddenWorkflows).toEqual(['w-a', NO_WORKFLOW]);
    expect(r.names).toEqual(['wired 1', 'alpha']);
    expect(revealFor(two, [], none, [{ kind: 'processor', id: 'q' }]).shown.shownSchemas).toEqual(['held']);
    const all = show({});
    expect(revealFor(two, [], all, [{ kind: 'step', id: 's' }, { kind: 'ghost', key: 'step:x' }])).toEqual({ shown: all, names: [] });
  });
});
