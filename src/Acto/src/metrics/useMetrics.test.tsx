import { act, renderHook } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { Readings } from './derive';
import { PromError } from './prom';
import { useMetrics } from './useMetrics';

const ready = vi.fn();
const fetchR = vi.fn();
vi.mock('./prom', async (orig) => ({
  ...(await orig<typeof import('./prom')>()),
  promReady: (...a: unknown[]) => ready(...a),
  fetchReadings: (...a: unknown[]) => fetchR(...a),
}));

const R = (waiting: number) => ({ waiting } as Readings);
const adv = (ms: number) => act(async () => { await vi.advanceTimersByTimeAsync(ms); });
const flush = () => adv(0);

beforeEach(() => {
  vi.useFakeTimers();
  vi.setSystemTime(1_000_000);
  ready.mockReset().mockResolvedValue(true);
  fetchR.mockReset().mockImplementation(async (ids: string[]) => new Map(ids.map((i) => [i, R(1)])));
});
afterEach(() => vi.useRealTimers());

describe('useMetrics', () => {
  it('off: only the readiness check, no queries', async () => {
    const { result } = renderHook(() => useMetrics(false, 15, ['a']));
    await adv(60_000);
    expect(ready).toHaveBeenCalledTimes(1);
    expect(fetchR).not.toHaveBeenCalled();
    expect(result.current.available).toBe(true);
    expect(result.current.byProcessor.size).toBe(0);
  });

  it('available is null until the readiness check answers', async () => {
    const { result } = renderHook(() => useMetrics(false, 15, ['a']));
    expect(result.current.available).toBeNull();
    await flush();
    expect(result.current.available).toBe(true);
  });

  it('not ready: available false and no polls', async () => {
    ready.mockResolvedValue(false);
    const { result } = renderHook(() => useMetrics(true, 15, ['a']));
    await adv(60_000);
    expect(result.current.available).toBe(false);
    expect(fetchR).not.toHaveBeenCalled();
  });

  it('on and ready: polls at once, then every interval', async () => {
    const { result } = renderHook(() => useMetrics(true, 15, ['a']));
    await flush();
    expect(fetchR).toHaveBeenCalledTimes(1);
    expect(result.current.byProcessor.get('a')).toEqual({ state: 'live', readings: R(1), at: 1_000_000, staleSince: null });
    await adv(14_999);
    expect(fetchR).toHaveBeenCalledTimes(1);
    await adv(1);
    expect(fetchR).toHaveBeenCalledTimes(2);
    await adv(15_000);
    expect(fetchR).toHaveBeenCalledTimes(3);
  });

  it('a failed poll marks stale, keeps readings and at, sets staleSince; the next good poll is live', async () => {
    const { result } = renderHook(() => useMetrics(true, 15, ['a', 'b']));
    await flush();
    fetchR.mockRejectedValueOnce(new PromError('boom'));
    await adv(15_000);
    const t1 = 1_000_000 + 15_000;
    expect(result.current.byProcessor.get('a')).toEqual({ state: 'stale', readings: R(1), at: 1_000_000, staleSince: t1 });
    fetchR.mockRejectedValueOnce(new PromError('boom'));
    await adv(15_000);
    expect(result.current.byProcessor.get('a')!.staleSince).toBe(t1);
    await adv(15_000);
    expect(result.current.byProcessor.get('a')).toEqual({ state: 'live', readings: R(1), at: t1 + 30_000, staleSince: null });
  });

  it('an id never answered before a failure is stale with no readings', async () => {
    fetchR.mockRejectedValue(new PromError('boom'));
    const { result } = renderHook(() => useMetrics(true, 15, ['a']));
    await flush();
    const e = result.current.byProcessor.get('a')!;
    expect(e.state).toBe('stale');
    expect(e.readings).toBeNull();
    expect(e.staleSince).not.toBeNull();
  });

  it('a missing id is nodata', async () => {
    fetchR.mockImplementation(async () => new Map([['a', R(1)]]));
    const { result } = renderHook(() => useMetrics(true, 15, ['a', 'b']));
    await flush();
    expect(result.current.byProcessor.get('a')!.state).toBe('live');
    expect(result.current.byProcessor.get('b')).toMatchObject({ state: 'nodata', readings: null });
  });

  it('changing the interval aborts the old poll, ignores its late answer and runs one timer', async () => {
    let release!: (m: Map<string, Readings>) => void;
    let firstSignal!: AbortSignal;
    fetchR.mockImplementationOnce((_ids: string[], s: AbortSignal) => {
      firstSignal = s;
      return new Promise((res) => { release = res; });
    });
    const { result, rerender } = renderHook(({ s }) => useMetrics(true, s, ['a']), { initialProps: { s: 15 } });
    await flush();
    expect(fetchR).toHaveBeenCalledTimes(1);
    rerender({ s: 5 });
    await flush();
    expect(firstSignal.aborted).toBe(true);
    expect(fetchR).toHaveBeenCalledTimes(2);
    release(new Map([['a', R(99)]])); // late answer of the aborted poll
    await flush();
    expect(result.current.byProcessor.get('a')!.readings).toEqual(R(1));
    // one chain: exactly one poll per 5 s, past the old 15 s timer's time too
    for (let n = 3; n <= 7; n++) {
      await adv(5_000);
      expect(fetchR).toHaveBeenCalledTimes(n);
    }
  });

  it('a re-render with nothing new returns the same state object', async () => {
    const { result, rerender } = renderHook(() => useMetrics(true, 15, ['a']));
    await flush();
    const first = result.current;
    rerender();
    expect(result.current).toBe(first);
  });

  it('an aborted poll that rejects does not mark stale', async () => {
    fetchR.mockImplementationOnce((_ids: string[], s: AbortSignal) => new Promise((_, rej) => s.addEventListener('abort', () => rej(new DOMException('x', 'AbortError')))));
    const { result, rerender } = renderHook(({ s }) => useMetrics(true, s, ['a']), { initialProps: { s: 15 } });
    await flush();
    rerender({ s: 30 });
    await flush();
    expect(result.current.byProcessor.get('a')!.state).toBe('live');
  });

  it('a new array with the same ids does not restart the chain; a new id does', async () => {
    const { rerender, result } = renderHook(({ ids }) => useMetrics(true, 15, ids), { initialProps: { ids: ['a', 'b'] } });
    await flush();
    rerender({ ids: ['b', 'a'] });
    await flush();
    expect(fetchR).toHaveBeenCalledTimes(1);
    rerender({ ids: ['a'] });
    await flush();
    expect(fetchR).toHaveBeenCalledTimes(2);
    expect([...result.current.byProcessor.keys()]).toEqual(['a']);
  });

  it('turning off stops polling and clears; unmount stops polling and aborts', async () => {
    const { result, rerender, unmount } = renderHook(({ on }) => useMetrics(on, 15, ['a']), { initialProps: { on: true } });
    await flush();
    rerender({ on: false });
    await adv(60_000);
    expect(fetchR).toHaveBeenCalledTimes(1);
    expect(result.current.byProcessor.size).toBe(0);
    rerender({ on: true });
    await flush();
    expect(fetchR).toHaveBeenCalledTimes(2);
    const signal = fetchR.mock.calls[1]![1] as AbortSignal;
    unmount();
    expect(signal.aborted).toBe(true);
    await adv(60_000);
    expect(fetchR).toHaveBeenCalledTimes(2);
  });
});
