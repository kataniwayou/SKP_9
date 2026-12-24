import type { EdgeProps } from '@xyflow/react';
import type { Point } from '../../model/geometry';
import { conditionStyle } from '../wires';
import { halvesPath, lineHalves, type Shape } from '../wirePath';
import type { LineEnds, PickInfo } from '../toFlow';
import { useWireBend } from '../nodes/boardContext';
import { EdgeExtras } from './EdgeExtras';
import { useBendDrag } from './useBendDrag';
import { headPath, useLineEnds } from './lineEnds';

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
 * arrowhead never turns: the wire always enters square to the side it lands on. A press that does not move is a click (selects, as before). The
 * whole drag is one edit; a ghost wire and a read-only board do not bend.
 */
export function LinkWire({ id, source, target, data, selected, sourceX, sourceY, targetX, targetY }: EdgeProps) {
  const { condition, from, to, running, ghost = false, ghostKey, pick, bend = null } = data as {
    condition: number; from: string; to: string; running: boolean; ghost?: boolean; ghostKey?: string; pick?: PickInfo; bend?: Point | null;
  };
  const onBend = useWireBend();
  // the points it uses, on any sides [user, 2026-12-24]
  const { start, end } = useLineEnds(source, target, data as unknown as LineEnds, { sx: sourceX, sy: sourceY, tx: targetX, ty: targetY });
  const shape: Shape = (b) => lineHalves(start.at, start.dir, end.at, end.dir, b, true);
  const { preview, live, onPointerDown, bendable } = useBendDrag(shape, bend,
    onBend && !ghost ? (b) => onBend(from, to, b) : null);
  const style = conditionStyle(condition);
  const never = condition === NEVER;
  const { d, mid } = halvesPath(shape(live));

  // the curve's middle: where a wire's pick number and toolbar sit
  return (
    <g className={`link-wire${selected ? ' sel' : ''}${never ? ' never' : ''}${ghost ? ' ghost' : ''}${bendable ? ' bendable' : ''}${preview ? ' bending' : ''}`}
      data-condition={style.name} data-bent={live ? 'true' : undefined} style={{ color: style.colour }}>
      {preview && <path className={`wire-guide${preview.bend ? '' : ' near'}`} d={halvesPath(shape(null)).d} />}
      <path className={`wire-hit${bendable ? ' nopan' : ''}`} d={d} onPointerDown={onPointerDown} />
      <path className={`wire${selected ? ' sel' : ''}${running ? ' running' : ''}`} d={d} fill="none" />
      {/* the head: its tip on the point, pointing straight into the side */}
      <path className={`wire-head${never ? ' hollow' : ''}`} d={headPath(end)} />
      {preview
        ? <circle className="wire-grip" cx={preview.grip.x} cy={preview.grip.y} r={5} />
        : live && <circle className="wire-bent" cx={mid.x} cy={mid.y} r={2.6} />}
      <EdgeExtras id={id} pick={pick} self={ghostKey ? { kind: 'ghost', key: ghostKey } : { kind: 'wire', from, to }} selected={selected} x={mid.x - 4.5} y={mid.y - 4} />
    </g>
  );
}
