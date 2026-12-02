import { describe, expect, it } from 'vitest';
import { schemaBoard } from '../design/boardFixtures';
import { ID_MARK } from './failure';
import { named, problemParts, splitStartProblem, START_ONLY_GATES, withRefs } from './problemLines';

const G1 = '11111111-2222-3333-4444-555555555555';

/** schemaBoard with fetch on p1 (config schema orders-cfg) and expand on p3, which takes `xin`; p1 outputs `xout`. */
function b() {
  const s = schemaBoard();
  s.processors.p1 = { ...s.processors.p1!, outputSchemaId: 'xout' };
  s.processors.p3 = { ...s.processors.p1!, id: 'p3', name: 'expander', version: '3.1.0', inputSchemaId: 'xin', outputSchemaId: null, configSchemaId: null };
  s.steps.expand = { ...s.steps.expand!, processorId: 'p3' };
  s.schemas.xout = { ...s.schemas.sx!, id: 'xout', name: 'orders-out', version: '1.2.0' };
  s.schemas.xin = { ...s.schemas.sx!, id: 'xin', name: 'raw-orders', version: '2.0.0' };
  return [s];
}

/** Every `[id …]` in the text names a row the board holds, or is marked not on the board. */
const ids = (t: string) => [...t.matchAll(ID_MARK)].map((m) => m[1]);

describe('precise start problem lines [user, 2026-12-01]', () => {
  it('missing payload: names the step, its processor, its config schema and the required fields, each with its id', () => {
    const p = problemParts({ gate: 'missingPayload', title: 'Step has no payload its config schema requires', offending: { workflowId: 'daily', stepId: 'fetch', required: ['handler', 'topic'] } }, b(), 'daily');
    expect(p.reason).toBe("step fetch-orders 1.0.0 [id fetch] has no payload in this workflow, but the config schema orders-cfg 1.0.0 [id sc] of processor proc 1.0.0 [id p1] requires: handler, topic");
    expect(p.fix).toBe('add a payload on step fetch-orders 1.0.0 [id fetch] in this workflow with handler, topic; push, then start the workflow again');
    expect(p.reason).not.toMatch(/Step has no payload its config schema requires/);
  });
  it('schema edge: names the wire, both processors and both schemas', () => {
    const p = problemParts({ gate: 'schemaEdge', offending: { parentStepId: 'fetch', childStepId: 'expand' } }, b(), 'daily');
    expect(p.reason).toBe('on the wire step fetch-orders 1.0.0 [id fetch] → step expand 1.0.0 [id expand], processor proc 1.0.0 [id p1] outputs schema orders-out 1.2.0 [id xout] but processor expander 3.1.0 [id p3] takes schema raw-orders 2.0.0 [id xin]');
    expect(ids(p.fix)).toEqual(['expand', 'xin', 'xout']);
  });
  it('cycle: names every step of the loop', () => {
    const p = problemParts({ gate: 'cycle', offending: { stepChain: ['fetch', 'expand', 'fetch'] } }, b(), 'daily');
    expect(p.reason).toBe('its steps run in a loop: step fetch-orders 1.0.0 [id fetch] → step expand 1.0.0 [id expand] → step fetch-orders 1.0.0 [id fetch]');
  });
  it('payload off its schema: names the payload, its step, the processor, the schema and each error, ids in errors named too', () => {
    const p = problemParts({ gate: 'payloadConfigSchema', offending: { assignmentId: 'a-daily-fetch', errors: ['/maxReadings: not allowed', "Config schema 'sc' is not valid"] } }, b(), 'daily');
    expect(p.reason).toBe("payload fetch-assignment 1.0.0 [id a-daily-fetch] on step fetch-orders 1.0.0 [id fetch] does not fit the config schema orders-cfg 1.0.0 [id sc] of processor proc 1.0.0 [id p1]: /maxReadings: not allowed; Config schema 'sc' is not valid");
  });
  it('liveness: names the processor and the steps of this workflow that run it; the fix is the user\'s', () => {
    const p = problemParts({ gate: 'processorLiveness', offending: { procId: 'p1', reason: '0 of 1 replicas healthy' } }, b(), 'daily');
    expect(p.reason).toBe('processor proc 1.0.0 [id p1], run by step fetch-orders 1.0.0 [id fetch], is not live: 0 of 1 replicas healthy');
    expect(p.by).toBe('user');
  });
  it('a row not on the board keeps its id and says so; a name is never guessed', () => {
    const p = problemParts({ gate: 'missingStep', offending: { parentStepId: 'fetch', missingChildId: 'gone' } }, b(), 'daily');
    expect(p.reason).toBe('step fetch-orders 1.0.0 [id fetch] has a wire to step [id gone], which BaseAPI does not have');
    expect(named(b(), 'steps', 'nope')).toBe('step [id nope] (not on the board)');
  });
  it('an unknown gate or a problem without its ids falls back to BaseAPI\'s words, with board ids named', () => {
    const s = b(); s[0]!.steps[G1] = { ...s[0]!.steps.fetch!, id: G1, name: 'norm-b' };
    const p = problemParts({ gate: 'brandNew', title: 'Something', detail: `Step '${G1}' broke` }, s, 'daily');
    expect(p.reason).toBe(`Something: Step norm-b 1.0.0 [id ${G1}] broke`);
  });
});

describe('withRefs', () => {
  it('names a board row by its id and leaves an unknown id and an [id] mark alone', () => {
    const s = b(); s[0]!.schemas[G1] = { ...s[0]!.schemas.sx!, id: G1, name: 'analyst-config', version: '3.0.0' };
    expect(withRefs(`schema '${G1}' is frozen`, s)).toBe(`schema analyst-config 3.0.0 [id ${G1}] is frozen`);
    expect(withRefs(`[id ${G1}] x`, s)).toBe(`[id ${G1}] x`);
    expect(withRefs('row 99999999-2222-3333-4444-555555555555 gone', s)).toBe('row 99999999-2222-3333-4444-555555555555 gone');
  });
  it('missing cache: names each cache the board holds, and one it does not', () => {
    const boards = b(); boards[0]!.caches.c1 = { ...boards[0]!.caches.c1!, name: 'orders-cache' };
    const p = problemParts({ gate: 'missingCache', offending: { workflowId: 'daily', cacheIds: ['c1', 'gone'] } }, boards, 'daily');
    expect(p.reason).toBe('it is bound to cache orders-cache 1.0.0 [id c1], cache [id gone] (not on the board), which BaseAPI does not have');
    expect(p.fix).toBe('unbind that cache from the workflow; push, then start the workflow again');
  });
  const upload = (reason: string) => ({ gate: 'cacheUpload', offending: { workflowId: 'daily', caches: [{ cacheId: 'c1', root: 'r', expected: 50000, written: 41200, reason }] } });
  it('cache upload out of memory: says how far it got, and the user frees Redis memory', () => {
    const boards = b(); boards[0]!.caches.c1 = { ...boards[0]!.caches.c1!, name: 'orders-cache' };
    const p = problemParts(upload('Redis refused the write: out of memory'), boards, 'daily');
    expect(p.reason).toBe('cache orders-cache 1.0.0 [id c1] did not upload to L2: 41200 of 50000 items written; Redis refused the write: out of memory');
    expect(p.fix).toBe('free Redis memory or shrink the cache, then start the workflow again');
    expect(p.by).toBe('user');
  });
  it('cache upload for another reason: start again, no by', () => {
    const p = problemParts(upload('connection reset'), b(), 'daily');
    expect(p.fix).toBe('start the workflow again');
    expect(p.by).toBeUndefined();
  });
  it('a cacheUpload problem splits into one per cache; any other stays whole', () => {
    const c = (cacheId: string) => ({ cacheId, root: 'r', expected: 2, written: 1, reason: 'x' });
    const split = splitStartProblem({ gate: 'cacheUpload', title: 't', offending: { workflowId: 'w', caches: [c('a'), c('b')] } });
    expect(split.map((q) => q.offending)).toEqual([{ workflowId: 'w', caches: [c('a')] }, { workflowId: 'w', caches: [c('b')] }]);
    const other = { gate: 'cycle' };
    expect(splitStartProblem(other)).toEqual([other]);
    expect(START_ONLY_GATES).toEqual(['cacheUpload', 'workflowRunning']);
  });
  it('workflowRunning: a running workflow is stopped first; one being started already is waited for, by the user', () => {
    const running = problemParts({ gate: 'workflowRunning', detail: "Workflow 'daily' is running: stop it first, then start it again.", offending: { workflowId: 'daily' } }, b(), 'daily');
    expect(running).toEqual({ reason: 'it is running', fix: 'stop it first, then try again' });
    const starting = problemParts({ gate: 'workflowRunning', detail: "Workflow 'daily' is being started already.", offending: { workflowId: 'daily' } }, b(), 'daily');
    expect(starting).toEqual({ reason: 'it is being started already', fix: 'wait for that start to finish', by: 'user' });
  });
});
