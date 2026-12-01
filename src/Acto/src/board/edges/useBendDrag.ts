import { useReactFlow } from '@xyflow/react';
import { useEffect, useRef, useState } from 'react';
import type { Point } from '../../model/geometry';
import { bendToReachOn, nearestAlong, pointAlong, type Shape } from '../wirePath';

/** A press that moves less than this (screen px) is a click: it selects the line, as before. */
const SLOP = 6;
/** A bend this close to the natural curve (board units) snaps straight. */
const SNAP = 10;

interface Drag { pointer: number; startScreen: Point; startFlow: Point; s: number; from: Point; bend0: Point | null; moved: boolean }

export interface BendPreview { bend: Point | null; grip: Point }

/**
 * Grab a line to bend it [user, 2026-11-29; cache lines too, 2026-11-30]: the grabbed spot stays under the cursor, a
 * line brought back near its natural curve snaps straight, and the drop commits once (one edit, one undo step). A press
 * that does not move is a click (selects, as before). The drag listens on the window, so a fast pull that leaves the
 * line's hit band keeps bending it; while it lasts the body wears `wire-grabbing` (the closed hand everywhere).
 * <p>
 * `shape` gives the line's halves for a bend (its ends fixed); `bend` is the stored one; `commit` is null when the line
 * does not bend (a ghost, a read-only board).
 */
export function useBendDrag(shape: Shape, bend: Point | null, commit: ((bend: Point | null) => void) | null) {
  const flow = useReactFlow();
  const [preview, setPreviewState] = useState<BendPreview | null>(null);
  // the latest preview, for the drop: committing from a state updater could run twice
  const previewRef = useRef<BendPreview | null>(null);
  const setPreview = (pv: BendPreview | null) => { previewRef.current = pv; setPreviewState(pv); };
  const drag = useRef<Drag | null>(null);

  useEffect(() => {
    if (!preview) return;
    document.body.classList.add('wire-grabbing');
    return () => document.body.classList.remove('wire-grabbing');
  }, [preview !== null]); // eslint-disable-line react-hooks/exhaustive-deps

  const onPointerDown = (e: React.PointerEvent) => {
    if (!commit || e.button !== 0) return;
    // keep the pane from panning; React Flow still selects the line on the click that follows a still press
    e.stopPropagation();
    const p = flow.screenToFlowPosition({ x: e.clientX, y: e.clientY });
    const halves = shape(bend);
    const s = Math.min(0.9, Math.max(0.1, nearestAlong(halves, p)));
    drag.current = { pointer: e.pointerId, startScreen: { x: e.clientX, y: e.clientY }, startFlow: p, s, from: pointAlong(halves, s), bend0: bend, moved: false };
    const move = (ev: PointerEvent) => {
      const g = drag.current;
      if (!g || ev.pointerId !== g.pointer) return;
      if (!g.moved && Math.hypot(ev.clientX - g.startScreen.x, ev.clientY - g.startScreen.y) < SLOP) return;
      g.moved = true;
      const q = flow.screenToFlowPosition({ x: ev.clientX, y: ev.clientY });
      const goal = { x: g.from.x + q.x - g.startFlow.x, y: g.from.y + q.y - g.startFlow.y };
      let b: Point | null = bendToReachOn(shape, g.s, goal, g.bend0);
      if (Math.hypot(b.x, b.y) < SNAP) b = null;
      setPreview({ bend: b, grip: pointAlong(shape(b), g.s) });
    };
    const up = (ev: PointerEvent) => {
      const g = drag.current;
      if (!g || ev.pointerId !== g.pointer) return;
      window.removeEventListener('pointermove', move);
      window.removeEventListener('pointerup', up);
      window.removeEventListener('pointercancel', up);
      drag.current = null;
      const pv = previewRef.current;
      setPreview(null);
      if (g.moved && pv) {
        commit(pv.bend);
        // the click that ends a drag is not a pick; it fires right after the release, if at all, so the guard lasts one turn
        const swallow = (c: MouseEvent) => c.stopPropagation();
        window.addEventListener('click', swallow, { capture: true, once: true });
        setTimeout(() => window.removeEventListener('click', swallow, { capture: true }), 0);
      }
    };
    window.addEventListener('pointermove', move);
    window.addEventListener('pointerup', up);
    window.addEventListener('pointercancel', up);
  };

  return { preview, live: preview ? preview.bend : bend, onPointerDown, bendable: !!commit };
}
