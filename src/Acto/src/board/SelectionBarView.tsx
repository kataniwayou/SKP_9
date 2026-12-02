import type { RunOp } from '../operate/runWorkflow';
import type { Bar } from './selectionBar';

export interface BarActions {
  copy(): void; del(): void;
  restore(): void; remove(): void;
  start(): void; stop(): void;
}

/** The light bar for several picks, pinned top-centre of the board (inside a React Flow Panel). `startDisabled`: a picked triangle was never saved. */
export function SelectionBar({ bar, actions, startDisabled = false, pending = null }: { bar: Bar; actions: BarActions; startDisabled?: boolean; pending?: RunOp | null }) {
  const any = bar.copy || bar.del || bar.restore || bar.remove || bar.run;
  return (
    <div className="selbar nodrag nopan" role="toolbar" aria-label="selection actions">
      <span className="selbar-pill">{bar.count} SELECTED</span>
      {!any && <span className="selbar-text">no action in common</span>}
      {bar.restore && <button type="button" onClick={actions.restore}>Restore</button>}
      {bar.remove && <button type="button" className="danger" onClick={actions.remove}>Remove</button>}
      {bar.run && <button type="button" className="go" disabled={startDisabled || !!pending} aria-busy={pending === 'start' ? 'true' : undefined} onClick={actions.start}>
        {pending === 'start' ? <><span className="spin" aria-hidden="true">◌</span> Starting…</> : '▶ Start'}</button>}
      {bar.run && <button type="button" className="stop" disabled={!!pending} aria-busy={pending === 'stop' ? 'true' : undefined} onClick={actions.stop}>
        {pending === 'stop' ? <><span className="spin" aria-hidden="true">◌</span> Stopping…</> : '■ Stop'}</button>}
      {bar.copy && <button type="button" onClick={actions.copy}>Copy</button>}
      {bar.del && <button type="button" className="danger" onClick={actions.del}>Delete</button>}
    </div>
  );
}
