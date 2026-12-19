import { Fragment, useEffect, useLayoutEffect, useRef, useState, type KeyboardEvent, type PointerEvent } from 'react';
import { moveSticky, stickyFace, stickyLabel } from '../metrics/sticky';
import type { MetricsState } from '../metrics/useMetrics';

export interface StickyMetricsProps {
  /** The sticky processor ids, in order. */
  ids: readonly string[];
  metrics: MetricsState;
  nameOf: (processorId: string) => string;
  /** Whether a click can open the processor's Metrics tab (a running step uses it). */
  canOpen: (processorId: string) => boolean;
  onOpen: (processorId: string) => void;
  onMove: (ids: string[]) => void;
}

/** A press that moves this far (screen px) is a drag, not a click (the wire bend's slop). */
const SLOP = 6;

interface Drag { from: number; x0: number; y0: number; dx: number; on: boolean; mids: number[]; rect: DOMRect; to: number }

/** Where an entry dragged to `x` lands: before the first entry whose middle is right of it, else last. */
const landing = (mids: readonly number[], x: number): number => { const i = mids.findIndex((m) => x < m); return i < 0 ? mids.length : i; };

/**
 * The top bar's sticky metrics [user, 2026-12-17]: one entry per sticky processor, name above its numbers (waiting │
 * handled/s, the old entrance chip's colours). A click opens Processor › Metrics; a drag along the box, or Alt+← / Alt+→,
 * reorders; Esc drops a drag where it started.
 */
export function StickyMetrics({ ids, metrics, nameOf, canOpen, onOpen, onMove }: StickyMetricsProps) {
  const els = useRef(new Map<string, HTMLButtonElement>());
  const [drag, setDrag] = useState<Drag | null>(null);
  const dragRef = useRef<Drag | null>(null);
  dragRef.current = drag;
  const dragged = useRef(false);
  const refocus = useRef<string | null>(null);

  useLayoutEffect(() => {
    if (refocus.current === null) return;
    els.current.get(refocus.current)?.focus();
    refocus.current = null;
  }, [ids]);

  // Esc while dragging: nothing moves, and the release that follows is no click
  useEffect(() => {
    if (!drag?.on) return;
    const esc = (e: globalThis.KeyboardEvent) => { if (e.key === 'Escape') { e.preventDefault(); dragged.current = true; setDrag(null); } };
    window.addEventListener('keydown', esc, true);
    return () => window.removeEventListener('keydown', esc, true);
  }, [drag?.on]);

  if (ids.length === 0) return null;

  const down = (i: number) => (e: PointerEvent<HTMLButtonElement>) => {
    if (e.button !== 0) return;
    dragged.current = false;
    const rects = ids.map((id) => els.current.get(id)?.getBoundingClientRect());
    const mids = rects.map((r) => (r ? r.left + r.width / 2 : 0));
    const rect = rects[i] ?? e.currentTarget.getBoundingClientRect();
    e.currentTarget.setPointerCapture?.(e.pointerId);
    setDrag({ from: i, x0: e.clientX, y0: e.clientY, dx: 0, on: false, mids, rect, to: i });
  };
  const move = (e: PointerEvent<HTMLButtonElement>) => {
    const d = dragRef.current;
    if (!d) return;
    const dx = e.clientX - d.x0;
    const on = d.on || Math.hypot(dx, e.clientY - d.y0) > SLOP;
    setDrag({ ...d, dx, on, to: on ? landing(d.mids, e.clientX) : d.from });
  };
  const up = () => {
    const d = dragRef.current;
    setDrag(null);
    if (!d?.on) return;
    dragged.current = true;
    const next = moveSticky(ids, d.from, d.to);
    if (next.join('\n') !== ids.join('\n')) onMove(next);
  };
  const click = (id: string) => () => {
    if (dragged.current) { dragged.current = false; return; }
    if (canOpen(id)) onOpen(id);
  };
  const key = (i: number) => (e: KeyboardEvent<HTMLButtonElement>) => {
    if (!e.altKey || (e.key !== 'ArrowLeft' && e.key !== 'ArrowRight')) return;
    e.preventDefault();
    const next = e.key === 'ArrowLeft' ? moveSticky(ids, i, i - 1) : moveSticky(ids, i, i + 2);
    if (next.join('\n') === ids.join('\n')) return;
    refocus.current = ids[i]!;
    onMove(next);
  };

  const face = (id: string) => {
    const p = metrics.byProcessor.get(id);
    const f = stickyFace(p);
    return { f, label: stickyLabel(nameOf(id), p, canOpen(id)) };
  };
  const live = drag?.on ? drag : null;
  const dropAt = live && live.to !== live.from && live.to !== live.from + 1 ? live.to : null;

  return (
    <div className="tb-grp sticky-metrics" role="group" aria-label="Sticky metrics" data-testid="sticky-metrics">
      {ids.map((id, i) => {
        const { f, label } = face(id);
        return (
          <Fragment key={id}>
            {dropAt === i ? <span className="sk-drop" data-testid="sticky-drop" /> : i > 0 && <span className="sk-sep" aria-hidden="true" />}
            <button type="button" ref={(el) => { if (el) els.current.set(id, el); else els.current.delete(id); }}
              className={`sk${canOpen(id) ? ' link' : ''}${live?.from === i ? ' from' : ''}`} data-processor={id}
              aria-label={label} title={label}
              onPointerDown={down(i)} onPointerMove={move} onPointerUp={up} onPointerCancel={() => setDrag(null)}
              onClick={click(id)} onKeyDown={key(i)}>
              <span className="sk-nm">{nameOf(id)}</span>
              <span className="sk-ns">
                <span className={`sk-n sk-waiting tone-${f.tones.waiting}`}>{f.waiting}</span>
                <span className="sk-bar" aria-hidden="true" />
                <span className={`sk-n sk-handled tone-${f.tones.handled}`}>{f.handled}</span>
              </span>
            </button>
          </Fragment>
        );
      })}
      {dropAt === ids.length && <span className="sk-drop" data-testid="sticky-drop" />}
      {live && (() => {
        const id = ids[live.from]!;
        const { f } = face(id);
        return (
          <span className="sk lift" aria-hidden="true" data-testid="sticky-lift"
            style={{ left: live.rect.left + live.dx, top: live.rect.top - 6, width: live.rect.width, height: live.rect.height }}>
            <span className="sk-nm">{nameOf(id)}</span>
            <span className="sk-ns">
              <span className={`sk-n tone-${f.tones.waiting}`}>{f.waiting}</span>
              <span className="sk-bar" />
              <span className={`sk-n tone-${f.tones.handled}`}>{f.handled}</span>
            </span>
          </span>
        );
      })()}
    </div>
  );
}
