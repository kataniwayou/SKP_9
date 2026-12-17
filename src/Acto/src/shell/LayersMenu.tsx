import { useEffect, useRef, useState } from 'react';
import type { IntervalS, Layers } from '../metrics/layers';
import { escapeBelongsElsewhere } from './escape';
import { Count, I_CHEVRON, I_LAYERS, Icon } from './icons';

export interface LayersMenuProps {
  layers: Layers;
  /** Whether Prometheus answered its readiness check: null while not known yet. */
  available: boolean | null;
  onChange(l: Layers): void;
}

const INTERVALS: readonly IntervalS[] = [5, 15, 30, 60];

/** The Layers menu, in the top bar before Show: the Metrics overlay on or off, and how often it polls [spec §3]. */
export function LayersMenu({ layers, available, onChange }: LayersMenuProps) {
  const [open, setOpen] = useState(false);
  const root = useRef<HTMLDivElement>(null);
  const btn = useRef<HTMLButtonElement>(null);

  useEffect(() => {
    if (!open) return;
    // a press anywhere outside closes it, caught on the way down as Changes ▾ does: the board's pane stops a bubbling
    // mousedown, which left the menu open over a board click [user, 2026-12-17]
    const down = (e: PointerEvent) => { if (root.current && !root.current.contains(e.target as Node)) setOpen(false); };
    // as ShowMenu: Esc closes the open menu and goes no further, unless it belongs to a field or popup outside it
    const key = (e: KeyboardEvent) => {
      if (e.key !== 'Escape' || escapeBelongsElsewhere(e.target, root.current)) return;
      e.stopPropagation(); setOpen(false); btn.current?.focus();
    };
    document.addEventListener('pointerdown', down, true);
    document.addEventListener('keydown', key, true);
    return () => { document.removeEventListener('pointerdown', down, true); document.removeEventListener('keydown', key, true); };
  }, [open]);

  // Metrics counts only while it is on in effect: switched on and Prometheus known to be ready [spec §2.3]. The tick is
  // disabled only when Metrics is off and Prometheus is not there, so a stored "on" can still be cleared.
  const count = layers.metrics && available === true ? 1 : 0;
  const none = available === false;
  return (
    <div className="show-wrap" ref={root}>
      <button ref={btn} type="button" className={`tb-b layers-menu${count ? ' on' : ''}`} aria-haspopup="dialog" aria-expanded={open}
        aria-label={count > 0 ? `Layers · ${count}` : 'Layers'} title="Choose the overlays drawn on the board" onClick={() => setOpen((o) => !o)}>
        <Icon d={I_LAYERS} />Layers{count > 0 && <Count n={count} />}<Icon d={I_CHEVRON} small />
      </button>
      {open && (
        <div className="show-pop layers-pop" role="dialog" aria-label="Layers">
          <label className="show-it" title={none ? 'No Prometheus: Metrics needs PROMETHEUS_URL' : undefined}>
            <input type="checkbox" aria-label="Metrics" checked={layers.metrics} disabled={none && !layers.metrics}
              onChange={() => onChange({ ...layers, metrics: !layers.metrics })} />
            <span className="nm">Metrics</span>
          </label>
          <label className="show-it">
            <span className="nm">Poll every</span>
            <select aria-label="Poll interval" value={layers.intervalS}
              onChange={(e) => onChange({ ...layers, intervalS: Number(e.target.value) as IntervalS })}>
              {INTERVALS.map((s) => <option key={s} value={s}>{s}s</option>)}
            </select>
          </label>
        </div>
      )}
    </div>
  );
}
