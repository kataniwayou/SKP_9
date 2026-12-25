import type { RunOp } from '../operate/runWorkflow';
import type { Bar } from './selectionBar';
import { CopyButton } from './CopyButton';
import { RunLabel } from './RunLabel';

export interface BarActions {
  copy(): void; del(): void;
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
  const any = bar.copy || bar.del || bar.restore || bar.dismiss || bar.run;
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
        <RunLabel label={pending === 'start' ? 'Starting…' : '▶ Start'} busy={pending === 'start'} /></button>}
      {bar.run && <button type="button" className="stop" disabled={!!pending} aria-busy={pending === 'stop' ? 'true' : undefined} onClick={actions.stop}>
        <RunLabel label={pending === 'stop' ? 'Stopping…' : '■ Stop'} busy={pending === 'stop'} /></button>}
      {bar.copy && <CopyButton onCopy={actions.copy} />}
      {bar.del && <button type="button" className="danger" onClick={actions.del}>Delete</button>}
      {/* beside every Delete, greyed until BaseAPI holds every pick [user, 2026-12-24] */}
      {bar.del && <button type="button" className="danger" disabled={!bar.removeNow} title={bar.removeNow ? 'Delete them in BaseAPI now, in one step' : 'Not all saved yet'} onClick={actions.removeNow}>Remove</button>}
    </div>
  );
}
