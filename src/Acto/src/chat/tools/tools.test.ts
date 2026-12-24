import { afterEach, describe, expect, it, vi } from 'vitest';
import { moveItems, setEntryCron } from '../../design/edits';
import { TOOL_DEFS } from '../tools';
import { runPending } from '../../operate/runWorkflow';
import { liveStub } from '../../test/liveStub';
import { call, done, setup } from './testContext';

afterEach(() => { vi.useRealTimers(); runPending.clear('daily'); });

describe('reading tools', () => {
  it('list_workflows names each workflow with its state and what reaches it', async () => {
    const { ctx, store, live } = setup(liveStub());
    live.known(['daily']);
    store.edit((b) => moveItems(b, [{ ref: { kind: 'step', id: 'expand' }, at: { x: 5, y: 5 } }]));
    const rows = JSON.parse(done(await call(ctx, 'list_workflows')).result);
    expect(rows).toEqual([
      { id: 'daily', name: 'daily', version: '1.0.0', status: 'Running', shown: true, unsaved: true, saved: true, steps: 2 },
      { id: 'hourly', name: 'hourly', version: '1.0.0', status: 'Stopped', shown: true, unsaved: true, saved: true, steps: 2 },
    ]);
  });

  it('read_board gives the graph: steps, wires, caches and the triangles with entry steps, caches, cron, state and payloads', async () => {
    const { ctx } = setup();
    const d = JSON.parse(done(await call(ctx, 'read_board')).result);
    expect(d.steps.map((s: { id: string; next: string[] }) => [s.id, s.next])).toEqual([['fetch', ['expand']], ['expand', []], ['lonely', []]]);
    expect(d.steps[0].processor).toMatchObject({ id: 'p1', name: 'proc' });
    expect(d.caches).toEqual([{ id: 'c1', name: 'c1', version: '1.0.0', description: null, root: 'r', shown: true, item_count: 0, unsaved_items: { set: {}, removed: [] }, at: { x: 0, y: -100 } }]);
    expect(d.steps[0]).toHaveProperty('description');
    const daily = d.workflows.find((w: { id: string }) => w.id === 'daily');
    expect(daily).toMatchObject({ entrySteps: [{ id: 'fetch', cron: null }], caches: ['c1'], unsaved: false, saved: true, steps: ['fetch', 'expand'] });
    expect(daily).not.toHaveProperty('cronExpression');
    expect(daily.payloads).toEqual([{ assignmentId: 'a-daily-fetch', name: 'fetch-assignment', version: '1.0.0', description: null, stepId: 'fetch', payload: '{}', sharedWith: [] }]);
  });

  it('read_board description lists no workflow cron of the triangle', () => {
    const d = TOOL_DEFS.find((t) => t.name === 'read_board')!.description;
    expect(d).toContain('entry steps (id and its own cron');
    expect(d).not.toMatch(/fields, cron/);
  });

  it('readBoardShowsEntryCrons', async () => {
    const { ctx, store } = setup();
    store.edit((b) => setEntryCron(b, 'daily', 'fetch', '*/10 * * * * *'));
    const d = JSON.parse(done(await call(ctx, 'read_board')).result);
    expect(d.workflows.find((w: { id: string }) => w.id === 'daily').entrySteps).toEqual([{ id: 'fetch', cron: '*/10 * * * * *', fromPoint: 0, toPoint: 2 }]);
    expect(d.workflows.find((w: { id: string }) => w.id === 'hourly').entrySteps).toEqual([{ id: 'fetch', cron: null, fromPoint: 0, toPoint: 2 }]);
  });

  it('read_output gives the newest lines', async () => {
    const { ctx, output } = setup();
    for (let i = 0; i < 30; i++) output.log(`line ${i}`);
    expect(JSON.parse(done(await call(ctx, 'read_output')).result)).toHaveLength(20);
  });
});

describe('workflow tools', () => {
  it('an unknown workflow_id fails naming it and calls nothing', async () => {
    const { ctx, api, focus } = setup();
    for (const tool of ['start', 'stop', 'delete_workflow', 'set_entry', 'link_cache', 'set_payload']) {
      expect(done(await call(ctx, tool, { workflow_id: 'ghost', step_id: 'fetch', cache_id: 'c1', payload: '{}' }))).toMatchObject({ ok: false, result: 'no workflow ghost on the board' });
    }
    expect(api.startWorkflow).not.toHaveBeenCalled();
    expect(api.applyModel).not.toHaveBeenCalled();
    expect(focus).not.toHaveBeenCalled();
  });

  it('new_workflow makes an unsaved triangle at the free spot, logs the toolbox line; start on it is refused', async () => {
    const { ctx, store, output, focus, api } = setup();
    const o = done(await call(ctx, 'new_workflow'));
    expect(o.result).toContain('id n1');
    expect(store.state().workflows.n1).toMatchObject({ name: 'untitled', version: '1.0.0', at: { x: 700, y: 40 } });
    expect(output.lines().at(-1)).toMatchObject({ text: 'untitled created — it is stored only when you push', level: 'ok' });
    expect(focus).toHaveBeenCalledWith('n1');
    // refused before the question: a never-saved workflow cannot be started [user, 2026-11-23 rev 2]
    const s = done(await call(ctx, 'start', { workflow_id: 'n1' }));
    expect(s.ok).toBe(false);
    expect(s.result).toContain('untitled was never pushed: push it first');
    expect(api.startWorkflow).not.toHaveBeenCalled();
    expect(done(await call(ctx, 'new_workflow', { name: 'feed' })).result).toContain('workflow feed');
  });

  it('start asks first (user, 2026-11-18); Cancel sends nothing; Start sends the request and answers once the board shows it Running', async () => {
    vi.useFakeTimers();
    const live = liveStub(); live.known([]);
    const { ctx, api, focus } = setup(live);
    expect(await call(ctx, 'start', { workflow_id: 'daily' })).toEqual({ kind: 'ask', question: { text: 'Start daily?', choices: ['Start', 'Cancel'], pin: 'daily' } });
    expect(done(await call(ctx, 'start', { workflow_id: 'daily' }, 'Cancel', 'daily'))).toMatchObject({ ok: false, result: 'the user declined' });
    expect(api.startWorkflow).not.toHaveBeenCalled();
    let settled = false;
    const p = call(ctx, 'start', {}, 'Start', 'daily').then((o) => { settled = true; return o; });
    await vi.advanceTimersByTimeAsync(5000);
    expect(api.startWorkflow).toHaveBeenCalledWith('daily');
    expect(focus).toHaveBeenCalledWith('daily');
    expect(settled).toBe(false);
    live.known(['daily']);
    const o = done(await p);
    expect(o.ok).toBe(true);
    expect(o.result).toContain('start of daily: started, Running.');
    expect(runPending.get('daily')).toBeNull();
  });

  it('a start the board never confirms answers not confirmed after 30 s', async () => {
    vi.useFakeTimers();
    const live = liveStub(); live.known([]);
    const { ctx } = setup(live);
    const p = call(ctx, 'start', {}, 'Start', 'daily');
    await vi.advanceTimersByTimeAsync(30_000);
    const o = done(await p);
    expect(o.ok).toBe(true);
    expect(o.result).toContain('start of daily accepted but not confirmed after 30 s: read list_workflows.');
    expect(o.result).toContain('Start not confirmed');
  });

  it('a start already Running when the request answers resolves at once', async () => {
    const live = liveStub(); live.known(['daily']);
    const { ctx } = setup(live);
    expect(done(await call(ctx, 'start', {}, 'Start', 'daily')).result).toContain('start of daily: started, Running.');
  });

  it('a 422 cacheUpload is a failure whose text has each failed cache line', async () => {
    const live = liveStub(); live.known([]);
    const { ctx, api } = setup(live);
    const c = (cacheId: string) => ({ cacheId, root: 'r', expected: 10, written: 4, reason: 'OOM command not allowed' });
    api.startWorkflow!.mockResolvedValue({ ok: false, error: { kind: 'unprocessable', status: 422, detail: 'refused', problem: { gate: 'cacheUpload', offending: { workflowId: 'daily', caches: [c('c1'), c('c9')] } } } });
    const o = done(await call(ctx, 'start', {}, 'Start', 'daily'));
    expect(o.ok).toBe(false);
    expect(o.result.match(/did not upload to L2: 4 of 10 items written; OOM command not allowed/g)).toHaveLength(2);
  });

  it('stop asks first; Stop answers once the board shows it Stopped, Cancel sends nothing', async () => {
    vi.useFakeTimers();
    const live = liveStub(); live.known(['daily']);
    const { ctx, api } = setup(live);
    expect(await call(ctx, 'stop', { workflow_id: 'daily' })).toEqual({ kind: 'ask', question: { text: 'Stop daily?', choices: ['Stop', 'Cancel'], pin: 'daily' } });
    expect(done(await call(ctx, 'stop', { workflow_id: 'daily' }, 'Cancel', 'daily')).ok).toBe(false);
    expect(api.stopWorkflow).not.toHaveBeenCalled();
    let settled = false;
    const p = call(ctx, 'stop', {}, 'Stop', 'daily').then((o) => { settled = true; return o; });
    await vi.advanceTimersByTimeAsync(5000);
    expect(api.stopWorkflow).toHaveBeenCalledWith('daily');
    expect(settled).toBe(false);
    live.known([]);
    const o = done(await p);
    expect(o.ok).toBe(true);
    expect(o.result).toContain('stop of daily: stopped, Stopped.');
  });

  it('the start, stop and check_workflow descriptions tell the new behaviour', () => {
    const desc = (n: string) => TOOL_DEFS.find((t) => t.name === n)!.description;
    expect(desc('start')).toContain("It first uploads the workflow's caches to L2 (about 10 s per million rows, at most 4 min) and is refused while the workflow runs or is being started: stop it first. Answers once the board shows it Running, or that it was not confirmed.");
    expect(desc('stop')).toContain('Answers once the board shows it Stopped; start it again only after that.');
    expect(desc('check_workflow')).toContain('missing caches');
    expect(desc('check_workflow')).toContain('Answers every problem it can check, or that there is none.');
    expect(desc('check_workflow')).not.toContain('Answers every problem, or');
    expect(desc('check_workflow')).toContain('It cannot check the cache upload or whether the workflow runs: only a Start reports those.');
  });

  it('delete_workflow asks, then makes the workflow a ghost: nothing is sent, its steps stay, Undo brings it back [user, 2026-11-23]', async () => {
    const live = liveStub();
    live.known([]);
    const { ctx, api, store } = setup(live);
    const asked = await call(ctx, 'delete_workflow', { workflow_id: 'daily' });
    expect(asked).toMatchObject({ kind: 'ask', question: { text: 'Delete daily? It is a ghost until Save; its steps and caches stay.', choices: ['Delete', 'Cancel'], pin: 'daily' } });
    expect(done(await call(ctx, 'delete_workflow', { workflow_id: 'daily' }, 'Cancel', 'daily')).ok).toBe(false);
    expect(store.state().workflows.daily).toBeDefined();
    expect(done(await call(ctx, 'delete_workflow', {}, 'Delete', 'daily')).ok).toBe(true);
    expect(store.state().workflows.daily).toBeUndefined();
    expect(store.state().steps.fetch).toBeDefined();
    expect(api.applyModel).not.toHaveBeenCalled();
    expect(api.validateModel).not.toHaveBeenCalled();
    store.undo();
    expect(store.state().workflows.daily).toBeDefined();
  });

  it('delete_workflow refuses a running workflow and changes nothing', async () => {
    const live = liveStub();
    live.known(['daily']);
    const { ctx, store } = setup(live);
    const out = done(await call(ctx, 'delete_workflow', {}, 'Delete', 'daily'));
    expect(out.ok).toBe(false);
    expect(out.result).toContain('daily is running — stop it first');
    expect(store.state().workflows.daily).toBeDefined();
  });
});

describe('check_workflow (final review: Save no longer checks; this asks what a Start would refuse)', () => {
  it('answers every problem BaseAPI finds in the saved workflow, and refuses a never-saved one', async () => {
    const { ctx, api, store } = setup();
    api.validateWorkflow!.mockResolvedValue({ ok: true, value: { valid: false, problems: [
      { gate: 'cycle', title: 'Workflow contains a cycle', detail: 'a -> a', offending: { stepChain: ['fetch', 'expand', 'fetch'] } },
      { gate: 'missingPayload', title: 'Step has no payload its config schema requires', detail: 'handler', offending: { workflowId: 'daily', stepId: 'expand', required: ['handler'] } }] } });
    const out = done(await call(ctx, 'check_workflow', { workflow_id: 'daily' }));
    expect(out.ok).toBe(true);
    expect(api.validateWorkflow).toHaveBeenCalledWith('daily');
    // the same precise wording as Output's Start problem lines [user, 2026-12-01]
    expect(out.result).toContain('its steps run in a loop: step fetch-orders 1.0.0 [id fetch] → step expand 1.0.0 [id expand] → step fetch-orders 1.0.0 [id fetch]. Fix: delete one wire of that loop');
    expect(out.result).toContain('step expand 1.0.0 [id expand] has no payload in this workflow');
    expect(out.result).toContain('requires: handler. Fix: add a payload on step expand 1.0.0 [id expand] in this workflow with handler');
    store.edit((b) => ({ ...b, workflows: { ...b.workflows, fresh: { ...b.workflows.hourly!, id: 'fresh', name: 'fresh', updatedAt: null } } }));
    expect(done(await call(ctx, 'check_workflow', { workflow_id: 'fresh' })).result).toContain('fresh was never pushed: push it first');
  });
});

describe('start of a never-saved workflow', () => {
  it('is refused before the question: save it first [user, 2026-11-23 rev 2]', async () => {
    const { ctx, api, store } = setup();
    store.edit((b) => ({ ...b, workflows: { ...b.workflows, fresh: { ...b.workflows.hourly!, id: 'fresh', name: 'fresh', updatedAt: null } } }));
    const out = done(await call(ctx, 'start', { workflow_id: 'fresh' }));
    expect(out.ok).toBe(false);
    expect(out.result).toContain('fresh was never pushed: push it first');
    expect(api.startWorkflow).not.toHaveBeenCalled();
  });
});

describe('history tools', () => {
  it('undo and redo act on the one board history', async () => {
    const { ctx, store } = setup();
    expect(done(await call(ctx, 'undo')).ok).toBe(false);
    store.edit((b) => moveItems(b, [{ ref: { kind: 'step', id: 'expand' }, at: { x: 5, y: 5 } }]));
    expect(done(await call(ctx, 'undo')).ok).toBe(true);
    expect(store.state().steps.expand!.at).toEqual({ x: 400, y: 200 });
    expect(done(await call(ctx, 'redo')).ok).toBe(true);
    expect(store.state().steps.expand!.at).toEqual({ x: 5, y: 5 });
  });
});
