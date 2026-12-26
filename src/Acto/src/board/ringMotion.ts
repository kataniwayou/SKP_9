import type { LiveStatus } from '../api/liveStatus';
import type { Id } from '../model/graph';
import type { RunOp } from '../operate/runWorkflow';

/**
 * Where each drawn workflow's ring is: the run state it has settled on (full speed, or at rest), or 'moving' between the two.
 * [user, 2026-12-26]: "only after starting ends the spinner starts to spin and stop appears": ■ Stop comes with the ring's first
 * turn. ▶ Start comes back only at "the full stop of spinner". For the buttons only: the run state itself, the chat and Output
 * don't wait for it. A workflow whose circle isn't drawn has no entry, so nothing waits.
 */
const at = new Map<Id, LiveStatus | 'moving'>();
const listeners = new Set<() => void>();
let changes = 0;
/** Every turning ring's speed now (0 at rest, 1 at full speed) and how far it has faded (0 to 1); a ring that isn't shown has none. */
interface Turn { rate: number; gone: number }
const turns = new Map<Id, Turn>();
const frameListeners = new Set<() => void>();
const changed = () => { changes++; for (const l of [...listeners]) l(); };

export const ringMotion = {
  version: () => changes,
  subscribe(l: () => void): () => void { listeners.add(l); return () => { listeners.delete(l); }; },
  set(wf: Id, where: LiveStatus | 'moving'): void { if (at.get(wf) !== where) { at.set(wf, where); changed(); } },
  drop(wf: Id): void { turns.delete(wf); if (at.delete(wf)) changed(); },
  /** The ring's speed and fade, told every frame it changes; null: the ring is gone. */
  turn(wf: Id, t: Turn | null): void {
    const was = turns.has(wf);
    if (t) turns.set(wf, t); else turns.delete(wf);
    if (was !== !!t) changed();
    for (const l of [...frameListeners]) l();
  },
  onTurn(l: () => void): () => void { frameListeners.add(l); return () => { frameListeners.delete(l); }; },
  /**
   * How a line moves: as the ring of the workflow that fires it, the fastest when several do; null: it is still. A workflow
   * whose circle isn't drawn has no ring, so its line moves at full speed while it is live (`liveOnes`).
   */
  line(movers: readonly Id[], liveOnes: readonly Id[]): Turn | null {
    let out: Turn | null = null;
    for (const id of movers) {
      const t = at.has(id) ? turns.get(id) : liveOnes.includes(id) ? { rate: 1, gone: 0 } : undefined;
      if (t) out = out ? { rate: Math.max(out.rate, t.rate), gone: Math.min(out.gone, t.gone) } : t;
    }
    return out;
  },
  /** The start whose ring has not begun to turn, or the stop whose ring is not yet at rest. */
  pending(wf: Id, now: LiveStatus): RunOp | null {
    const ring = at.get(wf);
    if (now === 'running') return ring === 'stopped' ? 'start' : null;
    return now === 'stopped' && (ring === 'moving' || ring === 'running') ? 'stop' : null;
  },
};
