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

/** How long a lifted entry takes to glide back to its place (ms; matches .sk.lift.back in shell.css). */
const BACK_MS = 160;

interface Box { left: number; right: number; top: number; bottom: number }
interface Drag {
  from: number; x0: number; y0: number; dx: number; dy: number; on: boolean;
  /** Each entry's box when the press began. */
  rects: Box[];
  /** Where a release counts: the top bar (or, with none, the entries' band). */
  zone: Box;
  /** The pointer is over the zone: a release there drops; anywhere else it glides back. */
  inside: boolean;
  to: number;
  /** Gliding back after a release outside the zone or Esc: no move, no click. */
  back?: boolean;
}

/** Where an entry dragged to `x` lands: before the first entry whose middle is right of it, else last. */
const landing = (rects: readonly Box[], x: number): number => {
  const i = rects.findIndex((r) => x < (r.left + r.right) / 2);
  return i < 0 ? rects.length : i;
};
const within = (z: Box, x: number, y: number) => x >= z.left && x <= z.right && y >= z.top && y <= z.bottom;

/**
 * How far entry `k` slides while entry `from` is held over landing `to`: the ones it passes step aside by its width
 * and the gap; the held entry's own place (an empty slot) slides to where it will land.
 */
export function shiftOf(rects: readonly Box[], from: number, to: number, k: number): number {
  if (to === from || to === from + 1) return 0;
  const w = rects[from]!.right - rects[from]!.left;
  const gap = rects.length > 1 ? Math.max(0, rects[1]!.left - rects[0]!.right) : 0;
  if (to > from) {
    if (k === from) return rects[to - 1]!.right - rects[from]!.right;
    return k > from && k < to ? -(w + gap) : 0;
  }
  if (k === from) return rects[to]!.left - rects[from]!.left;
  return k >= to && k < from ? w + gap : 0;
}

/**
 * The top bar's sticky metrics [user, 2026-12-17]: one entry per sticky processor, name above its numbers (waiting │
 * handled/s, the old entrance chip's colours). A click opens Processor › Metrics; Alt+← / Alt+→ reorders. A drag lifts
 * the entry and it follows the pointer anywhere; over the top bar the others step aside to open its landing place, and a
 * release there drops it; released anywhere else (or Esc) it glides back and nothing moves [user, 2026-12-20].
 */
export function StickyMetrics({ ids, metrics, nameOf, canOpen, onOpen, onMove }: StickyMetricsProps) {
  const els = useRef(new Map<string, HTMLButtonElement>());
  const [drag, setDrag] = useState<Drag | null>(null);
  const dragRef = useRef<Drag | null>(null);
  dragRef.current = drag;
  const dragged = useRef(false);
  const groupEl = useRef<HTMLDivElement>(null);
  const backTimer = useRef<ReturnType<typeof setTimeout> | null>(null);
  const refocus = useRef<string | null>(null);

  useLayoutEffect(() => {
    if (refocus.current === null) return;
    els.current.get(refocus.current)?.focus();
    refocus.current = null;
  }, [ids]);

  /** The lifted entry glides back to its place, then goes; nothing moves. */
  const glideBack = (d: Drag) => {
    setDrag({ ...d, back: true, dx: 0, dy: 0, to: d.from });
    if (backTimer.current) clearTimeout(backTimer.current);
    backTimer.current = setTimeout(() => { backTimer.current = null; setDrag(null); }, BACK_MS);
  };
  useEffect(() => () => { if (backTimer.current) clearTimeout(backTimer.current); }, []);

  // Esc while dragging: it glides back, and the release that follows is no click
  useEffect(() => {
    if (!drag?.on || drag.back) return;
    const esc = (e: globalThis.KeyboardEvent) => {
      if (e.key !== 'Escape' || !dragRef.current) return;
      e.preventDefault(); dragged.current = true; glideBack(dragRef.current);
    };
    window.addEventListener('keydown', esc, true);
    return () => window.removeEventListener('keydown', esc, true);
  }, [drag?.on, drag?.back]);

  if (ids.length === 0) return null;

  const down = (i: number) => (e: PointerEvent<HTMLButtonElement>) => {
    if (e.button !== 0 || dragRef.current) return;
    dragged.current = false;
    const box = (r: DOMRect | undefined): Box => ({ left: r?.left ?? 0, right: r?.right ?? 0, top: r?.top ?? 0, bottom: r?.bottom ?? 0 });
    const rects = ids.map((id) => box(els.current.get(id)?.getBoundingClientRect()));
    const bar = groupEl.current?.closest('.topbar')?.getBoundingClientRect();
    const zone: Box = bar ? box(bar) : {
      left: -Infinity, right: Infinity,
      top: Math.min(...rects.map((r) => r.top)) - 12, bottom: Math.max(...rects.map((r) => r.bottom)) + 12,
    };
    e.currentTarget.setPointerCapture?.(e.pointerId);
    setDrag({ from: i, x0: e.clientX, y0: e.clientY, dx: 0, dy: 0, on: false, rects, zone, inside: true, to: i });
  };
  const move = (e: PointerEvent<HTMLButtonElement>) => {
    const d = dragRef.current;
    if (!d || d.back) return;
    const dx = e.clientX - d.x0, dy = e.clientY - d.y0;
    const on = d.on || Math.hypot(dx, dy) > SLOP;
    const inside = within(d.zone, e.clientX, e.clientY);
    setDrag({ ...d, dx, dy, on, inside, to: on && inside ? landing(d.rects, e.clientX) : d.from });
  };
  const up = () => {
    const d = dragRef.current;
    if (!d || d.back) return;
    if (!d.on) { setDrag(null); return; }
    dragged.current = true;
    if (!d.inside) { glideBack(d); return; }
    setDrag(null);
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
  const where = live ? (live.back ? 'back' : live.inside ? 'inside' : 'outside') : undefined;

  return (
    <div ref={groupEl} className={`tb-grp sticky-metrics${live ? ' dragging' : ''}`} role="group" aria-label="Sticky metrics"
      data-testid="sticky-metrics" data-drag={where} data-landing={live && !live.back ? live.to : undefined}>
      {ids.map((id, i) => {
        const { f, label } = face(id);
        const shift = live ? shiftOf(live.rects, live.from, live.to, i) : 0;
        return (
          <Fragment key={id}>
            <button type="button" ref={(el) => { if (el) els.current.set(id, el); else els.current.delete(id); }}
              className={`sk${canOpen(id) ? ' sk-open' : ''}${live?.from === i ? ' from' : ''}`} data-processor={id}
              aria-label={label} title={label} style={shift ? { transform: `translateX(${shift}px)` } : undefined}
              onPointerDown={down(i)} onPointerMove={move} onPointerUp={up}
              onPointerCancel={() => { const d = dragRef.current; if (d?.on && !d.back) glideBack(d); else if (d && !d.back) setDrag(null); }}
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
      {live && (() => {
        const id = ids[live.from]!;
        const { f } = face(id);
        const r = live.rects[live.from]!;
        return (
          <span className={`sk lift${live.back ? ' back' : live.inside ? '' : ' away'}`} aria-hidden="true" data-testid="sticky-lift"
            style={{ left: r.left + live.dx, top: r.top + live.dy - (live.back ? 0 : 3), width: r.right - r.left, height: r.bottom - r.top }}>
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
