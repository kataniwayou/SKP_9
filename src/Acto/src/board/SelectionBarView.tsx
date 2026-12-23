import type { RunOp } from '../operate/runWorkflow';
import type { Bar } from './selectionBar';

export interface BarActions {
  copy(): void; rotate(): void; del(): void;
  /** Remove pressed: the caller asks first (confirm). */
  removeNow(): void;
  restore(): void; dismiss(): void;
  start(): void; stop(): void;
}

/** The light bar for several picks, pinned top-centre of the board (inside a React Flow Panel). `startDisabled`: a picked triangle was never saved. */
export function SelectionBar({ bar, actions, startDisabled = false, pending = null, confirm = null }: {
  bar: Bar; actions: BarActions; startDisabled?: boolean; pending?: RunOp | null;
  /** A Remove waiting for its confirm [user, 2026-12-17]: the question with Remove · Cancel in place of the actions. */
  confirm?: { text: string; yes(): void; no(): void } | null;
}) {
  const any = bar.copy || bar.rotate || bar.del || bar.restore || bar.dismiss || bar.run;
  if (confirm) {
    return (
      <div className="selbar nodrag nopan" role="toolbar" aria-label="selection actions">
        <span className="selbar-pill">{bar.count} SELECTED</span>
        <span className="selbar-text selbar-ask">{confirm.text}</span>
        <button type="button" className="danger" onClick={confirm.yes}>Remove</button>
        <button type="button" onClick={confirm.no}>Cancel</button>
      </div>
    );
  }
  return (
    <div className="selbar nodrag nopan" role="toolbar" aria-label="selection actions">
      <span className="selbar-pill">{bar.count} SELECTED</span>
      {!any && <span className="selbar-text">no action in common</span>}
      {bar.restore && <button type="button" onClick={actions.restore}>Restore</button>}
      {bar.dismiss && <button type="button" className="danger" title="Hide these ghosts for this session" onClick={actions.dismiss}>Dismiss</button>}
      {bar.run && <button type="button" className="go" disabled={startDisabled || !!pending} aria-busy={pending === 'start' ? 'true' : undefined} onClick={actions.start}>
        {pending === 'start' ? <><span className="spin" aria-hidden="true">◌</span> Starting…</> : '▶ Start'}</button>}
      {bar.run && <button type="button" className="stop" disabled={!!pending} aria-busy={pending === 'stop' ? 'true' : undefined} onClick={actions.stop}>
        {pending === 'stop' ? <><span className="spin" aria-hidden="true">◌</span> Stopping…</> : '■ Stop'}</button>}
      {bar.copy && <button type="button" onClick={actions.copy}>Copy</button>}
      {bar.rotate && <button type="button" title="Turn each a quarter turn clockwise" onClick={actions.rotate}>Rotate</button>}
      {bar.del && <button type="button" className="danger" onClick={actions.del}>Delete</button>}
      {bar.removeNow && <button type="button" className="danger" title="Delete them in BaseAPI now, in one step" onClick={actions.removeNow}>Remove</button>}
    </div>
  );
}
