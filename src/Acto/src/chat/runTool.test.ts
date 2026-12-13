import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { fakeApi } from '../board/testApi';
import { createBoardStore } from '../design/boardStore';
import { oneWorkflow } from '../design/boardFixtures';
import { createOutputStore } from '../output/outputStore';
import { liveStub } from '../test/liveStub';
import { runTool } from './runTool';
import { DESTRUCTIVE, TOOL_DEFS, toolsForModel } from './tools';
import { workflowArg, type ToolContext, type ToolOutcome } from './toolTypes';

function context(): ToolContext {
  const output = createOutputStore(null);
  const store = createBoardStore(output, null);
  store.load(oneWorkflow());
  return {
    store, api: fakeApi(), output, live: liveStub(),
    commands: { focus: vi.fn(), setPicks: vi.fn(), picks: () => [], newWorkflowAt: () => ({ x: 0, y: 0 }), shown: () => ({ hiddenWorkflows: [], shownSchemas: [], schemaGroupsAll: [], hiddenCaches: [] }), setShown: vi.fn(), reveal: vi.fn(), takeRevealed: () => [] },
    processors: () => [], caches: () => [], session: null, newId: () => 'n1',
  };
}

const done = (o: ToolOutcome) => { if (o.kind !== 'done') throw new Error('asked'); return o; };

describe('workflowArg', () => {
  it('names a workflow on the board by its id', () => {
    expect(workflowArg(context(), { workflow_id: 'wf1' })).toEqual({ id: 'wf1', name: 'orders' });
  });

  it('a workflow id that is gone or never existed is an error naming it, with no side effect (Review Focus 3)', () => {
    const ctx = context();
    const before = Object.keys(ctx.store.state().workflows);
    expect(workflowArg(ctx, { workflow_id: 'nope' })).toEqual({ error: 'no workflow nope on the board' });
    ctx.store.dropWorkflow('wf1');
    expect(workflowArg(ctx, { workflow_id: 'wf1' })).toEqual({ error: 'no workflow wf1 on the board' });
    expect(before).toHaveLength(1);
  });

  it('a missing or non-text id is an error too', () => {
    expect(workflowArg(context(), {})).toEqual({ error: 'no workflow (none given) on the board' });
    expect(workflowArg(context(), { workflow_id: 7 })).toEqual({ error: 'no workflow 7 on the board' });
  });
});

// the real tools are set aside while a test puts its own in
let realTools: typeof TOOL_DEFS = [];
const setAsideReal = () => { realTools = TOOL_DEFS.splice(0, TOOL_DEFS.length); };
const putBackReal = () => { TOOL_DEFS.splice(0, TOOL_DEFS.length, ...realTools); };

describe('the tool list', () => {
  beforeEach(setAsideReal);
  afterEach(putBackReal);

  it('is empty with none added, and the destructive ones are named', () => {
    expect(TOOL_DEFS).toEqual([]);
    expect(toolsForModel()).toEqual([]);
    expect([...DESTRUCTIVE].sort()).toEqual(['delete_picked', 'delete_workflow', 'keep_mine', 'push', 'remove_assignment', 'start', 'stop', 'take_stored']);
  });

  it('is sent to the model as it is at the time, OpenAI style', () => {
    TOOL_DEFS.push({ name: 'x', description: 'd', parameters: { type: 'object' }, run: async () => ({ kind: 'done', ok: true, result: '', action: '', entries: [] }) });
    expect(toolsForModel()).toEqual([{ type: 'function', function: { name: 'x', description: 'd', parameters: { type: 'object' } } }]);
  });
});

describe('runTool', () => {
  beforeEach(setAsideReal);
  afterEach(putBackReal);

  it('a name that is no tool is a failed result naming it', async () => {
    expect(done(await runTool(context(), { id: 'c', name: 'nope', arguments: '{}' }))).toMatchObject({ ok: false, result: 'there is no tool named nope' });
  });

  it('arguments that are not a JSON object are a failed result', async () => {
    TOOL_DEFS.push({ name: 'x', description: '', parameters: {}, run: async () => ({ kind: 'done', ok: true, result: 'ran', action: 'x', entries: [] }) });
    expect(done(await runTool(context(), { id: 'c', name: 'x', arguments: '{"workflow_id": "wf' }))).toMatchObject({ ok: false, result: expect.stringMatching(/not valid JSON/) });
    expect(done(await runTool(context(), { id: 'c', name: 'x', arguments: '[1]' }))).toMatchObject({ ok: false, result: 'the arguments of x must be a JSON object' });
    expect(done(await runTool(context(), { id: 'c', name: 'x', arguments: '' }))).toMatchObject({ ok: true, result: 'ran' });
  });

  it('a tool that throws is a failed result, not a crash', async () => {
    TOOL_DEFS.push({ name: 'boom', description: '', parameters: {}, run: async () => { throw new Error('kaput'); } });
    expect(done(await runTool(context(), { id: 'c', name: 'boom', arguments: '{}' }))).toMatchObject({ ok: false, result: 'boom failed: kaput', action: 'boom failed' });
  });

  it('passes the answer and the pinned workflow on', async () => {
    const run = vi.fn(async () => ({ kind: 'done' as const, ok: true, result: '', action: '', entries: [] }));
    TOOL_DEFS.push({ name: 'x', description: '', parameters: {}, run });
    const ctx = context();
    await runTool(ctx, { id: 'c', name: 'x', arguments: '{"a":1}' }, 'Yes', 'wf1');
    expect(run).toHaveBeenCalledWith(ctx, { a: 1 }, 'Yes', 'wf1');
  });

  it('connect on a hidden step shows its workflow and says so; reveals the user caused are not reported', async () => {
    let revealed = ['by-the-user'];
    const ctx = context();
    ctx.commands.takeRevealed = () => revealed.splice(0);
    TOOL_DEFS.push({ name: 'connect', description: '', parameters: {}, run: async () => { revealed.push('ems-export'); return { kind: 'done', ok: true, result: 'connected a to b', action: 'connect a > b', entries: [] }; } });
    const o = done(await runTool(ctx, { id: 'c', name: 'connect', arguments: '{}' }));
    expect(o.result).toBe('connected a to b · showed ems-export to act on them');
    expect(o.action).toBe('connect a > b · showed ems-export to act on them');
    expect(done(await runTool(ctx, { id: 'c', name: 'connect', arguments: '{}' })).result).toMatch(/showed ems-export to act/);
    TOOL_DEFS.splice(0, 1, { name: 'read', description: '', parameters: {}, run: async () => ({ kind: 'done', ok: true, result: 'r', action: 'r', entries: [] }) });
    revealed = ['x', 'y'];
    expect(done(await runTool(ctx, { id: 'c', name: 'read', arguments: '{}' })).result).toBe('r');
  });
});
