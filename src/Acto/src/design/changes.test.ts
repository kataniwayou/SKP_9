import { describe, expect, it } from 'vitest';
import type { BoardState } from './board';
import { NO_AUDIT } from './board';
import { board } from './boardFixtures';
import { affectedWorkflows, boardChanges, changedKeys, unsavedMarks } from './changes';
import { addCache, addStep, addWire, bendCacheLine, bendWire, deleteCaches, deleteSteps, moveItems, removeCacheItem, revertCacheItem, setCacheField, setCacheItem, setEntryCron } from './edits';

const b = board();
const proc = b.processors.p1;
const names = (cs: ReturnType<typeof boardChanges>) => cs.map((c) => `${c.op} ${c.table} ${c.id}`);
const withStep = (s: BoardState, id: string) => addStep(s, proc, { x: 1, y: 2 }, id);
const wire = (s: BoardState, from: string, to: string) => (addWire(s, from, to) as { state: BoardState }).state;
const setStepFieldName = (s: BoardState): BoardState => ({ ...s, steps: { ...s.steps, fetch: { ...s.steps.fetch!, name: 'renamed' } } });

describe('boardChanges', () => {
  it('a bend updates its step, and the body carries the bends of exactly its wires as the whole set', () => {
    const base = { ...b, steps: { ...b.steps, fetch: { ...b.steps.fetch!, bends: {} } } };
    const cur = bendWire(base, 'fetch', 'expand', { x: 30, y: -40 });
    const cs = boardChanges(base, cur);
    expect(names(cs)).toEqual(['update steps fetch']);
    expect((cs[0]!.row as Record<string, unknown>).wireBends).toEqual([{ nextStepId: 'expand', x: 30, y: -40 }]);
    // straightened again: the step is back as stored, no change
    expect(boardChanges(base, bendWire(cur, 'fetch', 'expand', null))).toEqual([]);
  });
  it('a bend whose wire was deleted is not sent; a row that never had bends sends none (the stored ones stay)', () => {
    const base = { ...b, steps: { ...b.steps, fetch: { ...b.steps.fetch!, bends: { expand: { x: 1, y: 2 } } } } };
    const cut = { ...base, steps: { ...base.steps, fetch: { ...base.steps.fetch!, nextStepIds: [] } } };
    expect((boardChanges(base, cut)[0]!.row as Record<string, unknown>).wireBends).toEqual([]);
    const plain = setStepFieldName(b);
    expect('wireBends' in (boardChanges(b, plain)[0]!.row as Record<string, unknown>)).toBe(false);
  });
  it('a cache-line bend updates its workflow, and the body carries the bends of exactly its cache lines as the whole set', () => {
    const base = { ...b, workflows: { ...b.workflows, daily: { ...b.workflows.daily!, cacheBends: {} } } };
    const cur = bendCacheLine(base, 'daily', 'c1', { x: -60, y: 25 });
    const cs = boardChanges(base, cur);
    expect(names(cs)).toEqual(['update workflows daily']);
    expect((cs[0]!.row as Record<string, unknown>).cacheBends).toEqual([{ cacheId: 'c1', x: -60, y: 25 }]);
    expect(boardChanges(base, bendCacheLine(cur, 'daily', 'c1', null))).toEqual([]);
  });
  it('a cache-line bend whose line was removed is not sent; a workflow that never had bends sends none (the stored ones stay)', () => {
    const base = { ...b, workflows: { ...b.workflows, daily: { ...b.workflows.daily!, cacheBends: { c1: { x: 1, y: 2 } } } } };
    const cut = { ...base, workflows: { ...base.workflows, daily: { ...base.workflows.daily!, cacheIds: [] } } };
    expect((boardChanges(base, cut)[0]!.row as Record<string, unknown>).cacheBends).toEqual([]);
    const renamed = { ...b, workflows: { ...b.workflows, daily: { ...b.workflows.daily!, name: 'renamed' } } };
    expect('cacheBends' in (boardChanges(b, renamed)[0]!.row as Record<string, unknown>)).toBe(false);
  });
  it('changing only an entry cron updates the workflow, and its body carries entryCrons', () => {
    const cur = setEntryCron(b, 'daily', 'fetch', '*/10 * * * * *');
    const cs = boardChanges(b, cur);
    expect(names(cs)).toEqual(['update workflows daily']);
    expect((cs[0]!.row as Record<string, unknown>).entryCrons).toEqual({ fetch: '*/10 * * * * *' });
  });
  it('the save body trims an entry cron; a typed trailing space alone is no change', () => {
    const cur = setEntryCron(b, 'daily', 'fetch', '  */10 * * * * *  ');
    expect((boardChanges(b, cur)[0]!.row as Record<string, unknown>).entryCrons).toEqual({ fetch: '*/10 * * * * *' });
    const saved = setEntryCron(b, 'daily', 'fetch', '0 0 * * * *');
    expect(boardChanges(saved, setEntryCron(saved, 'daily', 'fetch', '0 0 * * * * '))).toEqual([]);
  });
  it('nothing changed, nothing sent', () => expect(boardChanges(b, b)).toEqual([]));

  it('a deleted saved workflow is sent as delete workflows/<id> with its stamp, before its assignments [user, 2026-11-23]', () => {
    const { daily: _gone, ...workflows } = b.workflows;
    const { 'a-daily-fetch': _a, ...assignments } = b.assignments;
    const cs = boardChanges(b, { ...b, workflows, assignments });
    expect(names(cs)).toEqual(['delete workflows daily', 'delete assignments a-daily-fetch']);
    expect(cs[0]).toEqual({ op: 'delete', table: 'workflows', id: 'daily', updatedAt: b.workflows.daily.updatedAt });
  });

  it('a never-saved workflow deleted sends nothing', () => {
    const made = { ...b, workflows: { ...b.workflows, fresh: { ...b.workflows.hourly, id: 'fresh', assignmentIds: [], updatedAt: null } } };
    expect(boardChanges(b, made).length).toBe(1);
    expect(boardChanges(b, b)).toEqual([]);
  });

  it('the read-only audit fields are never sent, on a create or an update', () => {
    const cur = withStep({ ...b, workflows: { ...b.workflows, daily: { ...b.workflows.daily, name: 'x', createdBy: 'katan' } } }, 'n1');
    const rows = boardChanges(b, cur).map((c) => c.row as Record<string, unknown>);
    expect(rows).toHaveLength(2);
    for (const r of rows) for (const k of ['createdAt', 'createdBy', 'updatedBy', 'updatedAt']) expect(r).not.toHaveProperty(k);
  });

  it('a stamp-only difference is not a change', () => {
    const cur = { ...b, steps: { ...b.steps, fetch: { ...b.steps.fetch, updatedAt: 'old' } } };
    expect(boardChanges(b, cur)).toEqual([]);
  });

  it('a moved step is one update carrying its location and read stamp', () => {
    expect(boardChanges(b, moveItems(b, [{ ref: { kind: 'step', id: 'fetch' }, at: { x: 5, y: 6 } }]))).toEqual([
      { op: 'update', table: 'steps', id: 'fetch', updatedAt: b.steps.fetch.updatedAt!,
        row: expect.objectContaining({ boardX: 5, boardY: 6, entryCondition: 1, nextStepIds: ['expand'], processorId: 'p1' }) }]);
  });

  it('a null location is sent as null', () => {
    const cur = { ...b, caches: { ...b.caches, c1: { ...b.caches.c1, at: null } } };
    expect(boardChanges(b, cur)[0]!.row).toEqual(expect.objectContaining({ boardX: null, boardY: null }));
  });

  it('updates carry the stamp the board read, not the base one', () => {
    const base = { ...b, steps: { ...b.steps, lonely: { ...b.steps.lonely, updatedAt: 'new' } } };
    const cur = { ...b, steps: { ...b.steps, lonely: { ...b.steps.lonely, updatedAt: 'old', name: 'renamed' } } };
    expect(boardChanges(base, cur)).toEqual([expect.objectContaining({ op: 'update', id: 'lonely', updatedAt: 'old' })]);
  });

  it('a stamped row missing from base is an update, never a create', () => {
    const base = { ...b, steps: { fetch: b.steps.fetch, expand: b.steps.expand } };
    expect(boardChanges(base, b)).toEqual([expect.objectContaining({ op: 'update', table: 'steps', id: 'lonely', updatedAt: b.steps.lonely.updatedAt })]);
  });

  it('orders deletes after the updates that free them', () => {
    const cs = boardChanges(b, deleteSteps(b, ['fetch']));
    const ops = names(cs);
    for (const wf of ['daily', 'hourly']) expect(ops.indexOf(`update workflows ${wf}`)).toBeGreaterThanOrEqual(0);
    for (const x of ['update workflows daily', 'update workflows hourly', 'delete assignments a-daily-fetch', 'delete assignments a-hourly-fetch']) {
      expect(ops.indexOf(x)).toBeGreaterThanOrEqual(0);
      expect(ops.indexOf(x)).toBeLessThan(ops.indexOf('delete steps fetch'));
    }
    expect(cs.find((c) => c.op === 'delete' && c.table === 'steps')!.updatedAt).toBe(b.steps.fetch.updatedAt);
  });

  it('deleting a cache updates the workflows first', () => {
    const ops = names(boardChanges(b, deleteCaches(b, ['c1'])));
    expect(ops.indexOf('update workflows daily')).toBeGreaterThanOrEqual(0);
    expect(ops.indexOf('update workflows daily')).toBeLessThan(ops.indexOf('delete caches c1'));
  });

  it('a new assignment on a new step: step, assignment, then workflow', () => {
    const s = withStep(b, 'n1');
    const cur: BoardState = {
      ...s,
      assignments: { ...s.assignments, an: { id: 'an', stepId: 'n1', name: 'x', version: '1.0.0', description: null, payload: '{}', updatedAt: null, ...NO_AUDIT } },
      workflows: { ...s.workflows, daily: { ...s.workflows.daily, assignmentIds: ['a-daily-fetch', 'an'] } },
    };
    const cs = boardChanges(b, cur);
    expect(names(cs)).toEqual(['create steps n1', 'create assignments an', 'update workflows daily']);
    expect(cs[1]!.updatedAt).toBeUndefined();
    expect(cs[1]!.row).toEqual({ name: 'x', version: '1.0.0', description: null, stepId: 'n1', payload: '{}' });
  });

  it('two new steps wired to each other: create both bare, then update the wires', () => {
    let s = withStep(withStep(b, 'n1'), 'n2');
    s = wire(wire(wire(s, 'n1', 'n2'), 'n2', 'n1'), 'fetch', 'n1');
    const cs = boardChanges(b, s);
    expect(names(cs)).toEqual(['create steps n1', 'create steps n2', 'update steps fetch', 'update steps n1', 'update steps n2']);
    expect((cs[0]!.row as { nextStepIds: string[] }).nextStepIds).toEqual([]);
    expect(cs[3]!.updatedAt).toBeUndefined();
    expect((cs[3]!.row as { nextStepIds: string[] }).nextStepIds).toEqual(['n2']);
  });

  it('a chain of new steps keeps persisted next ids on create', () => {
    let s = withStep(withStep(b, 'n1'), 'n2');
    s = wire(wire(s, 'n1', 'n2'), 'n1', 'lonely');
    const cs = boardChanges(b, s);
    expect((cs[0]!.row as { nextStepIds: string[] }).nextStepIds).toEqual(['lonely']);
    expect(cs.find((c) => c.op === 'update' && c.id === 'n1')!.row).toEqual(expect.objectContaining({ nextStepIds: ['n2', 'lonely'] }));
  });

  it('a schema copy is created before the processor update pointing at it', () => {
    const cur: BoardState = {
      ...b,
      schemas: { s9: { id: 's9', name: 's', version: '1.0.0', description: null, definition: '{}', audit: proc.audit, at: null, updatedAt: null } },
      processors: { p1: { ...proc, configSchemaId: 's9' } },
    };
    const cs = boardChanges(b, cur);
    expect(names(cs)).toEqual(['create schemas s9', 'update processors p1']);
    expect(cs[0]!.row).toEqual({ name: 's', version: '1.0.0', description: null, definition: '{}', boardX: null, boardY: null });
    expect(cs[1]!.row).toEqual(expect.objectContaining({ configSchemaId: 's9', sourceHash: 'a'.repeat(64) }));
  });

  it('creates a cache with its location and no items field', () => {
    const cs = boardChanges(b, addCache(b, { x: 3, y: 4 }, 'k1'));
    expect(cs).toEqual([{ op: 'create', table: 'caches', id: 'k1', row: expect.objectContaining({ boardX: 3, boardY: 4 }) }]);
    expect(cs[0]!.row).not.toHaveProperty('items');
  });

  describe('cache item edits', () => {
    const ok = (e: ReturnType<typeof setCacheItem>) => { if ('refused' in e) throw new Error(e.refused); return e.state; };
    it('item-only edit sends no caches update', () => {
      const cur = ok(setCacheItem(b, 'c1', 'k', 'v'));
      expect(boardChanges(b, cur)).toEqual([{ op: 'append', table: 'cache_items', id: 'c1', row: { cacheId: 'c1', items: [{ key: 'k', value: 'v' }] } }]);
      expect([...changedKeys(b, cur)]).toEqual(['cache:c1']);
    });
    it('remove then re-add a stored key sends one append and no remove', () => {
      const cur = ok(setCacheItem(removeCacheItem(b, 'c1', 'k', true), 'c1', 'k', 'v2'));
      expect(names(boardChanges(b, cur))).toEqual(['append cache_items c1']);
    });
    it('a stored key removed sends one remove', () => {
      expect(boardChanges(b, removeCacheItem(b, 'c1', 'k', true))).toEqual([
        { op: 'remove', table: 'cache_items', id: 'c1', row: { cacheId: 'c1', keys: ['k'] } }]);
    });
    it('add then remove a never-stored key sends nothing', () => {
      const cur = removeCacheItem(ok(setCacheItem(b, 'c1', 'k', 'v')), 'c1', 'k', false);
      expect(boardChanges(b, cur)).toEqual([]);
      expect(changedKeys(b, cur).size).toBe(0);
    });
    it('revert drops a set value and a pending removal', () => {
      const cur = revertCacheItem(removeCacheItem(ok(setCacheItem(b, 'c1', 'a', '1')), 'c1', 'k', true), 'c1', 'k');
      expect(cur.caches.c1!.itemEdits).toEqual({ set: { a: '1' }, removed: [] });
      expect(revertCacheItem(cur, 'c1', 'a').caches.c1!.itemEdits).toEqual({ set: {}, removed: [] });
    });
    it('field + item edit sends update then append', () => {
      const cur = ok(setCacheItem(setCacheField(b, 'c1', 'root', 'r2'), 'c1', 'k', 'v'));
      expect(names(boardChanges(b, cur))).toEqual(['update caches c1', 'append cache_items c1']);
    });
    it('new cache with items sends create then append with the client id', () => {
      const cur = ok(setCacheItem(addCache(b, { x: 1, y: 1 }, 'k1'), 'k1', 'a', 'b'));
      expect(names(boardChanges(b, cur))).toEqual(['create caches k1', 'append cache_items k1']);
    });
    it('append goes before remove and both before deletes', () => {
      let cur = ok(setCacheItem(b, 'c1', 'a', '1'));
      cur = removeCacheItem(cur, 'c1', 'k', true);
      cur = deleteSteps(cur, ['lonely']);
      expect(names(boardChanges(b, cur))).toEqual(['append cache_items c1', 'remove cache_items c1', 'delete steps lonely']);
    });
    it('deleted cache sends no item ops', () => {
      const cur = deleteCaches(removeCacheItem(ok(setCacheItem(b, 'c1', 'a', '1')), 'c1', 'k', true), ['c1']);
      expect(names(boardChanges(b, cur))).toEqual(['update workflows daily', 'delete caches c1']);
    });
    it('item edits mark the cache unsaved and its workflows affected', () => {
      const cur = ok(setCacheItem(b, 'c1', 'k', 'v'));
      expect([...unsavedMarks(b, cur)]).toEqual(['cache:c1']);
      expect(affectedWorkflows(b, cur)).toEqual(['daily']);
    });
  });

  const idx = (ops: string[], x: string) => { const n = ops.indexOf(x); expect(n).toBeGreaterThanOrEqual(0); return n; };

  it('a deleted step with wires is first updated with none, under the stamp it was read with', () => {
    const cs = boardChanges(b, deleteSteps(b, ['fetch']));
    const ops = names(cs);
    expect(idx(ops, 'update steps fetch')).toBeLessThan(idx(ops, 'delete steps fetch'));
    const clear = cs[idx(ops, 'update steps fetch')]!;
    expect(clear.updatedAt).toBe(b.steps.fetch.updatedAt);
    expect(clear.row).toEqual(expect.objectContaining({ nextStepIds: [], name: 'fetch-orders', processorId: 'p1' }));
    expect(cs.find((c) => c.op === 'delete' && c.id === 'fetch')!.updatedAt).toBe(b.steps.fetch.updatedAt);
  });

  it('two deleted steps wired to each other are both cleared before either is deleted', () => {
    const base = wire(b, 'expand', 'fetch');
    const ops = names(boardChanges(base, deleteSteps(base, ['fetch', 'expand'])));
    const firstDelete = Math.min(idx(ops, 'delete steps fetch'), idx(ops, 'delete steps expand'));
    expect(idx(ops, 'update steps fetch')).toBeLessThan(firstDelete);
    expect(idx(ops, 'update steps expand')).toBeLessThan(firstDelete);
  });

  it('a deleted step wired to a surviving one is cleared first; the survivor is not touched', () => {
    const ops = names(boardChanges(b, deleteSteps(b, ['fetch'])));
    expect(ops).not.toContain('update steps expand');
    expect(idx(ops, 'update steps fetch')).toBeLessThan(idx(ops, 'delete steps fetch'));
  });

  it('a deleted step with no wires is only deleted', () => {
    expect(names(boardChanges(b, deleteSteps(b, ['lonely'])))).toEqual(['delete steps lonely']);
  });
});

describe('affectedWorkflows and changedKeys', () => {
  const editExpand = { ...b, steps: { ...b.steps, expand: { ...b.steps.expand, name: 'e2' } } };

  it('every workflow reaching a changed shared step', () => {
    expect(affectedWorkflows(b, editExpand).sort()).toEqual(['daily', 'hourly']);
  });
  it('layout (moves, wire bends, cache line bends) counts by default, and not with ignoreLayout', () => {
    const moved: BoardState = {
      ...b,
      workflows: { ...b.workflows, daily: { ...b.workflows.daily, at: { x: 80, y: 0 }, cacheBends: { c1: { x: 1, y: 1 } } } },
      steps: { ...b.steps, fetch: { ...b.steps.fetch, at: { x: 280, y: 200 }, bends: { expand: { x: 5, y: 5 } } } },
      caches: { ...b.caches, c1: { ...b.caches.c1, at: { x: 9, y: -100 } } },
    };
    expect(affectedWorkflows(b, moved).sort()).toEqual(['daily', 'hourly']);
    expect(affectedWorkflows(b, moved, { ignoreLayout: true })).toEqual([]);
    const movedAndNamed = { ...moved, steps: { ...moved.steps, expand: { ...moved.steps.expand, name: 'e2' } } };
    expect(affectedWorkflows(b, movedAndNamed, { ignoreLayout: true }).sort()).toEqual(['daily', 'hourly']);
  });
  it('a change nobody reaches affects nothing', () => {
    expect(affectedWorkflows(b, { ...b, steps: { ...b.steps, lonely: { ...b.steps.lonely, name: 'z' } } })).toEqual([]);
  });
  it('a workflow that stopped reaching a deleted step', () => {
    expect(affectedWorkflows(b, deleteSteps(b, ['expand'])).sort()).toEqual(['daily', 'hourly']);
    const cur = { ...b, workflows: { ...b.workflows, hourly: { ...b.workflows.hourly, entryStepIds: [] } } };
    const unwired = { ...cur, steps: { ...cur.steps, expand: { ...cur.steps.expand, name: 'e2' } } };
    expect(affectedWorkflows(b, unwired).sort()).toEqual(['daily', 'hourly']);
  });
  it('an assignment edited in place affects the workflows linking it, and only them', () => {
    const cur = { ...b, assignments: { ...b.assignments, 'a-daily-fetch': { ...b.assignments['a-daily-fetch'], payload: '{"x":1}' } } };
    expect(affectedWorkflows(b, cur)).toEqual(['daily']);
  });
  it('a workflow row change affects that workflow', () => {
    const cur = { ...b, workflows: { ...b.workflows, hourly: { ...b.workflows.hourly, name: 'h2' } } };
    expect(affectedWorkflows(b, cur)).toEqual(['hourly']);
  });
  it('a changed, created or deleted linked cache affects its workflows only', () => {
    const edited = { ...b, caches: { ...b.caches, c1: { ...b.caches.c1, root: 'z' } } };
    expect(affectedWorkflows(b, edited)).toEqual(['daily']);
    expect(affectedWorkflows(b, deleteCaches(b, ['c1']))).toEqual(['daily']);
    const added = { ...b, caches: { ...b.caches, k: { ...b.caches.c1, id: 'k', updatedAt: null } } };
    expect(affectedWorkflows(b, added)).toEqual([]);
  });
  it('a changed processor affects workflows reaching its steps', () => {
    const cur = { ...b, processors: { p1: { ...proc, description: 'd' } } };
    expect(affectedWorkflows(b, cur).sort()).toEqual(['daily', 'hourly']);
  });
  it('a created or changed schema a processor points at affects workflows reaching its steps', () => {
    const s1 = { id: 's1', name: 's', version: '1.0.0', description: null, definition: '{}', audit: proc.audit, at: null, updatedAt: 'T' };
    const withSchema = { ...b, processors: { p1: { ...proc, inputSchemaId: 's1' } }, schemas: { s1 } };
    const edited = { ...withSchema, schemas: { s1: { ...s1, definition: '{"a":1}' } } };
    expect(affectedWorkflows(withSchema, edited).sort()).toEqual(['daily', 'hourly']);
    const created = { ...b, schemas: { s2: { ...s1, id: 's2', updatedAt: null } }, processors: { p1: { ...proc, outputSchemaId: 's2' } } };
    expect(affectedWorkflows(b, created).sort()).toEqual(['daily', 'hourly']);
    const orphan = { ...b, schemas: { s3: { ...s1, id: 's3', updatedAt: null } } };
    expect(affectedWorkflows(b, orphan)).toEqual([]);
  });
  it('changedKeys counts rows, not changes', () => {
    expect([...changedKeys(b, deleteSteps(b, ['fetch']))].sort()).toEqual([
      'assignment:a-daily-fetch', 'assignment:a-hourly-fetch', 'step:fetch', 'workflow:daily', 'workflow:hourly']);
    expect(changedKeys(b, b).size).toBe(0);
  });
});

describe('schema and processor places', () => {
  const sch = { id: 's1', name: 's', version: '1.0.0', description: null, definition: '{"a":1}', audit: proc.audit, at: null, updatedAt: 'T1' };
  const base = { ...b, schemas: { s1: sch } };
  it('moving a schema sends update schemas/<id> with boardX, boardY, its definition and its stamp', () => {
    const cur = { ...base, schemas: { s1: { ...sch, at: { x: 5, y: 6 } } } };
    expect(boardChanges(base, cur)).toEqual([
      { op: 'update', table: 'schemas', id: 's1', updatedAt: 'T1', row: { name: 's', version: '1.0.0', description: null, definition: '{"a":1}', boardX: 5, boardY: 6 } }]);
  });
  it('moving a processor sends update processors/<id> with boardX, boardY and its stored fields unchanged', () => {
    const cur = { ...b, processors: { p1: { ...proc, at: { x: 7, y: 8 } } } };
    expect(boardChanges(b, cur)).toEqual([
      { op: 'update', table: 'processors', id: 'p1', updatedAt: proc.updatedAt, row: {
        name: proc.name, version: proc.version, description: proc.description, sourceHash: proc.sourceHash, instanceId: proc.instanceId,
        inputSchemaId: proc.inputSchemaId, outputSchemaId: proc.outputSchemaId, configSchemaId: proc.configSchemaId, boardX: 7, boardY: 8 } }]);
  });
  it('a schema or processor move alone affects no workflow; a schema name change still affects the workflows using it', () => {
    const wired = { ...base, processors: { p1: { ...proc, inputSchemaId: 's1' } } };
    const moved = { ...wired, schemas: { s1: { ...sch, at: { x: 1, y: 1 } } }, processors: { p1: { ...wired.processors.p1, at: { x: 2, y: 2 } } } };
    expect(affectedWorkflows(wired, moved)).toEqual([]);
    const renamed = { ...wired, schemas: { s1: { ...sch, name: 'other' } } };
    expect(affectedWorkflows(wired, renamed).sort()).toEqual(['daily', 'hourly']);
  });
});

describe('unsavedMarks', () => {
  it('marks changed workflows, steps and caches, and the workflows linking a changed payload', () => {
    const b = board();
    expect([...unsavedMarks(b, b)]).toEqual([]);
    const cur = moveItems({ ...b, assignments: { ...b.assignments, 'a-hourly-fetch': { ...b.assignments['a-hourly-fetch']!, payload: '{"x":1}' } } },
      [{ ref: { kind: 'step', id: 'expand' }, at: { x: 1, y: 1 } }, { ref: { kind: 'cache', id: 'c1' }, at: { x: 1, y: 1 } }]);
    expect([...unsavedMarks(b, cur)].sort()).toEqual(['cache:c1', 'step:expand', 'workflow:hourly']);
  });
});
