import type { EdgeProps } from '@xyflow/react';
import type { Point } from '../../model/geometry';
import { conditionStyle } from '../wires';
import { wirePath, wireShape } from '../wirePath';
import type { PickInfo } from '../toFlow';
import { useWireBend } from '../nodes/boardContext';
import { EdgeExtras } from './EdgeExtras';
import { useBendDrag } from './useBendDrag';
import { sideVector } from '../turn';

/** The `Never` entry condition. */
const NEVER = 5;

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
export function LinkWire({ id, data, selected, sourceX, sourceY, targetX, targetY, sourcePosition, targetPosition }: EdgeProps) {
  const { condition, from, to, running, ghost = false, ghostKey, pick, bend = null } = data as {
    condition: number; from: string; to: string; running: boolean; ghost?: boolean; ghostKey?: string; pick?: PickInfo; bend?: Point | null;
  };
  const onBend = useWireBend();
  const out = { x: sourceX, y: sourceY }, inn = { x: targetX, y: targetY };
  // a turned card's sides [user, 2026-12-23]; the head points the way the wire enters (rightward, unturned)
  const sides = { from: sideVector(sourcePosition), to: sideVector(targetPosition) };
  const headAngle = Math.round(Math.atan2(-sides.to.y, -sides.to.x) * 180 / Math.PI);
  const { preview, live, onPointerDown, bendable } = useBendDrag(wireShape(out, inn, sides), bend,
    onBend && !ghost ? (b) => onBend(from, to, b) : null);
  const style = conditionStyle(condition);
  const never = condition === NEVER;
  const { d, mid } = wirePath(out, inn, live, sides);

  // the curve's middle: where a wire's pick number and toolbar sit
  const marker = `arrow-${id}`;
  return (
    <g className={`link-wire${selected ? ' sel' : ''}${never ? ' never' : ''}${ghost ? ' ghost' : ''}${bendable ? ' bendable' : ''}${preview ? ' bending' : ''}`}
      data-condition={style.name} data-bent={live ? 'true' : undefined} style={{ color: style.colour }}>
      <defs>
        {/* orient 0: the head always points right, into the step's left side; the wire always arrives level */}
        <marker id={marker} viewBox="0 0 10 10" refX="1" refY="5" markerWidth="9" markerHeight="9" markerUnits="userSpaceOnUse" orient={String(headAngle)}>
          {/* the hollow head is inset a unit so its outline is not clipped by the marker box */}
          <path className={`wire-head${never ? ' hollow' : ''}`} d={never ? 'M 1 1 L 9 5 L 1 9 z' : 'M 0 0 L 10 5 L 0 10 z'} />
        </marker>
      </defs>
      {preview && <path className={`wire-guide${preview.bend ? '' : ' near'}`} d={wirePath(out, inn, null, sides).d} />}
      <path className={`wire-hit${bendable ? ' nopan' : ''}`} d={d} onPointerDown={onPointerDown} />
      <path className={`wire${selected ? ' sel' : ''}${running ? ' running' : ''}`} d={d} fill="none" markerEnd={`url(#${marker})`} />
      {preview
        ? <circle className="wire-grip" cx={preview.grip.x} cy={preview.grip.y} r={5} />
        : live && <circle className="wire-bent" cx={mid.x} cy={mid.y} r={2.6} />}
      <EdgeExtras id={id} pick={pick} self={ghostKey ? { kind: 'ghost', key: ghostKey } : { kind: 'wire', from, to }} selected={selected} x={mid.x - 4.5} y={mid.y - 4} />
    </g>
  );
}
