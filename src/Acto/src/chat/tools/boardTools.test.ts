import { withPicks } from '../../board/selection';
import { describe, expect, it, vi } from 'vitest';
import { createGhostStore } from '../../design/ghosts';
import { schemaBoard, shared } from '../../design/boardFixtures';
import { moveItems } from '../../design/edits';
import { liveStub } from '../../test/liveStub';

// push pulls first [user, 2026-12-01]: BaseAPI holds the fixture board, unchanged since the load
vi.mock('../../board/loadBoard', async () => {
  const { board } = await import('../../design/boardFixtures');
  return { loadBoard: vi.fn(async () => ({ ok: true, value: board() })) };
});
import { call, done, setup } from './testContext';

describe('graph edit tools', () => {
  it('add_step makes one unsaved step of the named processor, one history step; an unknown processor fails naming it', async () => {
    const { ctx, store } = setup();
    expect(done(await call(ctx, 'add_step', { processor_id: 'p1' }))).toMatchObject({ ok: true, result: expect.stringContaining('id n1') });
    expect(store.state().steps.n1).toMatchObject({ name: 'proc', processorId: 'p1', updatedAt: null, nextStepIds: [] });
    store.undo();
    expect(store.state().steps.n1).toBeUndefined();
    expect(done(await call(ctx, 'add_step', { processor_id: 'ghost' }))).toMatchObject({ ok: false, result: 'no processor ghost' });
  });

  it('add_step with x and y puts the step there; add_cache makes cache', async () => {
    const { ctx, store } = setup();
    await call(ctx, 'add_step', { processor_id: 'p1', name: 'mine', x: 1000, y: 1000 });
    expect(store.state().steps.n1).toMatchObject({ name: 'mine', at: { x: 1000, y: 1000 } });
    expect(done(await call(ctx, 'add_cache')).result).toContain('cache');
    expect(store.state().caches.n2).toMatchObject({ name: 'cache', version: '1.0.0' });
  });

  it('connect wires; a duplicate is the edit\'s own refusal; an unknown id fails naming it; disconnect removes', async () => {
    const { ctx, store, output } = setup();
    expect(done(await call(ctx, 'connect', { from: 'expand', to: 'lonely' })).ok).toBe(true);
    expect(store.state().steps.expand!.nextStepIds).toEqual(['lonely']);
    expect(done(await call(ctx, 'connect', { from: 'expand', to: 'lonely' }))).toMatchObject({ ok: false, result: 'That wire already exists' });
    expect(output.lines().at(-1)).toMatchObject({ text: 'That wire already exists', level: 'warn' });
    expect(done(await call(ctx, 'connect', { from: 'expand', to: 'ghost' }))).toMatchObject({ ok: false, result: 'no step ghost on the board' });
    expect(done(await call(ctx, 'disconnect', { from: 'expand', to: 'lonely' })).ok).toBe(true);
    expect(store.state().steps.expand!.nextStepIds).toEqual([]);
    expect(done(await call(ctx, 'disconnect', { from: 'expand', to: 'lonely' })).ok).toBe(false);
  });

  it('bend_wire bends and straightens a wire as the drag does, one undoable edit each; it refuses a wire that is not there', async () => {
    const { ctx, store } = setup();
    expect(done(await call(ctx, 'bend_wire', { from: 'fetch', to: 'expand', x: 30, y: -40 })).ok).toBe(true);
    expect(store.state().steps.fetch!.bends).toEqual({ expand: { x: 30, y: -40 } });
    expect(done(await call(ctx, 'bend_wire', { from: 'fetch', to: 'expand' })).ok).toBe(true);
    expect(store.state().steps.fetch!.bends).toEqual({});
    store.undo();
    expect(store.state().steps.fetch!.bends).toEqual({ expand: { x: 30, y: -40 } });
    expect(done(await call(ctx, 'bend_wire', { from: 'fetch', to: 'lonely', x: 1, y: 1 }))).toMatchObject({ ok: false, result: 'no wire fetch > lonely on the board' });
    expect(done(await call(ctx, 'bend_wire', { from: 'fetch', to: 'expand', x: 1 })).ok).toBe(false);
  });

  it('bend_entry bends and straightens an entry arrow, one undoable edit each; read_board reports it; it refuses an arrow that is not there', async () => {
    const { ctx, store } = setup();
    expect(done(await call(ctx, 'bend_entry', { workflow_id: 'daily', step_id: 'fetch', x: 10, y: 80 })).ok).toBe(true);
    expect(store.state().workflows.daily!.entryBends).toEqual({ fetch: { x: 10, y: 80 } });
    const read = JSON.parse(done(await call(ctx, 'read_board')).result) as { workflows: { id: string; entryBends: Record<string, unknown> }[] };
    expect(read.workflows.find((w) => w.id === 'daily')!.entryBends).toEqual({ fetch: { x: 10, y: 80 } });
    expect(done(await call(ctx, 'bend_entry', { workflow_id: 'daily', step_id: 'fetch' })).ok).toBe(true);
    expect(store.state().workflows.daily!.entryBends).toEqual({});
    store.undo();
    expect(store.state().workflows.daily!.entryBends).toEqual({ fetch: { x: 10, y: 80 } });
    expect(done(await call(ctx, 'bend_entry', { workflow_id: 'daily', step_id: 'expand', x: 1, y: 1 }))).toMatchObject({ ok: false });
    expect(done(await call(ctx, 'bend_entry', { workflow_id: 'daily', step_id: 'fetch', x: 1 })).ok).toBe(false);
  });

  it('set_line_points sets a wire, entry and cache line as one undoable edit; read_board reports classic points; bad input fails', async () => {
    const { ctx, store } = setup();
    const board0 = JSON.parse(done(await call(ctx, 'read_board')).result) as { steps: { id: string; wires: { to: string; fromPoint: number; toPoint: number }[] }[] };
    expect(board0.steps.find((s) => s.id === 'fetch')!.wires).toEqual([{ to: 'expand', fromPoint: 0, toPoint: 2 }]);
    expect(done(await call(ctx, 'set_line_points', { lines: [{ kind: 'wire', from: 'fetch', to: 'expand', fromPoint: 1, toPoint: 3 }] })).ok).toBe(true);
    expect(store.state().steps.fetch!.points).toEqual({ expand: { from: 1, to: 3 } });
    const board = JSON.parse(done(await call(ctx, 'read_board')).result) as { steps: { id: string; wires: unknown[] }[] };
    expect(board.steps.find((s) => s.id === 'fetch')!.wires).toEqual([{ to: 'expand', fromPoint: 1, toPoint: 3 }]);
    store.undo();
    expect(store.state().steps.fetch!.points).toBeUndefined();
    expect(done(await call(ctx, 'set_line_points', { lines: [{ kind: 'entry', workflowId: 'daily', stepId: 'fetch', fromPoint: 11, toPoint: 1 }, { kind: 'wire', from: 'fetch', to: 'expand', toPoint: 0 }] })).ok).toBe(true);
    expect(store.state().workflows.daily!.entryPoints).toEqual({ fetch: { from: 11, to: 1 } });
    expect(store.state().steps.fetch!.points).toEqual({ expand: { to: 0 } });
    store.undo();
    expect(store.state().workflows.daily!.entryPoints).toBeUndefined();
    expect(store.state().steps.fetch!.points).toBeUndefined();
  });

  it('a point keeps one role: connect, set_entry and set_line_points refuse a clash, with the board\'s words [user, 2026-12-24]', async () => {
    const { ctx, store } = setup();
    // board(): fetch's left point (2) is an input (entry arrows), its right point (0) an output; expand's left an input
    expect(done(await call(ctx, 'connect', { from: 'expand', to: 'lonely', fromPoint: 2 }))).toMatchObject({ ok: false, result: 'Step "expand": its left point is an input; a line cannot leave from it.' });
    expect(done(await call(ctx, 'connect', { from: 'expand', to: 'expand', fromPoint: 1, toPoint: 3 })).ok).toBe(true);
    expect(store.state().steps.expand!.points).toEqual({ expand: { from: 1, to: 3 } });
    expect(done(await call(ctx, 'connect', { from: 'lonely', to: 'expand', fromPoint: 5 })).ok).toBe(false);
    expect(done(await call(ctx, 'set_entry', { workflow_id: 'daily', step_id: 'expand', toPoint: 1 }))).toMatchObject({ ok: false, result: 'Step "expand": its bottom point is an output; a line cannot come into it.' });
    expect(done(await call(ctx, 'set_entry', { workflow_id: 'daily', step_id: 'expand', toPoint: 3 })).ok).toBe(true);
    expect(store.state().workflows.daily!.entryPoints).toEqual({ expand: { to: 3 } });
    const before = store.state();
    expect(done(await call(ctx, 'set_line_points', { lines: [{ kind: 'wire', from: 'fetch', to: 'expand', fromPoint: 2 }] }))).toMatchObject({ ok: false, result: 'Step "fetch-orders": its left point would be both an input and an output.' });
    expect(store.state()).toBe(before);
  });

  it('set_line_points keeps an end left out and resets an end given as null', async () => {
    const { ctx, store } = setup();
    await call(ctx, 'set_line_points', { lines: [{ kind: 'wire', from: 'fetch', to: 'expand', fromPoint: 1 }] });
    expect(done(await call(ctx, 'set_line_points', { lines: [{ kind: 'wire', from: 'fetch', to: 'expand', toPoint: 3 }] })).ok).toBe(true);
    expect(store.state().steps.fetch!.points).toEqual({ expand: { from: 1, to: 3 } });
    expect(done(await call(ctx, 'set_line_points', { lines: [{ kind: 'wire', from: 'fetch', to: 'expand', toPoint: null }] })).ok).toBe(true);
    expect(store.state().steps.fetch!.points).toEqual({ expand: { from: 1 } });
    const read = JSON.parse(done(await call(ctx, 'read_board')).result) as { steps: { id: string; wires: unknown[] }[] };
    expect(read.steps.find((x) => x.id === 'fetch')!.wires).toEqual([{ to: 'expand', fromPoint: 1, toPoint: 2 }]);
    const r = done(await call(ctx, 'set_line_points', { lines: [{ kind: 'entry', workflowId: 'daily', stepId: 'fetch', fromPoint: 12 }] }));
    expect(r.ok).toBe(false);
    expect(r.result).toContain('workflow point 0–11');
    expect(done(await call(ctx, 'set_line_points', { lines: [{ kind: 'wire', from: 'fetch', to: 'expand', toPoint: 4 }] })).result).toContain('card side 0–3');
    expect(done(await call(ctx, 'set_line_points', { lines: [{ kind: 'entry', workflowId: 'daily', stepId: 'fetch', fromPoint: 12 }] })).ok).toBe(false);
    expect(done(await call(ctx, 'set_line_points', { lines: [{ kind: 'wire', from: 'fetch', to: 'expand', fromPoint: 4 }] })).ok).toBe(false);
    expect(done(await call(ctx, 'set_line_points', { lines: [{ kind: 'wire', from: 'fetch', to: 'ghost', fromPoint: 1 }] })).ok).toBe(false);
    expect(done(await call(ctx, 'set_line_points', { lines: [] })).ok).toBe(false);
    expect(store.state().workflows.daily!.entryPoints).toBeUndefined();
  });

  it('bend_cache_line bends and straightens a cache line as the drag does, one undoable edit each; it refuses a line that is not there', async () => {
    const { ctx, store } = setup();
    expect(done(await call(ctx, 'bend_cache_line', { workflow_id: 'daily', cache_id: 'c1', x: -60, y: 25 })).ok).toBe(true);
    expect(store.state().workflows.daily!.cacheBends).toEqual({ c1: { x: -60, y: 25 } });
    expect(done(await call(ctx, 'bend_cache_line', { workflow_id: 'daily', cache_id: 'c1' })).ok).toBe(true);
    expect(store.state().workflows.daily!.cacheBends).toEqual({});
    store.undo();
    expect(store.state().workflows.daily!.cacheBends).toEqual({ c1: { x: -60, y: 25 } });
    expect(done(await call(ctx, 'bend_cache_line', { workflow_id: 'hourly', cache_id: 'c1', x: 1, y: 1 })).ok).toBe(false);
    expect(done(await call(ctx, 'bend_cache_line', { workflow_id: 'daily', cache_id: 'c1', y: 1 })).ok).toBe(false);
  });

  it('setEntryCronSetsAndClears: one undoable edit per call', async () => {
    const { ctx, store } = setup();
    expect(done(await call(ctx, 'set_entry_cron', { workflow_id: 'daily', step_id: 'fetch', value: '*/10 * * * * *' })).ok).toBe(true);
    expect(store.state().workflows.daily!.entryCrons).toEqual({ fetch: '*/10 * * * * *' });
    store.undo();
    expect(store.state().workflows.daily!.entryCrons).toEqual({});
    store.redo();
    expect(done(await call(ctx, 'set_entry_cron', { workflow_id: 'daily', step_id: 'fetch', value: null })).ok).toBe(true);
    expect(store.state().workflows.daily!.entryCrons).toEqual({});
  });

  it('setEntryCronValidates: refuses unparseable and over-long, accepts 5- and 6-field, clears on blank', async () => {
    const { ctx, store } = setup();
    const bad = done(await call(ctx, 'set_entry_cron', { workflow_id: 'daily', step_id: 'fetch', value: 'every day' }));
    expect(bad.ok).toBe(false);
    expect(bad.result).toContain('A cron expression has 5 fields, or 6 with seconds first');
    expect(store.state().workflows.daily!.entryCrons).toEqual({});
    const long = done(await call(ctx, 'set_entry_cron', { workflow_id: 'daily', step_id: 'fetch', value: '*/5 * * * *' + ' '.repeat(110) }));
    expect(long.ok).toBe(false);
    expect(long.result).toContain('at most 120');
    expect(store.state().workflows.daily!.entryCrons).toEqual({});
    expect(done(await call(ctx, 'set_entry_cron', { workflow_id: 'daily', step_id: 'fetch', value: '*/10 * * * * *' })).ok).toBe(true);
    expect(done(await call(ctx, 'set_entry_cron', { workflow_id: 'daily', step_id: 'fetch', value: '0 9 * * 1' })).ok).toBe(true);
    expect(store.state().workflows.daily!.entryCrons).toEqual({ fetch: '0 9 * * 1' });
    expect(done(await call(ctx, 'set_entry_cron', { workflow_id: 'daily', step_id: 'fetch', value: '   ' })).ok).toBe(true);
    expect(store.state().workflows.daily!.entryCrons).toEqual({});
  });

  it('setEntryCronRefusesANonEntryStep', async () => {
    const { ctx, store } = setup();
    expect(done(await call(ctx, 'set_entry_cron', { workflow_id: 'daily', step_id: 'lonely', value: '* * * * * *' }))).toMatchObject({ ok: false, result: 'lonely is not an entry step of daily' });
    expect(store.state().workflows.daily!.entryCrons).toEqual({});
  });

  it('set_entry, remove_entry, link_cache and unlink_cache change the triangle', async () => {
    const { ctx, store } = setup();
    expect(done(await call(ctx, 'set_entry', { workflow_id: 'daily', step_id: 'lonely' })).ok).toBe(true);
    expect(store.state().workflows.daily!.entryStepIds).toEqual(['fetch', 'lonely']);
    expect(done(await call(ctx, 'set_entry', { workflow_id: 'daily', step_id: 'lonely' }))).toMatchObject({ ok: false, result: 'daily already starts at lonely' });
    expect(done(await call(ctx, 'remove_entry', { workflow_id: 'daily', step_id: 'lonely' })).ok).toBe(true);
    expect(done(await call(ctx, 'remove_entry', { workflow_id: 'daily', step_id: 'lonely' })).ok).toBe(false);
    expect(done(await call(ctx, 'link_cache', { workflow_id: 'hourly', cache_id: 'c1' })).ok).toBe(true);
    expect(done(await call(ctx, 'link_cache', { workflow_id: 'hourly', cache_id: 'c1' }))).toMatchObject({ ok: false, result: 'hourly already uses c1' });
    expect(done(await call(ctx, 'unlink_cache', { workflow_id: 'hourly', cache_id: 'c1' })).ok).toBe(true);
    expect(store.state().workflows.hourly!.cacheIds).toEqual([]);
    expect(done(await call(ctx, 'set_entry', { workflow_id: 'daily', step_id: 'ghost' })).result).toBe('no step ghost on the board');
    expect(done(await call(ctx, 'link_cache', { workflow_id: 'daily', cache_id: 'ghost' })).result).toBe('no cache ghost on the board');
  });

  it('set_processor changes a step\'s processor', async () => {
    const { ctx, store } = setup();
    expect(done(await call(ctx, 'set_processor', { step_id: 'lonely', processor_id: 'ghost' })).result).toBe('no processor ghost');
    expect(done(await call(ctx, 'set_processor', { step_id: 'ghost', processor_id: 'p1' })).result).toBe('no step ghost on the board');
    expect(done(await call(ctx, 'set_processor', { step_id: 'lonely', processor_id: 'p1' })).ok).toBe(true);
    expect(store.state().steps.lonely!.processorId).toBe('p1');
  });

  it('move_blocks moves steps, caches and triangles in one history step', async () => {
    const { ctx, store } = setup();
    const o = done(await call(ctx, 'move_blocks', { blocks: [{ kind: 'step', id: 'lonely', x: 1, y: 2 }, { kind: 'workflow', id: 'daily', x: 3, y: 4 }] }));
    expect(o.ok).toBe(true);
    expect(store.state().steps.lonely!.at).toEqual({ x: 1, y: 2 });
    expect(store.state().workflows.daily!.at).toEqual({ x: 3, y: 4 });
    store.undo();
    expect(store.state().steps.lonely!.at).toEqual({ x: 600, y: 200 });
    expect(done(await call(ctx, 'move_blocks', { blocks: [{ kind: 'step', id: 'ghost', x: 1, y: 2 }] })).result).toBe('no step ghost on the board');
  });
});

describe('field and payload tools', () => {
  it('set_field sets a field of each kind as the Inspector does, one undo step each; a bad field or id is named', async () => {
    const { ctx, store } = setup();
    expect(done(await call(ctx, 'set_field', { kind: 'workflow', id: 'daily', field: 'description', value: 'nightly' })).ok).toBe(true);
    expect(store.state().workflows.daily!.description).toBe('nightly');
    const refused = done(await call(ctx, 'set_field', { kind: 'workflow', id: 'daily', field: 'cronExpression', value: '0 * * * *' }));
    expect(refused.ok).toBe(false);
    expect(refused.result).toBe('a workflow has no field cronExpression: the fields are name, version, description');
    expect(done(await call(ctx, 'set_field', { kind: 'step', id: 'fetch', field: 'entryCondition', value: 2 })).ok).toBe(true);
    expect(store.state().steps.fetch!.entryCondition).toBe(2);
    expect(done(await call(ctx, 'set_field', { kind: 'cache', id: 'c1', field: 'root', value: 'x' })).ok).toBe(true);
    expect(store.state().caches.c1!.root).toBe('x');
    expect(done(await call(ctx, 'set_field', { kind: 'processor', id: 'p1', field: 'version', value: '2.0.0' })).ok).toBe(true);
    expect(store.state().processors.p1!.version).toBe('2.0.0');
    store.undo();
    expect(store.state().processors.p1!.version).toBe('1.0.0');
    expect(store.state().caches.c1!.root).toBe('x');
    expect(done(await call(ctx, 'set_field', { kind: 'step', id: 'fetch', field: 'colour', value: 'x' })).result).toContain('name, version, description, entryCondition');
    expect(done(await call(ctx, 'set_field', { kind: 'step', id: 'ghost', field: 'name', value: 'x' })).result).toBe('no step ghost on the board');
    expect(done(await call(ctx, 'set_field', { kind: 'step', id: 'fetch', field: 'entryCondition', value: 9 })).ok).toBe(false);
  });

  it('set_payload sets this workflow\'s payload in place; on a shared row it copies for this workflow only', async () => {
    const { ctx, store } = setup();
    expect(done(await call(ctx, 'set_payload', { workflow_id: 'daily', step_id: 'fetch', payload: '{"a":1}' })).ok).toBe(true);
    expect(store.state().assignments['a-daily-fetch']!.payload).toBe('{"a":1}');
    const sh = setup();
    sh.store.load(shared());
    expect(done(await call(sh.ctx, 'set_payload', { workflow_id: 'daily', step_id: 'fetch', payload: '{"d":1}' })).ok).toBe(true);
    const b = sh.store.state();
    expect(b.assignments['a-shared']!.payload).toBe('{"shared":true}');
    expect(b.workflows.daily!.assignmentIds).toEqual(['n1']);
    expect(b.workflows.hourly!.assignmentIds).toEqual(['a-shared']);
    expect(done(await call(sh.ctx, 'set_payload', { workflow_id: 'daily', step_id: 'ghost', payload: '{}' })).result).toBe('no step ghost on the board');
  });

  it('set_payload without payload lays a new one out from the config schema, as ＋ Create [user, 2026-11-19]; never over an existing one', async () => {
    const { ctx, store } = setup();
    const b0 = store.state();
    const def = JSON.stringify({ type: 'object', required: ['topic'], properties: { topic: { type: 'string' }, acks: { type: 'string', default: 'all' } } });
    store.load({ ...b0, processors: { ...b0.processors, p1: { ...b0.processors.p1!, configSchemaId: 's1' } },
      schemas: { s1: { id: 's1', name: 'cfg', version: '1.0.0', description: null, definition: def, audit: { createdAt: '', createdBy: null, updatedAt: '', updatedBy: null }, at: null, updatedAt: 'x' } } });
    // expand: daily reaches it, has no payload there yet
    const r = done(await call(ctx, 'set_payload', { workflow_id: 'daily', step_id: 'expand' }));
    const laidOut = JSON.stringify({ topic: '<string>', acks: 'all' }, null, 2);
    expect(r).toMatchObject({ ok: true, result: expect.stringContaining(laidOut) });
    expect(r.result).toContain('fill the "<type>" placeholders');
    const made = store.state().assignments[store.state().workflows.daily!.assignmentIds.at(-1)!]!;
    expect(made).toMatchObject({ stepId: 'expand', name: 'expand-assignment', payload: laidOut });
    // a payload already there is not replaced by a laid-out one
    const before = store.state();
    expect(done(await call(ctx, 'set_payload', { workflow_id: 'daily', step_id: 'fetch' }))).toMatchObject({
      ok: false, result: 'daily on step fetch-orders already has a payload: give `payload` to change it' });
    expect(store.state()).toBe(before);
  });

  it('set_payload without payload on a step whose processor has no config schema makes {}', async () => {
    const { ctx, store } = setup();
    expect(done(await call(ctx, 'set_payload', { workflow_id: 'daily', step_id: 'expand' })).result).toContain('laid out from its config schema: {}');
    expect(store.state().assignments[store.state().workflows.daily!.assignmentIds.at(-1)!]!.payload).toBe('{}');
  });

  it('remove_assignment asks first and pins the workflow and the assignment; Cancel does nothing, Remove unlinks', async () => {
    const { ctx, store } = setup();
    const asked = await call(ctx, 'remove_assignment', { workflow_id: 'daily', assignment_id: 'a-daily-fetch' });
    expect(asked).toMatchObject({ kind: 'ask', question: { choices: ['Remove', 'Cancel'] } });
    const pin = (asked as { question: { pin: string } }).question.pin;
    expect(JSON.parse(pin)).toEqual({ w: 'daily', a: 'a-daily-fetch' });
    expect(done(await call(ctx, 'remove_assignment', {}, 'Cancel', pin)).ok).toBe(false);
    expect(store.state().assignments['a-daily-fetch']).toBeDefined();
    // the pin wins over what the arguments say now
    expect(done(await call(ctx, 'remove_assignment', { workflow_id: 'hourly', assignment_id: 'a-hourly-fetch' }, 'Remove', pin)).ok).toBe(true);
    expect(store.state().workflows.daily!.assignmentIds).toEqual([]);
    expect(store.state().workflows.hourly!.assignmentIds).toEqual(['a-hourly-fetch']);
    expect(done(await call(ctx, 'remove_assignment', { workflow_id: 'daily', assignment_id: 'nope' })).result).toBe('workflow daily has no assignment nope');
  });
});

describe('picks, clipboard and delete_picked', () => {
  it('pick sets the page\'s picks; a triangle may be mixed in; a thing that is not there fails naming it', async () => {
    const { ctx } = setup();
    expect(done(await call(ctx, 'pick', { items: [{ kind: 'step', id: 'fetch' }, { kind: 'wire', from: 'fetch', to: 'expand' }, { kind: 'entry', workflow_id: 'daily', step_id: 'fetch' }] })).ok).toBe(true);
    expect(ctx.commands.picks()).toEqual([{ kind: 'step', id: 'fetch' }, { kind: 'wire', from: 'fetch', to: 'expand' }, { kind: 'entry', workflowId: 'daily', stepId: 'fetch' }]);
    expect(done(await call(ctx, 'pick', { items: [{ kind: 'workflow', id: 'daily' }, { kind: 'step', id: 'fetch' }] })).ok).toBe(true);
    expect(done(await call(ctx, 'pick', { items: [{ kind: 'workflow', id: 'daily' }] })).ok).toBe(true);
    expect(done(await call(ctx, 'pick', { items: [{ kind: 'wire', from: 'expand', to: 'fetch' }] })).result).toBe('no wire expand > fetch on the board');
    expect(done(await call(ctx, 'pick', { items: [{ kind: 'step', id: 'ghost' }] })).result).toBe('no step ghost on the board');
    expect(done(await call(ctx, 'pick', { items: [] })).ok).toBe(true);
    expect(ctx.commands.picks()).toEqual([]);
  });

  it('copy and paste: pasted steps are new, unsaved, one history step, and picked', async () => {
    const { ctx, store } = setup();
    expect(done(await call(ctx, 'paste')).ok).toBe(false);
    expect(done(await call(ctx, 'copy', { step_ids: ['ghost'] })).result).toBe('no step ghost on the board');
    expect(done(await call(ctx, 'copy', { step_ids: ['fetch', 'expand'] })).ok).toBe(true);
    expect(done(await call(ctx, 'paste')).ok).toBe(true);
    const made = Object.values(store.state().steps).filter((s) => s.updatedAt === null);
    expect(made.map((s) => s.name).sort()).toEqual(['expand-2', 'fetch-orders-2']);
    expect(ctx.commands.picks()).toEqual(made.map((s) => ({ kind: 'step', id: s.id })));
    store.undo();
    expect(Object.keys(store.state().steps)).toHaveLength(3);
  });

  it('copy and paste of a workflow and a cache: every field but the name; links among the copies join them', async () => {
    const { ctx, store } = setup();
    expect(done(await call(ctx, 'copy', { cache_ids: ['ghost'] })).result).toBe('no cache ghost on the board');
    expect(done(await call(ctx, 'copy', { workflow_ids: ['daily'], cache_ids: ['c1'] })).result).toBe('Copied 1 workflow and 1 cache');
    const out = done(await call(ctx, 'paste'));
    expect(out.result).toBe('pasted 1 workflow and 1 cache: cache c1-2, workflow daily-2; they are picked and not saved yet');
    const s = store.state();
    const wf = Object.values(s.workflows).find((w) => w.name === 'daily-2')!;
    const c = Object.values(s.caches).find((x) => x.name === 'c1-2')!;
    expect(wf).toMatchObject({ entryStepIds: ['fetch'], cacheIds: [c.id], assignmentIds: s.workflows.daily!.assignmentIds, updatedAt: null });
    expect(ctx.commands.picks()).toEqual([{ kind: 'cache', id: c.id }, { kind: 'workflow', id: wf.id }]);
  });

  it('copy without ids copies the picked triangles, steps and caches', async () => {
    const { ctx, store } = setup();
    ctx.commands.setPicks([{ kind: 'workflow', id: 'hourly' }, { kind: 'cache', id: 'c1' }, { kind: 'wire', from: 'fetch', to: 'expand' }]);
    expect(done(await call(ctx, 'copy')).result).toBe('Copied 1 workflow and 1 cache');
    expect(done(await call(ctx, 'paste')).ok).toBe(true);
    expect(Object.values(store.state().workflows).map((w) => w.name)).toContain('hourly-2');
  });

  it('copy without step_ids copies the picked steps', async () => {
    const { ctx } = setup();
    ctx.commands.setPicks([{ kind: 'step', id: 'lonely' }]);
    expect(done(await call(ctx, 'copy')).ok).toBe(true);
    expect(done(await call(ctx, 'paste')).ok).toBe(true);
  });

  it('delete_picked asks first, pins exactly the picks it named, and deletes those in one history step', async () => {
    const { ctx, store } = setup();
    expect(done(await call(ctx, 'delete_picked')).ok).toBe(false);
    ctx.commands.setPicks([{ kind: 'step', id: 'lonely' }, { kind: 'wire', from: 'fetch', to: 'expand' }]);
    const asked = await call(ctx, 'delete_picked');
    expect(asked).toMatchObject({ kind: 'ask', question: { choices: ['Delete', 'Cancel'] } });
    const pin = (asked as { question: { pin: string } }).question.pin;
    expect(store.state().steps.lonely).toBeDefined();
    ctx.commands.setPicks([{ kind: 'step', id: 'expand' }]);   // the picks change after the question: the pin wins
    expect(done(await call(ctx, 'delete_picked', {}, 'Cancel', pin)).ok).toBe(false);
    expect(store.state().steps.lonely).toBeDefined();
    expect(done(await call(ctx, 'delete_picked', {}, 'Delete', pin)).ok).toBe(true);
    expect(store.state().steps.lonely).toBeUndefined();
    expect(store.state().steps.expand).toBeDefined();
    expect(store.state().steps.fetch!.nextStepIds).toEqual([]);
    store.undo();
    expect(store.state().steps.lonely).toBeDefined();
    expect(store.state().steps.fetch!.nextStepIds).toEqual(['expand']);
  });

  it('delete_picked takes a picked triangle with the rest, as one ghosting change; a running one stops it all [user, 2026-11-23]', async () => {
    const live = liveStub();
    live.known([]);
    const { ctx, store } = setup(live);
    ctx.commands.setPicks([{ kind: 'workflow', id: 'daily' }, { kind: 'step', id: 'lonely' }]);
    const asked = await call(ctx, 'delete_picked');
    expect(asked).toMatchObject({ kind: 'ask', question: { text: 'Delete 1 workflow, 1 step?' } });
    expect(done(await call(ctx, 'delete_picked', {}, 'Delete', (asked as { question: { pin: string } }).question.pin)).ok).toBe(true);
    expect(store.state().workflows.daily).toBeUndefined();
    expect(store.state().steps.lonely).toBeUndefined();
    store.undo();
    live.known(['daily']);
    ctx.commands.setPicks([{ kind: 'workflow', id: 'daily' }, { kind: 'step', id: 'lonely' }]);
    const out = done(await call(ctx, 'delete_picked')); // refused before the question is asked
    expect(out.ok).toBe(false);
    expect(out.result).toContain('daily is running — stop it first');
    expect(store.state().steps.lonely).toBeDefined();
  });
});

describe('save', () => {
  it('with nothing unsaved says so and asks nothing', async () => {
    const { ctx, api } = setup();
    expect(done(await call(ctx, 'push'))).toMatchObject({ ok: true, result: expect.stringContaining('nothing to push') });
    expect(api.applyModel).not.toHaveBeenCalled();
  });

  it('asks first with the number of changes; Cancel sends nothing; Save runs saveBoard and reports Output', async () => {
    const { ctx, store, api } = setup();
    store.edit((b) => moveItems(b, [{ ref: { kind: 'step', id: 'expand' }, at: { x: 5, y: 5 } }]));
    expect(await call(ctx, 'push')).toMatchObject({ kind: 'ask', question: { choices: ['Push', 'Cancel'], text: expect.stringContaining('1 change') } });
    expect(api.applyModel).not.toHaveBeenCalled();
    expect(done(await call(ctx, 'push', {}, 'Cancel')).ok).toBe(false);
    expect(api.applyModel).not.toHaveBeenCalled();
    const o = done(await call(ctx, 'push', {}, 'Push'));
    expect(api.applyModel).toHaveBeenCalledTimes(1);
    expect(o.result).toContain('Pushed 1 change');
  });

  it('gives the page ghost ghost store the made ids (the same remap as the Save button)', async () => {
    const { ctx, store, api } = setup();
    const remap = vi.fn();
    ctx.ghosts = { ghosts: () => [], get: () => undefined, remove: vi.fn(), remap, moveGhosts: vi.fn(), subscribe: () => () => {} };
    api.applyModel.mockResolvedValue({ ok: true, value: { ok: true, applied: true, results: [], made: { tmp1: 'real1' } } });
    store.edit((b) => moveItems(b, [{ ref: { kind: 'step', id: 'expand' }, at: { x: 5, y: 5 } }]));
    done(await call(ctx, 'push', {}, 'Push'));
    expect(remap).toHaveBeenCalledWith({ tmp1: 'real1' });
  });
});

describe('the removed tools', () => {
  it('create_assignment, read_design and anything about frames are gone', async () => {
    const { ctx } = setup();
    for (const t of ['create_assignment', 'read_design', 'open_workflow']) expect(done(await call(ctx, t)).ok).toBe(false);
  });
});

describe('ghosts and the selection', () => {
  it('the board read never lists a ghost: a deleted triangle is gone from it though the page still shows its ghost', async () => {
    const live = liveStub();
    live.known([]);
    const { ctx, store } = setup(live);
    const ghosts = createGhostStore(store);
    ctx.ghosts = ghosts;
    const asked = await call(ctx, 'delete_workflow', { workflow_id: 'hourly' });
    done(await call(ctx, 'delete_workflow', {}, 'Delete', (asked as { question: { pin: string } }).question.pin));
    expect(ghosts.ghosts().some((g) => g.key === 'workflow:hourly')).toBe(true);
    const d = JSON.parse(done(await call(ctx, 'read_board')).result);
    expect(d.workflows.map((w: { id: string }) => w.id)).toEqual(['daily']);
    expect(JSON.stringify(d)).not.toContain('hourly');
    expect(JSON.parse(done(await call(ctx, 'list_workflows')).result).map((w: { id: string }) => w.id)).toEqual(['daily']);
  });

  it('pick takes the items as given: triangles picked together and mixed with other items; its triangles are the selected workflows', async () => {
    const { ctx } = setup();
    expect(done(await call(ctx, 'pick', { items: [{ kind: 'workflow', id: 'daily' }, { kind: 'workflow', id: 'hourly' }] })).ok).toBe(true);
    expect(ctx.commands.picks()).toEqual([{ kind: 'workflow', id: 'daily' }, { kind: 'workflow', id: 'hourly' }]);
    expect(done(await call(ctx, 'pick', { items: [{ kind: 'workflow', id: 'daily' }, { kind: 'step', id: 'fetch' }] })).ok).toBe(true);
    const picks = ctx.commands.picks();
    expect(picks).toEqual([{ kind: 'workflow', id: 'daily' }, { kind: 'step', id: 'fetch' }]);
    expect(withPicks({ workflows: ['hourly'], picks: [] }, picks)).toEqual({ workflows: ['daily'], picks });
  });
});

describe('set_field on a cache\'s items', () => {
  it('refuses items, pointing at the item tools, and leaves the cache as it was', async () => {
    const { ctx, store } = setup();
    const before = store.state().caches.c1;
    const o = done(await call(ctx, 'set_field', { kind: 'cache', id: 'c1', field: 'items', value: '{"usd":"3.7"}' }));
    expect(o.ok).toBe(false);
    expect(o.result).toContain('set_cache_items');
    expect(store.state().caches.c1).toBe(before);
  });
});

describe('acting on hidden items shows them [spec rule 14]', () => {
  it('connect between hidden steps reveals both and says so; read_board reveals nothing', async () => {
    const { ctx, reveals } = setup();
    await call(ctx, 'set_shown', { workflows: { none: true } });
    reveals.mockClear();
    const o = done(await call(ctx, 'connect', { from: 'expand', to: 'lonely' }));
    expect(reveals).toHaveBeenCalledWith([{ kind: 'step', id: 'expand' }, { kind: 'step', id: 'lonely' }]);
    expect(o.result).toMatch(/ · showed .+ to act on them$/);
    reveals.mockClear();
    await call(ctx, 'set_shown', { workflows: { none: true } });
    reveals.mockClear();
    const refused = done(await call(ctx, 'disconnect', { from: 'fetch', to: 'lonely' }));
    expect(refused.ok).toBe(false);
    expect(reveals).not.toHaveBeenCalled();
    expect(refused.result).not.toMatch(/showed/);
    const r = done(await call(ctx, 'read_board'));
    expect(reveals).not.toHaveBeenCalled();
    expect(r.result).not.toMatch(/showed/);
  });

  it('add_step and add_cache show what they made while No workflow is unticked, and say so', async () => {
    const { ctx, reveals } = setup();
    await call(ctx, 'set_shown', { workflows: { hide: ['no-workflow'] } });
    reveals.mockClear();
    const st = done(await call(ctx, 'add_step', { processor_id: 'p1' }));
    expect(reveals).toHaveBeenCalledWith([{ kind: 'step', id: 'n1' }]);
    expect(st.result).toMatch(/ · showed steps in no workflow to act on them$/);
    expect(ctx.commands.shown().hiddenWorkflows).toEqual([]);
    await call(ctx, 'set_shown', { workflows: { hide: ['no-workflow'] } });
    reveals.mockClear();
    const c = done(await call(ctx, 'add_cache', { name: 'fx', root: 'fx' }));
    expect(reveals).toHaveBeenCalledWith([{ kind: 'cache', id: 'n2' }]);
    expect(c.result).toMatch(/ · showed steps in no workflow to act on them$/);
    // a refused add shows nothing
    await call(ctx, 'set_shown', { workflows: { hide: ['no-workflow'] } });
    reveals.mockClear();
    expect(done(await call(ctx, 'add_step', { processor_id: 'nope' })).ok).toBe(false);
    expect(reveals).not.toHaveBeenCalled();
  });
});

describe('the Schemas mode cards (2026-11-26): the chat does what the user\'s own clicks can do', () => {
  // schemaBoard: sx (input) and sc (config) are wired through p1, which steps run; sh is held by p2, which no step uses; so is an orphan
  const showSchemas = (c: ReturnType<typeof setup>['ctx']) => c.commands.setShown({ ...c.commands.shown(), shownSchemas: Object.keys(c.store.state().schemas) });
  const onSchemas = () => { const s = setup(); s.store.load(schemaBoard()); return s; };

  it('set_shown hides by group and shows by name', async () => {
    const { ctx } = onSchemas();
    ctx.commands.setPicks([{ kind: 'schema', id: 'so' }, { kind: 'step', id: 'fetch' }]);
    const o = done(await call(ctx, 'set_shown', { workflows: { hide: ['stopped', 'no-workflow'] }, schemas: { show: ['orphan', 'ORDERS-IN'] } }));
    expect(o.ok).toBe(true);
    expect(o.action).toBe('show');
    expect(o.result).toBe('0 of 2 workflows shown · schemas: 2 shown');
    expect(ctx.commands.shown().hiddenWorkflows).toEqual(['daily', 'hourly', 'no-workflow']);
    expect(ctx.commands.shown().shownSchemas).toEqual(['so', 'sx']);
    expect(done(await call(ctx, 'set_shown', { workflows: { show: ['Daily'] }, schemas: { none: true } })).result).toBe('1 of 2 workflows shown · schemas: off');
    expect(ctx.commands.picks()).toEqual([{ kind: 'step', id: 'fetch' }]);
  });

  it('set_shown caches: unticks by name or id, says how many are ticked; read_shown gives the rows', async () => {
    const { ctx } = onSchemas();
    const ids = Object.keys(ctx.store.state().caches);
    const first = ctx.store.state().caches[ids[0]!]!;
    const o = done(await call(ctx, 'set_shown', { caches: { hide: [first.name.toUpperCase()] } }));
    expect(o.ok).toBe(true);
    expect(ctx.commands.shown().hiddenCaches).toEqual([first.id]);
    expect(o.result).toContain(`· ${ids.length - 1} of ${ids.length} caches ticked ·`);
    const rows = JSON.parse(done(await call(ctx, 'read_shown')).result.replace(/^[^{]*/, ''));
    expect(rows.caches.find((x: { id: string }) => x.id === first.id)).toMatchObject({ shown: false, blocked: false });
    expect(done(await call(ctx, 'set_shown', { caches: { all: true } })).result).not.toContain('caches');
    expect(ctx.commands.shown().hiddenCaches).toEqual([]);
    expect(done(await call(ctx, 'set_shown', { caches: { show: ['nope'] } })).ok).toBe(false);
  });

  it('set_shown with only unknown entries changes nothing and fails; some unknown are listed', async () => {
    const { ctx } = onSchemas();
    const bad = done(await call(ctx, 'set_shown', { workflows: { hide: ['nope'] }, schemas: { show: ['zzz'] } }));
    expect(bad.ok).toBe(false);
    expect(bad.result).toMatch(/nothing changed.*nope, zzz/);
    expect(ctx.commands.shown()).toEqual({ hiddenWorkflows: [], shownSchemas: [], schemaGroupsAll: [], hiddenCaches: [] });
    const some = done(await call(ctx, 'set_shown', { workflows: { hide: ['daily', 'nope'] } }));
    expect(some.ok).toBe(true);
    expect(some.result).toBe('1 of 2 workflows shown · schemas: off · unknown: nope');
    expect(done(await call(ctx, 'set_shown', {})).ok).toBe(false);
    expect(done(await call(ctx, 'set_shown', { workflows: { all: 'yes' } })).ok).toBe(false);
  });

  it('set_shown order: all then none then show then hide', async () => {
    const { ctx } = onSchemas();
    await call(ctx, 'set_shown', { workflows: { all: true, none: true, show: ['daily'] }, schemas: { all: true, hide: ['held'] } });
    expect(ctx.commands.shown().hiddenWorkflows).toEqual(['hourly', 'no-workflow']);
    expect(ctx.commands.shown().shownSchemas).toEqual(['so', 'sc', 'sx']);
    await call(ctx, 'set_shown', { workflows: { show: ['hourly'], hide: ['hourly'] } });
    expect(ctx.commands.shown().hiddenWorkflows).toEqual(['no-workflow', 'hourly']);
  });

  it('read_shown lists rows with groups and shown', async () => {
    const { ctx, live } = onSchemas();
    live.known(['daily']);
    await call(ctx, 'set_shown', { workflows: { hide: ['hourly'] }, schemas: { show: ['held'] } });
    const r = JSON.parse(done(await call(ctx, 'read_shown')).result) as { workflows: { id: string; group: string; shown: boolean }[]; schemas: { id: string; group: string; shown: boolean }[]; schemasMode: string };
    expect(r.workflows.map((w) => [w.id, w.group, w.shown])).toEqual([['daily', 'running', true], ['hourly', 'stopped', false], ['no-workflow', 'none', true]]);
    expect(r.schemas.map((x) => [x.id, x.group, x.shown])).toEqual([['so', 'orphan', false], ['sh', 'held', true], ['sc', 'wired', false], ['sx', 'wired', false]]);
    expect(r.schemasMode).toBe('on');
  });

  it('list_workflows and read_board mark shown', async () => {
    const { ctx } = onSchemas();
    await call(ctx, 'set_shown', { workflows: { hide: ['hourly'] } });
    const lw = JSON.parse(done(await call(ctx, 'list_workflows')).result) as { id: string; shown: boolean }[];
    expect(lw.map((w) => [w.id, w.shown])).toEqual([['daily', true], ['hourly', false]]);
    const rb = JSON.parse(done(await call(ctx, 'read_board')).result) as { steps: { id: string; shown: boolean }[]; caches: { id: string; shown: boolean }[]; workflows: { id: string; shown: boolean }[]; schemas: { id: string; shown: boolean }[] };
    expect(rb.workflows.map((w) => w.shown)).toEqual([true, false]);
    expect(rb.steps.every((st) => st.shown)).toBe(true);
    await call(ctx, 'set_shown', { workflows: { hide: ['daily'] } });
    const again = JSON.parse(done(await call(ctx, 'read_board')).result) as typeof rb;
    expect(again.steps.map((st) => [st.id, st.shown])).toEqual([['fetch', false], ['expand', false], ['lonely', true]]);
    expect(again.caches[0]!.shown).toBe(false);
    expect(again.schemas.every((x) => x.shown === false)).toBe(true);
  });

  it('pick takes schema cards and processor cards only while the mode is on, and only a processor no step uses', async () => {
    const { ctx } = onSchemas();
    const off = done(await call(ctx, 'pick', { items: [{ kind: 'schema', id: 'so' }] }));
    expect(off.ok).toBe(false);
    expect(off.result).toMatch(/Schemas mode is off.*set_shown/);
    showSchemas(ctx);
    expect(done(await call(ctx, 'pick', { items: [{ kind: 'schema', id: 'so' }, { kind: 'processor', id: 'p2' }] })).ok).toBe(true);
    expect(ctx.commands.picks()).toEqual([{ kind: 'schema', id: 'so' }, { kind: 'processor', id: 'p2' }]);
    const used = done(await call(ctx, 'pick', { items: [{ kind: 'processor', id: 'p1' }] }));
    expect(used.ok).toBe(false);
    expect(used.result).toMatch(/has no card: only a processor no step uses/);
    expect(done(await call(ctx, 'pick', { items: [{ kind: 'schema', id: 'nope' }] })).result).toBe('no schema nope on the board');
  });

  it('move_blocks moves schema and processor cards, their place only, in one history step', async () => {
    const { ctx, store } = onSchemas();
    expect(done(await call(ctx, 'move_blocks', { blocks: [{ kind: 'schema', id: 'so', x: 1, y: 2 }] })).result).toMatch(/Schemas mode is off/);
    showSchemas(ctx);
    const before = store.state();
    expect(done(await call(ctx, 'move_blocks', { blocks: [{ kind: 'schema', id: 'so', x: 1300, y: 420 }, { kind: 'processor', id: 'p2', x: 950, y: 520 }] })).ok).toBe(true);
    expect(store.state().schemas.so!.at).toEqual({ x: 1300, y: 420 });
    expect(store.state().processors.p2!.at).toEqual({ x: 950, y: 520 });
    expect({ ...store.state().schemas.so!, at: null }).toEqual({ ...before.schemas.so!, at: null });
    store.undo();
    expect(store.state().schemas.so!.at).toEqual(before.schemas.so!.at);
    expect(store.state().processors.p2!.at).toEqual(before.processors.p2!.at);
  });

  it('move_blocks on a card not drawn shows it first: its own row, or the first schema a processor card holds [spec rule 14]', async () => {
    const { ctx, reveals } = onSchemas();
    await call(ctx, 'set_shown', { schemas: { show: ['sx'] } });
    reveals.mockClear();
    const o = done(await call(ctx, 'move_blocks', { blocks: [{ kind: 'schema', id: 'so', x: 1300, y: 420 }, { kind: 'processor', id: 'p2', x: 950, y: 520 }] }));
    expect(o.ok).toBe(true);
    expect(reveals).toHaveBeenCalledWith([{ kind: 'schema', id: 'so' }, { kind: 'processor', id: 'p2' }]);
    expect([...ctx.commands.shown().shownSchemas].sort()).toEqual(['sh', 'so', 'sx']);
    expect(o.result).toMatch(/ · showed old-copy 1\.0\.0, held-out 1\.0\.0 to act on them$/);
  });

  it('read_board and list_schemas: a schema is shown when drawn, ticked when its row is (a wired one needs a shown step) [spec rule 13]', async () => {
    const { ctx, api } = onSchemas();
    api.listSchemas!.mockResolvedValue({ ok: true, value: Object.values(schemaBoard().schemas) });
    await call(ctx, 'set_shown', { workflows: { none: true }, schemas: { show: ['sx', 'so'] } });
    const rb = JSON.parse(done(await call(ctx, 'read_board')).result) as { schemas: { id: string; shown: boolean; ticked: boolean }[] };
    const row = (id: string) => rb.schemas.find((x) => x.id === id)!;
    expect([row('sx').shown, row('sx').ticked]).toEqual([false, true]);
    expect([row('so').shown, row('so').ticked]).toEqual([true, true]);
    expect([row('sh').shown, row('sh').ticked]).toEqual([false, false]);
    const ls = JSON.parse(done(await call(ctx, 'list_schemas')).result) as { id: string; shown: boolean; ticked: boolean }[];
    expect(ls.filter((x) => x.id === 'sx' || x.id === 'so').map((x) => [x.id, x.shown, x.ticked])).toEqual([['sx', false, true], ['so', true, true]]);
  });

  it('delete_picked deletes orphan schemas picked alone, naming them, and refuses every other card with its reason', async () => {
    const { ctx, store } = onSchemas();
    showSchemas(ctx);
    ctx.commands.setPicks([{ kind: 'schema', id: 'so' }]);
    const asked = await call(ctx, 'delete_picked');
    expect(asked.kind).toBe('ask');
    if (asked.kind !== 'ask') return;
    expect(asked.question.text).toBe('Delete 1 orphan schema?');
    const out = done(await call(ctx, 'delete_picked', {}, 'Delete', asked.question.pin));
    expect(out.ok).toBe(true);
    expect(out.result).toBe('deleted 1 orphan schema');
    expect(store.state().schemas.so).toBeUndefined();

    const refused = async (picks: Parameters<typeof ctx.commands.setPicks>[0]) => {
      const s = onSchemas(); showSchemas(s.ctx); s.ctx.commands.setPicks(picks);
      const o = done(await call(s.ctx, 'delete_picked'));
      expect(o.ok).toBe(false);
      expect(s.store.state().schemas).toEqual(schemaBoard().schemas);
      return o.result;
    };
    expect(await refused([{ kind: 'schema', id: 'sx' }])).toMatch(/schema orders-in 1\.0\.0 is wired \(used by step .*fetch.*\): only an orphan schema can be deleted/);
    expect(await refused([{ kind: 'schema', id: 'sh' }])).toBe('schema held-out 1.0.0 is held by processor idle-proc 2.0.0, which no step uses: only an orphan schema can be deleted');
    expect(await refused([{ kind: 'processor', id: 'p2' }])).toBe('processor idle-proc 2.0.0 is never deleted: Acto does not change, copy or delete a processor');
    expect(await refused([{ kind: 'schema', id: 'so' }, { kind: 'step', id: 'fetch' }])).toBe('orphan schemas are deleted on their own: pick them without other items');
  });

  it('copy refuses a pick with a schema or processor card (no Copy on schemas; a processor is never copied)', async () => {
    const { ctx } = onSchemas();
    showSchemas(ctx);
    ctx.commands.setPicks([{ kind: 'schema', id: 'so' }, { kind: 'step', id: 'fetch' }]);
    const o = done(await call(ctx, 'copy'));
    expect(o.ok).toBe(false);
    expect(o.result).toBe('schemas and processors are never copied: pick only workflows, steps or caches');
  });

  it('read_board gives the mode, every schema with its state, users and place, and the processor cards', async () => {
    const { ctx } = onSchemas();
    const read = () => call(ctx, 'read_board').then((o) => JSON.parse(done(o).result) as { schemasMode: string; schemas: { id: string; state: string; usedBy: { stepId: string; slot: string }[]; heldBy: { processorId: string }[]; at: unknown }[]; processorCards: { id: string; holds: { schemaId: string; slot: string }[] }[] });
    expect((await read()).schemasMode).toBe('off');
    showSchemas(ctx);
    const r = await read();
    expect(r.schemasMode).toBe('on');
    const by = Object.fromEntries(r.schemas.map((s) => [s.id, s]));
    expect(Object.fromEntries(r.schemas.map((s) => [s.id, s.state]))).toEqual({ sx: 'wired', sc: 'wired', sh: 'held', so: 'orphan' });
    expect(by.sx!.usedBy.map((u) => u.slot)).toContain('input');
    expect(by.sh!.heldBy).toEqual([{ processorId: 'p2', slot: 'output' }]);
    expect(by.so!.at).toEqual({ x: 1200, y: 400 });
    expect(r.processorCards).toEqual([expect.objectContaining({ id: 'p2', holds: [{ schemaId: 'sh', slot: 'output' }] })]);
  });
});
