// Polls Prometheus for the Metrics overlay (spec §2.4, §2.6, §4.3): one setTimeout chain and one AbortController per poll.
import { useEffect, useMemo, useRef, useState } from 'react';
import type { Readings } from './derive';
import { fetchReadings, promReady } from './prom';

export type DataState = 'live' | 'stale' | 'nodata';
export interface ProcessorMetrics { state: DataState; readings: Readings | null; at: number; staleSince: number | null }
export interface MetricsState { available: boolean | null; byProcessor: ReadonlyMap<string, ProcessorMetrics> }

const EMPTY: ReadonlyMap<string, ProcessorMetrics> = new Map();

export function useMetrics(on: boolean, intervalS: number, ids: readonly string[], fetchFn?: typeof fetch): MetricsState {
  const [available, setAvailable] = useState<boolean | null>(null);
  const [byProcessor, setBy] = useState<ReadonlyMap<string, ProcessorMetrics>>(EMPTY);
  // the id set by a stable key: a new array with the same ids does not restart the chain
  const key = [...new Set(ids)].sort().join('\n');
  const fetchRef = useRef(fetchFn);
  fetchRef.current = fetchFn;
  const failSince = useRef<number | null>(null);

  useEffect(() => {
    let gone = false;
    void promReady(fetchRef.current).then((ok) => { if (!gone) setAvailable(ok); });
    return () => { gone = true; };
  }, []);

  useEffect(() => {
    if (!on) { setBy(EMPTY); return; }
    if (available !== true) return;
    const list = key === '' ? [] : key.split('\n');
    setBy((prev) => {
      const keep = new Map([...prev].filter(([id]) => list.includes(id)));
      return keep.size === prev.size ? prev : keep;
    });
    let stopped = false;
    let timer: ReturnType<typeof setTimeout> | undefined;
    let ctrl: AbortController | undefined;

    const poll = async () => {
      const mine = (ctrl = new AbortController());
      try {
        const got = await fetchReadings(list, mine.signal, fetchRef.current);
        if (stopped || mine.signal.aborted) return;
        const at = Date.now();
        failSince.current = null;
        setBy(new Map(list.map((id): [string, ProcessorMetrics] => {
          const r = got.get(id);
          return [id, r ? { state: 'live', readings: r, at, staleSince: null } : { state: 'nodata', readings: null, at, staleSince: null }];
        })));
      } catch {
        if (stopped || mine.signal.aborted) return;
        const now = Date.now();
        failSince.current ??= now;
        const since = failSince.current;
        setBy((prev) => new Map(list.map((id): [string, ProcessorMetrics] => {
          const p = prev.get(id);
          return [id, { state: 'stale', readings: p?.readings ?? null, at: p?.at ?? now, staleSince: since }];
        })));
      }
      if (!stopped) timer = setTimeout(() => { void poll(); }, intervalS * 1000);
    };
    void poll();

    return () => { stopped = true; ctrl?.abort(); clearTimeout(timer); };
  }, [on, available, intervalS, key]);

  // one object while nothing changed, so the callers' memos do not recompute on every render
  return useMemo(() => ({ available, byProcessor }), [available, byProcessor]);
}
