import { afterEach, describe, expect, it, vi } from 'vitest';
import type { ApiResult, StudioApi } from '../api/client';
import type { BoardState } from '../design/board';
import { board } from '../design/boardFixtures';
import type { BoardStore } from '../design/boardStore';
import { liveStub } from '../test/liveStub';
import { createOutputStore } from '../output/outputStore';
import { RUN_TIMEOUT_MS, runPending, runWorkflow } from './runWorkflow';

/** A board holding workflow w1 (and w2) named `name`: in BaseAPI unless `base` is null, changed on the board when `unsaved`. */
function entry(name: string, base: object | null, unsaved = false) {
  const b = board();
  const row = { ...b.workflows.daily!, name };
  const saved: BoardState = { ...b, workflows: base === null ? {} : { w1: { ...row, id: 'w1' }, w2: { ...row, id: 'w2' } } };
  const now: BoardState = { ...b, workflows: { w1: { ...row, id: 'w1', description: unsaved ? 'changed' : null }, w2: { ...row, id: 'w2' } } };
  return { saved, now };
}
const storeOf = (e: { saved: BoardState; now: BoardState }) => ({ base: () => e.saved, state: () => e.now, setProblems: vi.fn() }) as unknown as BoardStore;
const apiOf = (answer: ApiResult<null>) => {
  const call = vi.fn(async () => answer);
  const validateWorkflow = vi.fn(async () => ({ ok: true, value: { valid: true, problems: [] } }));
  return { api: { startWorkflow: call, stopWorkflow: call, validateWorkflow } as unknown as StudioApi, call };
};
const ok: ApiResult<null> = { ok: true, value: null };
const texts = (o: ReturnType<typeof createOutputStore>) => o.lines().map((l) => [l.level, l.text]);

describe('runWorkflow', () => {
  // the orchestration rules are checked at Start only [user, 2026-11-23 rev 2]: a refusal shows every problem and the count
  const refusedWith = (problems: object[] | null) => {
    const startWorkflow = vi.fn(async () => ({ ok: false, error: { kind: 'unprocessable', status: 422, detail: 'Workflow contains a cycle', problem: null } }));
    const validateWorkflow = vi.fn(async () => (problems === null
      ? { ok: false, error: { kind: 'network', status: 0, message: 'down' } }
      : { ok: true, value: { valid: false, problems } }));
    return { api: { startWorkflow, validateWorkflow } as unknown as StudioApi, validateWorkflow };
  };
  it('a refused Start lists every problem from the workflow check and sets the count', async () => {
    const { api, validateWorkflow } = refusedWith([
      { gate: 'cycle', title: 'Workflow contains a cycle', detail: 'a -> b -> a', offending: { stepChain: ['fetch', 'expand', 'fetch'] } },
      { gate: 'missingPayload', title: 'Step has no payload its config schema requires', detail: 'step s: handler', offending: { workflowId: 'w1', stepId: 'expand', required: ['handler'] } }]);
    const store = storeOf(entry('orders', {})); const o = createOutputStore(null);
    expect(await runWorkflow(api, store, o, liveStub(), 'w1', 'start', () => undefined)).toBe('failed');
    expect(validateWorkflow).toHaveBeenCalledWith('w1');
    expect(o.lines().map((l) => l.text)).toEqual([
      'orders: Start requested',
      "Start refused · workflow orders 1.0.0 [id w1] — Workflow contains a cycle. Fix: correct every problem the workflow's check lists, push, then start it again",
      // each problem names its rows from the board, each with its id [user, 2026-12-01]
      'Start problem · workflow orders 1.0.0 [id w1] — its steps run in a loop: step fetch-orders 1.0.0 [id fetch] → step expand 1.0.0 [id expand] → step fetch-orders 1.0.0 [id fetch]. Fix: delete one wire of that loop, push, then start the workflow again',
      'Start problem · workflow orders 1.0.0 [id w1] — step expand 1.0.0 [id expand] has no payload in this workflow, but the config schema of processor proc 1.0.0 [id p1] requires: handler. Fix: add a payload on step expand 1.0.0 [id expand] in this workflow with handler; push, then start the workflow again']);
    expect(o.lines().slice(1).every((l) => l.level === 'error')).toBe(true);
    expect(store.setProblems).toHaveBeenCalledWith('w1', 2);
  });
  const startRefused = (problem: object, validateProblems: object[] = []) => {
    const startWorkflow = vi.fn(async () => ({ ok: false, error: { kind: 'unprocessable', status: 422, detail: 'refused', problem } }));
    const validateWorkflow = vi.fn(async () => ({ ok: true, value: { valid: validateProblems.length === 0, problems: validateProblems } }));
    return { startWorkflow, validateWorkflow } as unknown as StudioApi;
  };
  it("the start's own cacheUpload refusal logs one Start problem per cache, plus Validate's, and counts them all", async () => {
    const c = (cacheId: string) => ({ cacheId, root: 'r', expected: 10, written: 4, reason: 'connection reset' });
    const api = startRefused({ gate: 'cacheUpload', offending: { workflowId: 'w1', caches: [c('c1'), c('c2')] } },
      [{ gate: 'cycle', title: 'Workflow contains a cycle', detail: 'a -> a' }]);
    const store = storeOf(entry('orders', {})); const o = createOutputStore(null);
    await runWorkflow(api, store, o, liveStub(), 'w1', 'start', () => undefined);
    const lines = o.lines().map((l) => l.text);
    expect(lines.filter((t) => t.startsWith('Start problem')).length).toBe(3);
    expect(lines.filter((t) => t.includes('did not upload to L2: 4 of 10 items written; connection reset')).length).toBe(2);
    expect(store.setProblems).toHaveBeenCalledWith('w1', 3);
  });
  it('a workflowRunning refusal logs it is running and counts 1', async () => {
    const api = startRefused({ gate: 'workflowRunning', offending: { workflowId: 'w1' } });
    const store = storeOf(entry('orders', {})); const o = createOutputStore(null);
    await runWorkflow(api, store, o, liveStub(), 'w1', 'start', () => undefined);
    expect(o.lines().map((l) => l.text).filter((t) => t.startsWith('Start problem')))
      .toEqual(['Start problem · workflow orders 1.0.0 [id w1] — it is running. Fix: stop it first, then try again']);
    expect(store.setProblems).toHaveBeenCalledWith('w1', 1);
  });
  it("a refused Start's first line names the fix of a start-only gate, not the workflow's check [final review minor]", async () => {
    const first = async (problem: object) => {
      const store = storeOf(entry('orders', {})); const o = createOutputStore(null);
      await runWorkflow(startRefused(problem), store, o, liveStub(), 'w1', 'start', () => undefined);
      return o.lines().map((l) => l.text).find((t) => t.startsWith('Start refused'));
    };
    const c = { cacheId: 'c1', root: 'r', expected: 10, written: 4, reason: 'connection reset' };
    expect(await first({ gate: 'cacheUpload', offending: { workflowId: 'w1', caches: [c] } }))
      .toBe('Start refused · workflow orders 1.0.0 [id w1] — refused. Fix: correct each failed cache below, then start the workflow again');
    expect(await first({ gate: 'workflowRunning', detail: "Workflow 'w1' is running: stop it first, then start it again.", offending: { workflowId: 'w1' } }))
      .toBe('Start refused · workflow orders 1.0.0 [id w1] — refused. Fix: stop it first, then try again');
    expect(await first({ gate: 'workflowRunning', detail: "Workflow 'w1' is being started already.", offending: { workflowId: 'w1' } }))
      .toBe('Start refused · workflow orders 1.0.0 [id w1] — refused. Fix: wait for that start to finish (yours: the chat cannot do this)');
  });
  it('a refusal while it is being started already logs that, and the user waits', async () => {
    const api = startRefused({ gate: 'workflowRunning', detail: "Workflow 'w1' is being started already.", offending: { workflowId: 'w1' } });
    const store = storeOf(entry('orders', {})); const o = createOutputStore(null);
    await runWorkflow(api, store, o, liveStub(), 'w1', 'start', () => undefined);
    expect(o.lines().map((l) => l.text).filter((t) => t.startsWith('Start problem')))
      .toEqual(['Start problem · workflow orders 1.0.0 [id w1] — it is being started already. Fix: wait for that start to finish (yours: the chat cannot do this)']);
  });
  it('a workflow edited while its refused Start is being checked gets no count (it would describe the stored version) [review minor]', async () => {
    const { api } = refusedWith([{ gate: 'cycle', title: 'Workflow contains a cycle', detail: 'a -> a' }]);
    const e = entry('orders', {});
    let now = e.now;
    const store = { base: () => e.saved, state: () => now, setProblems: vi.fn() } as unknown as BoardStore;
    (api.validateWorkflow as ReturnType<typeof vi.fn>).mockImplementationOnce(async () => {
      now = { ...now, workflows: { ...now.workflows, w1: { ...now.workflows.w1!, description: 'edited meanwhile' } } };
      return { ok: true, value: { valid: false, problems: [{ gate: 'cycle', title: 'Workflow contains a cycle', detail: 'a -> a' }] } };
    });
    await runWorkflow(api, store, createOutputStore(null), liveStub(), 'w1', 'start', () => undefined);
    expect(store.setProblems).not.toHaveBeenCalled();
  });
  it('a refused Start whose workflow check fails keeps only the refusal line and sets no count', async () => {
    const { api } = refusedWith(null);
    const store = storeOf(entry('orders', {})); const o = createOutputStore(null);
    await runWorkflow(api, store, o, liveStub(), 'w1', 'start', () => undefined);
    expect(o.lines().map((l) => l.text)).toEqual(['orders: Start requested', "Start refused · workflow orders 1.0.0 [id w1] — Workflow contains a cycle. Fix: correct every problem the workflow's check lists, push, then start it again"]);
    expect(store.setProblems).not.toHaveBeenCalled();
  });
  it('an accepted Start clears the count', async () => {
    const { api } = apiOf(ok); const store = storeOf(entry('orders', {})); const o = createOutputStore(null);
    expect(await runWorkflow(api, store, o, liveStub(), 'w1', 'start', () => undefined)).toBe('requested');
    expect(store.setProblems).toHaveBeenCalledWith('w1', 0);
  });

  it('refuses a never-saved workflow without a request', async () => {
    const { api, call } = apiOf(ok); const o = createOutputStore(null);
    expect(await runWorkflow(api, storeOf(entry('new-workflow-1', null)), o, liveStub(), 'w1', 'start')).toBe('refused');
    expect(call).not.toHaveBeenCalled();
    expect(o.lines()[0]!.text).toBe('new-workflow-1: not saved yet — BaseAPI has no such workflow');
  });
  it('a Start after layout-only edits (a move, a wire bend) gives no unsaved-changes warning', async () => {
    const { api } = apiOf(ok); const o = createOutputStore(null);
    const e = entry('orders', {});
    const fetch = e.now.steps.fetch!;
    const now: BoardState = { ...e.now, workflows: { ...e.now.workflows, w1: { ...e.now.workflows.w1!, at: { x: 80, y: 0 } } },
      steps: { ...e.now.steps, fetch: { ...fetch, at: { x: 280, y: 200 }, bends: { expand: { x: 5, y: 5 } } } } };
    expect(await runWorkflow(api, storeOf({ saved: e.saved, now }), o, liveStub(), 'w1', 'start', () => undefined)).toBe('requested');
    expect(o.lines().map((l) => l.text)).toEqual(['orders: Start requested']);
  });
  it('an unsaved Start says so first, then requests', async () => {
    const { api, call } = apiOf(ok); const o = createOutputStore(null);
    expect(await runWorkflow(api, storeOf(entry('orders', {}, true)), o, liveStub(), 'w1', 'start', () => undefined)).toBe('requested');
    expect(call).toHaveBeenCalledWith('w1');
    expect(o.lines().map((l) => l.text)).toEqual([
      'orders: started the saved workflow; your unsaved changes are not part of this run', 'orders: Start requested']);
  });
  it('a 422 is a failure with the reason BaseAPI gave', async () => {
    const { api } = apiOf({ ok: false, error: { kind: 'unprocessable', status: 422, detail: 'processor liveness: x is not live', problem: null } });
    const o = createOutputStore(null);
    expect(await runWorkflow(api, storeOf(entry('orders', {})), o, liveStub(), 'w1', 'start')).toBe('failed');
    expect(texts(o).at(-1)).toEqual(['error', "Start refused · workflow orders 1.0.0 [id w1] — processor liveness: x is not live. Fix: correct every problem the workflow's check lists, push, then start it again"]);
  });
  it('a network error is a failure', async () => {
    const { api } = apiOf({ ok: false, error: { kind: 'network', message: 'down' } });
    const o = createOutputStore(null);
    expect(await runWorkflow(api, storeOf(entry('orders', {})), o, liveStub(), 'w1', 'stop')).toBe('failed');
    expect(texts(o).at(-1)).toEqual(['error', 'Stop failed · workflow orders 1.0.0 [id w1] — Network error: down. Fix: stop it again once BaseAPI answers']);
  });
  it('reports an accepted start that is still not running after the timeout', async () => {
    const live = liveStub(); live.known([]);
    const { api } = apiOf(ok); const o = createOutputStore(null);
    let run: () => void = () => undefined; let ms = 0;
    await runWorkflow(api, storeOf(entry('orders', {})), o, live, 'w1', 'start', (r, m) => { run = r; ms = m; });
    expect(ms).toBe(RUN_TIMEOUT_MS);
    run();
    expect(texts(o).at(-1)).toEqual(['error', 'Start not confirmed · workflow orders 1.0.0 [id w1] — accepted, but it is still not running after 30 s. Fix: read its state; start it again if it is still not running']);
  });
  it('says nothing when the live state agreed by then', async () => {
    const live = liveStub(); live.known([]);
    const { api } = apiOf(ok); const o = createOutputStore(null);
    let run: () => void = () => undefined;
    await runWorkflow(api, storeOf(entry('orders', {})), o, live, 'w1', 'start', (r) => { run = r; });
    live.known(['w1']); run();
    expect(o.lines().map((l) => l.text)).toEqual(['orders: Start requested']);
  });
  it('a stop that is still running is reported', async () => {
    const live = liveStub(); live.known(['w1']);
    const { api } = apiOf(ok); const o = createOutputStore(null);
    let run: () => void = () => undefined;
    await runWorkflow(api, storeOf(entry('orders', {})), o, live, 'w1', 'stop', (r) => { run = r; });
    run();
    expect(texts(o).at(-1)).toEqual(['error', 'Stop not confirmed · workflow orders 1.0.0 [id w1] — accepted, but it is still not stopped after 30 s. Fix: read its state; stop it again if it is still not stopped']);
  });
  it('a Start overtaken by a Stop before its timer says nothing about the Start', async () => {
    const live = liveStub(); live.known([]);
    const { api } = apiOf(ok); const o = createOutputStore(null);
    const runs: (() => void)[] = [];
    await runWorkflow(api, storeOf(entry('orders', {})), o, live, 'w1', 'start', (r) => { runs.push(r); });
    await runWorkflow(api, storeOf(entry('orders', {})), o, live, 'w1', 'stop', (r) => { runs.push(r); });
    runs.forEach((r) => r());
    expect(texts(o).filter(([level]) => level === 'error')).toEqual([]);
  });
  it('a press on another workflow does not silence this one', async () => {
    const live = liveStub(); live.known([]);
    const { api } = apiOf(ok); const o = createOutputStore(null);
    const runs: (() => void)[] = [];
    await runWorkflow(api, storeOf(entry('orders', {})), o, live, 'w1', 'start', (r) => { runs.push(r); });
    await runWorkflow(api, storeOf(entry('billing', {})), o, live, 'w2', 'stop', (r) => { runs.push(r); });
    runs.forEach((r) => r());
    expect(texts(o).filter(([level]) => level === 'error')).toEqual([['error', 'Start not confirmed · workflow orders 1.0.0 [id w1] — accepted, but it is still not running after 30 s. Fix: read its state; start it again if it is still not running']]);
  });
  it.each([['checking'], ['unknown']] as const)('a live set still %s by then says it could not be confirmed', async (k) => {
    const live = liveStub(); live.known([]);
    const { api } = apiOf(ok); const o = createOutputStore(null);
    let run: () => void = () => undefined;
    await runWorkflow(api, storeOf(entry('orders', {})), o, live, 'w1', 'start', (r) => { run = r; });
    live.set({ workflows: k }); run();
    expect(texts(o).at(-1)).toEqual(['error', 'Start not confirmed · workflow orders 1.0.0 [id w1] — accepted, but it could not be confirmed after 30 s. Fix: read its state; start it again if it is still not running']);
  });
});

describe('runPending', () => {
  afterEach(() => { runPending.clear('w1'); runPending.clear('w2'); });
  const deferred = () => {
    let release: (a: ApiResult<null>) => void = () => undefined;
    const answer = new Promise<ApiResult<null>>((r) => { release = r; });
    const call = vi.fn(() => answer);
    return { api: { startWorkflow: call, stopWorkflow: call, validateWorkflow: vi.fn(async () => ({ ok: true, value: { valid: true, problems: [] } })) } as unknown as StudioApi, release };
  };
  const flush = () => new Promise((r) => setTimeout(r, 0));
  it('a start is pending during the request and until the live store reports running', async () => {
    const live = liveStub(); live.known([]);
    const { api, release } = deferred();
    const done = runWorkflow(api, storeOf(entry('orders', {})), createOutputStore(null), live, 'w1', 'start', () => undefined);
    expect(runPending.get('w1')).toBe('start');
    release(ok); await done;
    expect(runPending.get('w1')).toBe('start');
    live.known(['w1']);
    expect(runPending.get('w1')).toBeNull();
  });
  it('clears at once when the live store already reports the wanted state after the answer', async () => {
    const live = liveStub(); live.known(['w1']);
    await runWorkflow(apiOf(ok).api, storeOf(entry('orders', {})), createOutputStore(null), live, 'w1', 'start', () => undefined);
    expect(runPending.get('w1')).toBeNull();
  });
  it('a stop is pending until stopped', async () => {
    const live = liveStub(); live.known(['w1']);
    await runWorkflow(apiOf(ok).api, storeOf(entry('orders', {})), createOutputStore(null), live, 'w1', 'stop', () => undefined);
    expect(runPending.get('w1')).toBe('stop');
    live.known([]);
    expect(runPending.get('w1')).toBeNull();
  });
  it('clears on a 422', async () => {
    const api = { startWorkflow: vi.fn(async () => ({ ok: false, error: { kind: 'unprocessable', status: 422, detail: 'no', problem: null } })), validateWorkflow: vi.fn(async () => ({ ok: false, error: { kind: 'network', status: 0, message: 'x' } })) } as unknown as StudioApi;
    await runWorkflow(api, storeOf(entry('orders', {})), createOutputStore(null), liveStub(), 'w1', 'start', () => undefined);
    expect(runPending.get('w1')).toBeNull();
  });
  it('is never set for a never-saved workflow', async () => {
    await runWorkflow(apiOf(ok).api, storeOf(entry('orders', null)), createOutputStore(null), liveStub(), 'w1', 'start', () => undefined);
    expect(runPending.get('w1')).toBeNull();
  });
  it('clears in the timeout callback', async () => {
    const live = liveStub(); live.known([]);
    let run: () => void = () => undefined;
    await runWorkflow(apiOf(ok).api, storeOf(entry('orders', {})), createOutputStore(null), live, 'w1', 'start', (r) => { run = r; });
    expect(runPending.get('w1')).toBe('start');
    run();
    expect(runPending.get('w1')).toBeNull();
  });
  it('a newer press owns the entry; the older one neither clears it nor leaks its subscription', async () => {
    const subs = new Set<() => void>();
    const live = liveStub(); live.known([]);
    const base = live.subscribe;
    live.subscribe = (l) => { const u = base(l); subs.add(l); return () => { subs.delete(l); u(); }; };
    const runs: (() => void)[] = [];
    await runWorkflow(apiOf(ok).api, storeOf(entry('orders', {})), createOutputStore(null), live, 'w1', 'start', (r) => { runs.push(r); });
    await runWorkflow(apiOf(ok).api, storeOf(entry('orders', {})), createOutputStore(null), live, 'w1', 'start', (r) => { runs.push(r); });
    expect(subs.size).toBe(1);
    runs[0]!();
    expect(runPending.get('w1')).toBe('start');
    live.known(['w1']);
    expect(runPending.get('w1')).toBeNull();
    expect(subs.size).toBe(0);
  });
  it('aRejectedRequestClearsThePendingEntry', async () => {
    const api = { startWorkflow: vi.fn(async () => { throw new Error('socket closed'); }), validateWorkflow: vi.fn() } as unknown as StudioApi;
    await expect(runWorkflow(api, storeOf(entry('orders', {})), createOutputStore(null), liveStub(), 'w1', 'start', () => undefined)).rejects.toThrow('socket closed');
    expect(runPending.get('w1')).toBeNull();
  });
  it('subscribers hear each change and version moves', async () => {
    const l = vi.fn(); const off = runPending.subscribe(l); const v = runPending.version();
    runPending.set('w1', 'start'); runPending.clear('w1');
    expect(l).toHaveBeenCalledTimes(2); expect(runPending.version()).toBe(v + 2);
    off(); runPending.set('w1', 'stop'); expect(l).toHaveBeenCalledTimes(2);
    await flush();
  });
});
