import { useLayoutEffect, useRef, useState, useSyncExternalStore } from 'react';
import type { LiveStatus } from '../../api/liveStatus';
import { runPending, type RunOp } from '../../operate/runWorkflow';
import { ringMotion } from '../ringMotion';

/** How long the ring takes to reach its speed after a start, to come to rest after a stop, and then to fade. */
export const SPIN_UP_MS = 1600;
export const SPIN_DOWN_MS = 2000;
export const RING_FADE_MS = 350;

type Phase = 'off' | 'up' | 'steady' | 'down';

/** What the ring does when the run state turns from `prev` to `now`: only a start seen here speeds up, only a stop slows down. */
export function nextPhase(prev: LiveStatus, now: LiveStatus): Phase {
  if (now === 'running') return prev === 'stopped' ? 'up' : 'steady';
  return now === 'stopped' && prev === 'running' ? 'down' : 'off';
}

/** The run state the ring shows: a press still "Starting…" or "Stopping…" holds it, even if the live state has already turned. */
export function ringStatus(live: LiveStatus, press: RunOp | null): LiveStatus {
  if (press === 'start' && live === 'running') return 'stopped';
  return press === 'stop' && live === 'stopped' ? 'running' : live;
}

const smooth = (t: number) => t * t * (3 - 2 * t);

/**
 * A running workflow's dashed ring [user, 2026-12-26: "it should accelerate and stabilize the speed when starting and slowdown
 * to 0 velocity"]: from rest to its steady speed on a start; on a stop it slows to rest from the angle it is at, then fades.
 * A workflow already running when the board opens turns steadily. The turning is board.css's tri-spin; only its playback rate
 * is eased here, so with reduced motion (no animation) the ring just comes and goes. It moves only once Starting… or Stopping…
 * has ended, and tells ringMotion when it begins to turn and when it is at rest (before the fade): the button waits for that.
 * Its speed and fade go to ringMotion every frame: the lines the workflow fires move by them (edges/useLineFlow).
 */
export function RunRing({ id, status: live, c, r }: { id: string; status: LiveStatus; c: number; r: number }) {
  const status = ringStatus(live, useSyncExternalStore(runPending.subscribe, () => runPending.get(id)));
  const [prev, setPrev] = useState(status);
  const [phase, setPhase] = useState<Phase>(status === 'running' ? 'steady' : 'off');
  const el = useRef<SVGCircleElement>(null);
  const rate = useRef(phase === 'steady' ? 1 : 0);
  if (prev !== status) { setPrev(status); setPhase(nextPhase(prev, status)); }

  useLayoutEffect(() => { ringMotion.set(id, phase === 'up' || phase === 'down' ? 'moving' : status); }, [id, phase, status]);
  useLayoutEffect(() => () => ringMotion.drop(id), [id]);

  useLayoutEffect(() => {
    const spin = el.current?.getAnimations?.()[0];
    const settle = () => { rate.current = phase === 'up' || phase === 'steady' ? 1 : 0; };
    if (phase === 'off' || phase === 'steady') { settle(); if (spin) spin.playbackRate = 1; ringMotion.turn(id, phase === 'steady' ? { rate: 1, gone: 0 } : null); return; }
    if (!spin) { settle(); setPhase(phase === 'up' ? 'steady' : 'off'); return; }
    const from = rate.current, to = phase === 'up' ? 1 : 0, ms = phase === 'up' ? SPIN_UP_MS : SPIN_DOWN_MS;
    const ring = el.current!;
    ring.style.opacity = '';
    spin.playbackRate = from;
    ringMotion.turn(id, { rate: from, gone: 0 });
    const t0 = performance.now();
    let frame = requestAnimationFrame(function step(now) {
      const t = Math.max(0, now - t0);
      rate.current = from + (to - from) * smooth(Math.min(1, t / ms));
      spin.playbackRate = rate.current;
      const gone = phase === 'down' ? Math.max(0, (t - ms) / RING_FADE_MS) : 0;
      if (gone < 1) ringMotion.turn(id, { rate: rate.current, gone });
      if (t >= ms) {
        if (phase === 'up') { setPhase('steady'); return; }
        ringMotion.set(id, 'stopped');
        if (gone >= 1) { setPhase('off'); return; }
        ring.style.opacity = String(1 - gone);
      }
      frame = requestAnimationFrame(step);
    });
    return () => cancelAnimationFrame(frame);
  }, [id, phase]);

  return phase === 'off' ? null : <circle ref={el} className="tri-ring" data-spin={phase} cx={c} cy={c} r={r} />;
}
