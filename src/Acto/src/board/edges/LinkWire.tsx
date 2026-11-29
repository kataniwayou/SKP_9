import { useReactFlow, type EdgeProps } from '@xyflow/react';
import { useEffect, useRef, useState } from 'react';
import type { Point } from '../../model/geometry';
import { conditionStyle } from '../wires';
import { bendToReach, nearestAlong, pointAlong, wireHalves, wirePath } from '../wirePath';
import type { PickInfo } from '../toFlow';
import { useWireBend } from '../nodes/boardContext';
import { EdgeExtras } from './EdgeExtras';

/** The `Never` entry condition. */
const NEVER = 5;
/** A press that moves less than this (screen px) is a click: it selects the wire, as before. */
const SLOP = 6;
/** A bend this close to the natural curve (board units) snaps straight. */
const SNAP = 10;

interface Drag { pointer: number; startScreen: Point; startFlow: Point; s: number; from: Point; bend0: Point | null; moved: boolean }

/**
 * One wire (edge type `wire`): a 2.2 px curve and its arrowhead in the colour of the entry condition of the step it leads
 * into. Dashes move while it runs. No letter [user, 2026-11-25]: the target step's pill already shows it. A wire into a
 * Never step never fires, so it is faded with a hollow head, as a frozen entry arrow is. `data-condition` names the
 * target's condition, for tests and tools.
 * <p>
 * Grab it to bend it [user, 2026-11-29]: an open hand over the wire, a closed one while dragging; the grabbed spot stays
 * under the cursor and a dashed line shows the natural curve, which a wire brought back near snaps onto (straight). The
 * arrowhead never turns: the wire always enters level. A press that does not move is a click (selects, as before). The
 * whole drag is one edit; a ghost wire and a read-only board do not bend.
 */
export function LinkWire({ id, data, selected, sourceX, sourceY, targetX, targetY }: EdgeProps) {
  const { condition, from, to, running, ghost = false, ghostKey, pick, bend = null } = data as {
    condition: number; from: string; to: string; running: boolean; ghost?: boolean; ghostKey?: string; pick?: PickInfo; bend?: Point | null;
  };
  const onBend = useWireBend();
  const flow = useReactFlow();
  const out = { x: sourceX, y: sourceY }, inn = { x: targetX, y: targetY };
  const [preview, setPreviewState] = useState<{ bend: Point | null; grip: Point } | null>(null);
  // the latest preview, for the drop: committing from a state updater could run twice
  const previewRef = useRef<{ bend: Point | null; grip: Point } | null>(null);
  const setPreview = (pv: { bend: Point | null; grip: Point } | null) => { previewRef.current = pv; setPreviewState(pv); };
  const drag = useRef<Drag | null>(null);
  const live = preview ? preview.bend : bend;
  const style = conditionStyle(condition);
  const never = condition === NEVER;
  const { d, mid } = wirePath(out, inn, live);
  const bendable = !!onBend && !ghost;

  // the drag listens on the window, so a fast pull that leaves the wire's hit band keeps bending it
  useEffect(() => {
    if (!preview) return;
    document.body.classList.add('wire-grabbing');
    return () => document.body.classList.remove('wire-grabbing');
  }, [preview !== null]); // eslint-disable-line react-hooks/exhaustive-deps

  const onPointerDown = (e: React.PointerEvent) => {
    if (!bendable || e.button !== 0) return;
    // keep the pane from panning; React Flow still selects the wire on the click that follows a still press
    e.stopPropagation();
    const p = flow.screenToFlowPosition({ x: e.clientX, y: e.clientY });
    const halves = wireHalves(out, inn, bend);
    const s = Math.min(0.9, Math.max(0.1, nearestAlong(halves, p)));
    drag.current = { pointer: e.pointerId, startScreen: { x: e.clientX, y: e.clientY }, startFlow: p, s, from: pointAlong(halves, s), bend0: bend, moved: false };
    const move = (ev: PointerEvent) => {
      const g = drag.current;
      if (!g || ev.pointerId !== g.pointer) return;
      if (!g.moved && Math.hypot(ev.clientX - g.startScreen.x, ev.clientY - g.startScreen.y) < SLOP) return;
      g.moved = true;
      const q = flow.screenToFlowPosition({ x: ev.clientX, y: ev.clientY });
      const goal = { x: g.from.x + q.x - g.startFlow.x, y: g.from.y + q.y - g.startFlow.y };
      let b: Point | null = bendToReach(out, inn, g.s, goal, g.bend0);
      if (Math.hypot(b.x, b.y) < SNAP) b = null;
      setPreview({ bend: b, grip: pointAlong(wireHalves(out, inn, b), g.s) });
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
        onBend!(from, to, pv.bend);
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

  // the curve's middle: where a wire's pick number and toolbar sit
  const marker = `arrow-${id}`;
  return (
    <g className={`link-wire${selected ? ' sel' : ''}${never ? ' never' : ''}${ghost ? ' ghost' : ''}${bendable ? ' bendable' : ''}${preview ? ' bending' : ''}`}
      data-condition={style.name} data-bent={live ? 'true' : undefined} style={{ color: style.colour }}>
      <defs>
        {/* orient 0: the head always points right, into the step's left side; the wire always arrives level */}
        <marker id={marker} viewBox="0 0 10 10" refX="1" refY="5" markerWidth="9" markerHeight="9" markerUnits="userSpaceOnUse" orient="0">
          {/* the hollow head is inset a unit so its outline is not clipped by the marker box */}
          <path className={`wire-head${never ? ' hollow' : ''}`} d={never ? 'M 1 1 L 9 5 L 1 9 z' : 'M 0 0 L 10 5 L 0 10 z'} />
        </marker>
      </defs>
      {preview && <path className={`wire-guide${preview.bend ? '' : ' near'}`} d={wirePath(out, inn, null).d} />}
      <path className={`wire-hit${bendable ? ' nopan' : ''}`} d={d} onPointerDown={onPointerDown} />
      <path className={`wire${selected ? ' sel' : ''}${running ? ' running' : ''}`} d={d} fill="none" markerEnd={`url(#${marker})`} />
      {preview
        ? <circle className="wire-grip" cx={preview.grip.x} cy={preview.grip.y} r={5} />
        : live && <circle className="wire-bent" cx={mid.x} cy={mid.y} r={2.6} />}
      <EdgeExtras id={id} pick={pick} self={ghostKey ? { kind: 'ghost', key: ghostKey } : { kind: 'wire', from, to }} selected={selected} x={mid.x - 4.5} y={mid.y - 4} />
    </g>
  );
}
