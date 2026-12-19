import { describe, expect, it } from 'vitest';
import { memoryStorage } from '../test/memoryStorage';
import type { Readings } from './derive';
import { moveSticky, readSticky, setSticky, stickyFace, stickyLabel, writeSticky } from './sticky';
import type { ProcessorMetrics } from './useMetrics';

const R = (over: Partial<Readings> = {}): Readings => ({
  waiting: 0, consumers: 1, waitingTrend: 0, waitingRise: 1, handled: 12, out: 12,
  parked15: 0, requeued15: 0, consumed15: 0, failed15: 0, sends15: 0, deadLetter: 0,
  workAvg: 0.01, workP95: 0.02, queueWaitP95: 0.01, memory: 1, memoryLimit: 2, memoryTrend: 0,
  restarts15: 0, gateOpen: true, copies: 1, ...over,
});
const pm = (r: Readings | null, state: ProcessorMetrics['state'] = 'live'): ProcessorMetrics => ({ state, readings: r, at: 1, staleSince: null });

describe('sticky storage', () => {
  it('reads nothing from empty, junk or a refusing storage, and drops non-ids and repeats', () => {
    expect(readSticky(null)).toEqual([]);
    expect(readSticky(memoryStorage({ 'acto.sticky': 'x' }))).toEqual([]);
    expect(readSticky(memoryStorage({ 'acto.sticky': '{"a":1}' }))).toEqual([]);
    expect(readSticky(memoryStorage({ 'acto.sticky': '["a",3,"","b","a"]' }))).toEqual(['a', 'b']);
    const throwing = { getItem: () => { throw new Error('x'); }, setItem: () => { throw new Error('x'); } } as unknown as Storage;
    expect(readSticky(throwing)).toEqual([]);
    expect(() => writeSticky(throwing, ['a'])).not.toThrow();
  });
  it('round-trips in order', () => {
    const st = memoryStorage();
    writeSticky(st, ['b', 'a']);
    expect(readSticky(st)).toEqual(['b', 'a']);
  });
  it('sticks at the end and unsticks', () => {
    expect(setSticky(['a', 'b'], 'c', true)).toEqual(['a', 'b', 'c']);
    expect(setSticky(['a', 'b'], 'a', true)).toEqual(['b', 'a']);
    expect(setSticky(['a', 'b'], 'a', false)).toEqual(['b']);
  });
  it('moves an entry before the one at the target, or last', () => {
    const ids = ['a', 'b', 'c'];
    expect(moveSticky(ids, 2, 0)).toEqual(['c', 'a', 'b']);
    expect(moveSticky(ids, 0, 3)).toEqual(['b', 'c', 'a']);
    expect(moveSticky(ids, 0, 2)).toEqual(['b', 'a', 'c']);
    expect(moveSticky(ids, 1, 1)).toEqual(ids);
    expect(moveSticky(ids, 1, 2)).toEqual(ids);
    expect(moveSticky(ids, 5, 0)).toEqual(ids);
  });
});

describe('sticky face', () => {
  it('says – with no data', () => {
    expect(stickyFace(undefined)).toEqual({ waiting: '–', handled: '–', tones: { waiting: 'grey', handled: 'grey' } });
    expect(stickyLabel('ff', undefined, false)).toBe('ff: no readings. Not running now');
  });
  it('falling behind: waiting red with ↑, rate green', () => {
    const p = pm(R({ waiting: 23, waitingTrend: 0.5, waitingRise: 3, handled: 12 }));
    expect(stickyFace(p)).toEqual({ waiting: '23 ↑', handled: '12/s', tones: { waiting: 'red', handled: 'green' } });
    expect(stickyLabel('ff', p, true)).toBe('ff: 23 waiting, rising; 12/s handled. Open Metrics');
  });
  it('stale keeps the values, grey', () => {
    const p = pm(R({ waiting: 23, waitingTrend: 0.5, handled: 12 }), 'stale');
    expect(stickyFace(p).tones).toEqual({ waiting: 'grey', handled: 'grey' });
    expect(stickyFace(p).waiting).toBe('23 ↑');
    expect(stickyLabel('ff', p, true)).toContain(', not current.');
  });
  it('idle is grey', () => {
    expect(stickyFace(pm(R({ waiting: 0, handled: 0 }))).tones).toEqual({ waiting: 'grey', handled: 'grey' });
  });
});
