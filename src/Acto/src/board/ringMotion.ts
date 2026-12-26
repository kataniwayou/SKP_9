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
const changed = () => { changes++; for (const l of [...listeners]) l(); };

export const ringMotion = {
  version: () => changes,
  subscribe(l: () => void): () => void { listeners.add(l); return () => { listeners.delete(l); }; },
  set(wf: Id, where: LiveStatus | 'moving'): void { if (at.get(wf) !== where) { at.set(wf, where); changed(); } },
  drop(wf: Id): void { if (at.delete(wf)) changed(); },
  /** The start whose ring has not begun to turn, or the stop whose ring is not yet at rest. */
  pending(wf: Id, now: LiveStatus): RunOp | null {
    const ring = at.get(wf);
    if (now === 'running') return ring === 'stopped' ? 'start' : null;
    return now === 'stopped' && (ring === 'moving' || ring === 'running') ? 'stop' : null;
  },
};
