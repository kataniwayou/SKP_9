import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { ApiResult } from '../api/client';
import { FakeConnection, snap } from '../test/fakeHub';
import { createLiveStore, MAX_HELD, POLL_MS, RETRY_MS } from './liveClient';
import { statusOf } from './liveState';

const flush = () => vi.advanceTimersByTimeAsync(0);
const wf = (workflowId: string, running: boolean, sequence: number) => ({ workflowId, running, sequence });

function setup({ live = [] as string[], hub = true } = {}) {
  const conns: FakeConnection[] = [];
  const answer = { live: { ok: true, value: live } as ApiResult<unknown> };
  const api = {
    listLive: vi.fn(async () => answer.live),
    listLiveness: vi.fn(async (): Promise<ApiResult<unknown>> => ({ ok: true, value: [] })),
  };
  const store = createLiveStore({ api, hub: hub ? () => { const c = new FakeConnection(); conns.push(c); return c; } : null });
  const changes: { workflowId: string; running: boolean }[] = [];
  store.onWorkflowChange((c) => changes.push(...c));
  return { store, conns, api, answer, changes, conn: () => conns.at(-1)! };
}

/** Started, connected, the first snapshot answered. */
async function connected(running: string[] = [], seq = 5) {
  const t = setup();
  t.store.start();
  t.conn().starting.resolve();
  await flush();
  t.conn().snapshots.shift()!.resolve(snap(seq, running));
  await flush();
  return t;
}

beforeEach(() => { vi.useFakeTimers(); });
afterEach(() => { vi.useRealTimers(); });

describe('the liveness store and its hub connection (2026-10-10)', () => {
  it('connects at start, takes a snapshot, and applies changes in sequence; it does not poll while connected', async () => {
    const t = await connected(['a']);
    expect(t.store.getState().connection).toBe('connected');
    expect(statusOf(t.store.getState(), 'a')).toBe('running');
    t.conn().emit('workflowLive', wf('b', true, 6));
    t.conn().emit('workflowLive', wf('a', false, 7));
    expect(t.store.getState().seq).toBe(7);
    expect(t.changes).toEqual([{ workflowId: 'b', running: true }, { workflowId: 'a', running: false }]);
    await vi.advanceTimersByTimeAsync(3 * POLL_MS);
    expect(t.api.listLive).toHaveBeenCalledTimes(1);   // only the one poll while it was connecting
  });

  it('ignores a change it already has (sequence at or below its own)', async () => {
    const t = await connected(['a']);
    t.conn().emit('workflowLive', wf('a', false, 5));
    expect(statusOf(t.store.getState(), 'a')).toBe('running');
    expect(t.conn().snapshots).toHaveLength(0);
  });

  it('a gap in the sequence takes a snapshot; held changes after it are applied in order, older ones skipped', async () => {
    const t = await connected(['a']);
    t.conn().emit('workflowLive', wf('b', true, 8));   // 6 and 7 missed
    expect(t.conn().snapshots).toHaveLength(1);
    expect(statusOf(t.store.getState(), 'b')).toBe('stopped');
    t.conn().emit('workflowLive', wf('c', true, 10));
    t.conn().emit('workflowLive', wf('d', true, 9));
    t.conn().snapshots.shift()!.resolve(snap(8, ['a', 'b']));   // includes 8
    await flush();
    const s = t.store.getState();
    expect(s.seq).toBe(10);
    expect(['a', 'b', 'c', 'd'].map((id) => statusOf(s, id))).toEqual(['running', 'running', 'running', 'running']);
    expect(t.changes).toEqual([{ workflowId: 'b', running: true }, { workflowId: 'd', running: true }, { workflowId: 'c', running: true }]);
  });

  it('a gap still open after the snapshot takes another', async () => {
    const t = await connected();
    t.conn().emit('workflowLive', wf('b', true, 9));
    t.conn().snapshots.shift()!.resolve(snap(7));
    await flush();
    expect(t.conn().snapshots).toHaveLength(1);
    t.conn().snapshots.shift()!.resolve(snap(9, ['b']));
    await flush();
    expect(statusOf(t.store.getState(), 'b')).toBe('running');
  });

  it('the monitor known again takes a snapshot; unknown shows unknown', async () => {
    const t = await connected(['a']);
    t.conn().emit('monitorStatus', { known: false, reason: 'redis', sequence: 6 });
    expect(statusOf(t.store.getState(), 'a')).toBe('unknown');
    t.conn().emit('monitorStatus', { known: true, reason: null, sequence: 7 });
    expect(t.conn().snapshots).toHaveLength(1);
    t.conn().snapshots.shift()!.resolve(snap(7, []));
    await flush();
    expect(statusOf(t.store.getState(), 'a')).toBe('stopped');
    expect(t.changes).toEqual([{ workflowId: 'a', running: false }]);
  });

  it('falls back to one poll every 5 s while reconnecting, logs changes from polls, and a fresh snapshot replaces polled state on reconnect', async () => {
    const t = await connected(['a']);
    const before = t.api.listLive.mock.calls.length;
    t.conn().lose();
    expect(t.store.getState().connection).toBe('reconnecting');
    t.answer.live = { ok: true, value: ['a', 'b'] };
    await flush();
    expect(t.api.listLive.mock.calls.length).toBe(before + 1);
    expect(statusOf(t.store.getState(), 'b')).toBe('running');
    await vi.advanceTimersByTimeAsync(POLL_MS);
    expect(t.api.listLive.mock.calls.length).toBe(before + 2);
    expect(t.api.listLiveness.mock.calls.length).toBe(t.api.listLive.mock.calls.length);
    expect(t.changes).toEqual([{ workflowId: 'b', running: true }]);

    t.conn().regain();
    expect(t.store.getState().connection).toBe('connected');
    t.conn().snapshots.shift()!.resolve(snap(20, ['b']));
    await flush();
    expect(statusOf(t.store.getState(), 'a')).toBe('stopped');
    expect(t.store.getState().seq).toBe(20);
    await vi.advanceTimersByTimeAsync(3 * POLL_MS);
    expect(t.api.listLive.mock.calls.length).toBe(before + 2);   // polling stopped
  });

  it('a poll answer that lands once connected is dropped', async () => {
    const t = setup();
    let release!: (v: ApiResult<unknown>) => void;
    t.api.listLive.mockImplementationOnce(() => new Promise((r) => { release = r; }));
    t.store.start();
    t.conn().starting.resolve();
    await flush();
    t.conn().snapshots.shift()!.resolve(snap(3, ['a']));
    await flush();
    release({ ok: true, value: [] });
    await flush();
    expect(statusOf(t.store.getState(), 'a')).toBe('running');
  });

  it('a failed start is offline: it polls, and tries again with backoff until it connects', async () => {
    const t = setup({ live: ['a'] });
    t.store.start();
    t.conn().starting.reject(new Error('refused'));
    await flush();
    expect(t.store.getState().connection).toBe('offline');
    expect(statusOf(t.store.getState(), 'a')).toBe('running');   // from the poll
    expect(t.conns).toHaveLength(1);
    await vi.advanceTimersByTimeAsync(RETRY_MS[1]!);
    expect(t.conns).toHaveLength(2);
    t.conn().starting.reject(new Error('refused'));
    await flush();
    await vi.advanceTimersByTimeAsync(RETRY_MS[2]! - 1);
    expect(t.conns).toHaveLength(2);
    await vi.advanceTimersByTimeAsync(1);
    expect(t.conns).toHaveLength(3);
    t.conn().starting.resolve();
    await flush();
    expect(t.store.getState().connection).toBe('connected');
    expect(t.conn().snapshots).toHaveLength(1);
  });

  it('a closed connection (reconnect gave up, or the server went away) opens a new one after a wait', async () => {
    const t = await connected();
    t.conn().close();
    expect(t.store.getState().connection).toBe('reconnecting');
    await vi.advanceTimersByTimeAsync(RETRY_MS[1]!);
    expect(t.conns).toHaveLength(2);
  });

  it('changes while reconnecting are not applied; changes before the first snapshot are held for it', async () => {
    const t = setup();
    t.store.start();
    t.conn().starting.resolve();
    await flush();
    t.conn().emit('workflowLive', wf('a', true, 6));   // the snapshot is on its way
    t.conn().snapshots.shift()!.resolve(snap(5));
    await flush();
    expect(statusOf(t.store.getState(), 'a')).toBe('running');
    t.conn().lose();
    t.conn().emit('workflowLive', wf('a', false, 7));
    expect(statusOf(t.store.getState(), 'a')).toBe('running');
  });

  it('with no hub it only polls, offline; stop ends polling and a late answer changes nothing', async () => {
    const t = setup({ hub: false, live: ['a'] });
    t.store.start();
    await flush();
    expect(t.store.getState().connection).toBe('offline');
    expect(statusOf(t.store.getState(), 'a')).toBe('running');
    t.store.stop();
    t.answer.live = { ok: true, value: [] };
    await vi.advanceTimersByTimeAsync(3 * POLL_MS);
    expect(t.api.listLive).toHaveBeenCalledTimes(1);
    expect(statusOf(t.store.getState(), 'a')).toBe('running');
  });

  it('stop closes the connection; start again opens a fresh one (StrictMode)', async () => {
    const t = await connected();
    const first = t.conn();
    t.store.stop();
    expect(first.stopped).toBe(true);
    t.store.start();
    expect(t.conns).toHaveLength(2);
    first.emit('workflowLive', wf('z', true, 6));   // the old connection's message
    expect(statusOf(t.store.getState(), 'z')).not.toBe('running');
  });

  it('reads hub messages defensively: no sequence, or the wrong shape, is ignored', async () => {
    const t = await connected();
    t.conn().emit('workflowLive', { workflowId: 'a', running: true });
    t.conn().emit('workflowLive', { workflowId: 7, running: true, sequence: 6 });
    t.conn().emit('processorLiveness', 'nonsense');
    expect(t.store.getState().seq).toBe(5);
    expect(t.conn().snapshots).toHaveLength(0);
  });

  // review 2026-10-10 (coordinator's repro scratchpad vt4/flap.test.ts)
  it('a drop while a poll is in flight runs one poll loop, and that late answer never overwrites a newer hub snapshot', async () => {
    const t = setup();
    const answers: ((v: ApiResult<unknown>) => void)[] = [];
    t.api.listLive.mockImplementation(() => new Promise((r) => { answers.push(r); }));
    t.store.start();                                   // connecting: poll 1 in flight
    t.conn().starting.resolve();
    await flush();
    t.conn().snapshots.shift()!.resolve(snap(5, ['a']));
    await flush();
    t.conn().lose();                                   // poll 2 starts while poll 1 is in flight
    await flush();
    expect(t.api.listLive).toHaveBeenCalledTimes(2);
    t.conn().regain();
    t.conn().snapshots.shift()!.resolve(snap(6, ['a']));
    await flush();
    t.conn().lose();                                   // poll 3; polls 1 and 2 were asked before snapshot 6
    await flush();
    for (const r of answers.splice(0, 2)) r({ ok: true, value: [] });   // stale: "a" stopped
    await flush();
    expect(statusOf(t.store.getState(), 'a')).toBe('running');
    expect(t.changes).toEqual([]);
    // one loop: only poll 3 re-arms
    answers.splice(0).forEach((r) => r({ ok: true, value: ['a'] }));
    await vi.advanceTimersByTimeAsync(POLL_MS);
    expect(t.api.listLive).toHaveBeenCalledTimes(4);
    answers.splice(0).forEach((r) => r({ ok: true, value: ['a'] }));
    await vi.advanceTimersByTimeAsync(POLL_MS);
    expect(t.api.listLive).toHaveBeenCalledTimes(5);
  });

  it('a snapshot it cannot read is asked for again with backoff; changes held meanwhile are applied after it', async () => {
    const t = setup();
    t.store.start();
    t.conn().starting.resolve();
    await flush();
    t.conn().snapshots.shift()!.resolve({ nonsense: true });
    await flush();
    t.conn().emit('workflowLive', { workflowId: 'a', running: true, sequence: 6 });
    expect(t.conn().snapshots).toHaveLength(0);
    await vi.advanceTimersByTimeAsync(RETRY_MS[1]!);
    expect(t.conn().snapshots).toHaveLength(1);
    t.conn().snapshots.shift()!.reject(new Error('timeout'));
    await vi.advanceTimersByTimeAsync(RETRY_MS[2]! - 1);
    expect(t.conn().snapshots).toHaveLength(0);
    await vi.advanceTimersByTimeAsync(1);
    t.conn().snapshots.shift()!.resolve(snap(5));
    await flush();
    expect(statusOf(t.store.getState(), 'a')).toBe('running');
    expect(t.store.getState().seq).toBe(6);
  });

  it('held changes are bounded: past MAX_HELD they are dropped and a fresh snapshot covers them', async () => {
    const t = await connected();
    t.conn().emit('workflowLive', { workflowId: 'x', running: true, sequence: 7 });   // gap: snapshot asked
    for (let i = 0; i < MAX_HELD + 5; i++) t.conn().emit('workflowLive', { workflowId: `w${i}`, running: true, sequence: 8 + i });
    t.conn().snapshots.shift()!.resolve(snap(7, ['x']));
    await flush();
    // the overflow asked for another snapshot instead of keeping everything
    expect(t.conn().snapshots).toHaveLength(1);
    t.conn().snapshots.shift()!.resolve(snap(8 + MAX_HELD + 4, ['x', 'w0']));
    await flush();
    expect(t.store.getState().seq).toBe(8 + MAX_HELD + 4);
    expect(statusOf(t.store.getState(), 'w0')).toBe('running');
  });

  it('the hub\'s periodic sequence takes a snapshot when this client missed the last change, and nothing when it did not', async () => {
    const t = await connected(['a']);
    t.conn().emit('livenessSequence', { sequence: 5 });
    expect(t.conn().snapshots).toHaveLength(0);
    t.conn().emit('livenessSequence', { sequence: 6 });   // change 6 never arrived
    expect(t.conn().snapshots).toHaveLength(1);
    t.conn().snapshots.shift()!.resolve(snap(6, []));
    await flush();
    expect(statusOf(t.store.getState(), 'a')).toBe('stopped');
    expect(t.changes).toEqual([{ workflowId: 'a', running: false }]);
  });
});

describe('refresh: Pull reads the actual live state [user, 2026-12-03]', () => {
  it('applies BaseAPI\'s GET answers while the hub is connected, over the hub\'s older snapshot, and reports the changes', async () => {
    const t = await connected(['a']);
    t.answer.live = { ok: true, value: ['B'] };
    t.api.listLiveness.mockResolvedValueOnce({ ok: true, value: [
      { processorId: 'P1', live: false, replicas: 1, healthy: 0, absent: 0, unhealthy: 1, stale: 0, malformed: 0 },
      { processorId: 'p2', live: true, replicas: 2, healthy: 2 },
    ] });
    const read = await t.store.refresh();
    expect(read).toEqual({ workflows: true, processors: true });
    const s = t.store.getState();
    expect(statusOf(s, 'a')).toBe('stopped');
    expect(statusOf(s, 'b')).toBe('running');
    expect(s.processors.get('p1')).toEqual({ live: false, healthy: 0, replicas: 1, reason: 'no healthy replica (1 checked: 0 absent, 1 unhealthy, 0 stale, 0 malformed)' });
    expect(s.processors.get('p2')?.live).toBe(true);
    expect(s.connection).toBe('connected');
    expect(s.seq).toBe(5);   // the hub's sequence is kept: later changes still apply in order
    expect(t.changes).toEqual([{ workflowId: 'b', running: true }, { workflowId: 'a', running: false }]);
    t.conn().emit('workflowLive', wf('a', true, 6));
    expect(statusOf(t.store.getState(), 'a')).toBe('running');
  });

  it('a half BaseAPI does not answer keeps what was known (not "unknown") and is reported unread', async () => {
    const t = await connected(['a']);
    t.answer.live = { ok: false, error: { kind: 'network', message: 'down' } };
    t.api.listLiveness.mockResolvedValueOnce({ ok: true, value: [{ processorId: 'p1', live: true, replicas: 1, healthy: 1 }] });
    expect(await t.store.refresh()).toEqual({ workflows: false, processors: true });
    const s = t.store.getState();
    expect(s.workflows).toBe('known');
    expect(statusOf(s, 'a')).toBe('running');
    expect(s.processors.get('p1')?.live).toBe(true);
  });

  it('turns an unknown state known when BaseAPI answers', async () => {
    const t = await connected(['a']);
    t.conn().emit('monitorStatus', { known: false, sequence: 6 });
    expect(statusOf(t.store.getState(), 'a')).toBe('unknown');
    t.answer.live = { ok: true, value: ['a'] };
    await t.store.refresh();
    expect(statusOf(t.store.getState(), 'a')).toBe('running');
    expect(t.store.getState().processorsKnown).toBe('known');
  });
});
