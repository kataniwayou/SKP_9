// The conclusion under the Metrics tab (spec §6.4, §7): written once, on the first live reading since the tab opened (at
// once when it opens live), again only on Refresh.
import { RunLabel } from '../../board/RunLabel';
import { useCallback, useEffect, useRef, useState } from 'react';
import { ChatError, type ChatWire } from '../../chat/kimi';
import { writeConclusion } from '../../metrics/conclusion';
import type { DataState } from '../../metrics/useMetrics';
import { clock } from './MetricsTab';
import './conclusionBlock.css';

const TICK_MS = 20_000;
const MIN = 60_000;

type Phase = { k: 'idle' } | { k: 'writing' } | { k: 'done'; text: string; at: number; key: string } | { k: 'error'; message: string };

const ago = (ms: number) => (ms < MIN ? 'just now' : `${Math.floor(ms / MIN)} min ago`);

export function ConclusionBlock({ state, readingsKey, build, now, fetchFn }: {
  state: DataState; readingsKey: string; build: () => ChatWire[]; now: () => number; fetchFn?: typeof fetch;
}) {
  const [phase, setPhase] = useState<Phase>({ k: 'idle' });
  const [, tick] = useState(0);
  const buildRef = useRef(build); buildRef.current = build;
  const keyRef = useRef(readingsKey); keyRef.current = readingsKey;
  const nowRef = useRef(now); nowRef.current = now;
  const ctrl = useRef<AbortController | null>(null);
  // whether this mount has written (or tried to): only the first live reading writes by itself
  const attempted = useRef(false);

  const run = useCallback(() => {
    attempted.current = true;
    ctrl.current?.abort();
    const c = new AbortController();
    ctrl.current = c;
    const key = keyRef.current;
    setPhase({ k: 'writing' });
    writeConclusion(buildRef.current(), c.signal, fetchFn).then(
      (text) => { if (!c.signal.aborted) setPhase({ k: 'done', text, at: nowRef.current(), key }); },
      (e: unknown) => {
        if (c.signal.aborted) return;
        setPhase({ k: 'error', message: e instanceof ChatError ? e.message : 'The conclusion could not be written.' });
      },
    );
  }, [fetchFn]);

  // The first live reading since the tab opened writes once: at once when it opens live, or when a tab opened before its
  // first reading (nodata) or on stale readings first goes live. Later polls, and going live again, never write.
  useEffect(() => {
    if (state === 'live' && !attempted.current) run();
  }, [state, run]);
  // the flag resets on unmount so StrictMode's replayed mount writes again after its cleanup aborted the first call
  useEffect(() => () => { ctrl.current?.abort(); attempted.current = false; }, []);

  useEffect(() => {
    if (phase.k !== 'done') return;
    const t = setInterval(() => tick((n) => n + 1), TICK_MS);
    return () => clearInterval(t);
  }, [phase.k]);

  const live = state === 'live';
  if (state === 'nodata' && phase.k !== 'done') return <div className="cb-note">No conclusion: there are no readings to explain.</div>;

  // while writing: the toolbar's spinner and a busy label, as ▶ Start's "◌ Starting…" (board.css .spin)
  const refresh = phase.k === 'writing'
    ? <button type="button" className="cb-btn" disabled aria-busy="true"><RunLabel label="Refreshing…" busy /></button>
    : <button type="button" className="cb-btn" disabled={!live} onClick={run}>Refresh</button>;
  if (phase.k === 'writing') return (
    <div className="cb" aria-busy="true"><div className="cb-bars"><div /><div /><div className="cb-short" /></div>{refresh}</div>
  );
  if (phase.k === 'error') return (
    <div className="cb"><div className="cb-error" role="alert">{phase.message}</div>
      <button type="button" className="cb-btn" disabled={!live} onClick={run}>Try again</button></div>
  );
  if (phase.k === 'idle') return (
    <div className="cb"><div className="cb-note">{live ? '' : 'No conclusion yet: the readings are stale.'}</div>{refresh}</div>
  );
  return (
    <div className="cb">
      <div className={`cb-text${live ? '' : ' cb-grey'}`}>{phase.text}</div>
      {phase.key !== readingsKey && <div className="cb-hint">readings have changed since this was written</div>}
      <div className="cb-foot">
        <span className="cb-when">{`updated ${clock(phase.at)} · ${ago(Math.max(0, now() - phase.at))}`}</span>
        {refresh}
      </div>
    </div>
  );
}
