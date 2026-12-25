import { useStore, type EdgeProps } from '@xyflow/react';
import { conditionStyle } from '../wires';
import { halvesPath, hitPath, lineHalves } from '../wirePath';
import type { LineEnds, PickInfo } from '../toFlow';
import { EdgeExtras } from './EdgeExtras';
import { HIT_TRIM, pointRadius, useCardBoxes, useLineEnds, zoomOf } from './lineEnds';

/** The `Never` entry condition. */
const NEVER = 5;

/**
 * One wire (edge type `wire`): a thin curve in the colour of the entry condition of the step it leads into. Dashes move
 * while it runs. No letter [user, 2026-11-25]: the target step's pill already shows it. No arrowhead [user, 2026-12-24]:
 * the marks of the points it joins show the way it runs. A wire into a Never step never fires, so it is faded, as a frozen
 * entry arrow is. `data-condition` names the target's condition, for tests and tools. It curves on its own, never by hand
 * [user, 2026-12-24].
 */
export function LinkWire({ id, source, target, data, selected, sourceX, sourceY, targetX, targetY }: EdgeProps) {
  const { condition, from, to, running, ghost = false, ghostKey, pick } = data as {
    condition: number; from: string; to: string; running: boolean; ghost?: boolean; ghostKey?: string; pick?: PickInfo;
  };
  // the points it uses, on any sides [user, 2026-12-24]
  const { start, end } = useLineEnds(source, target, data as unknown as LineEnds, { sx: sourceX, sy: sourceY, tx: targetX, ty: targetY });
  const style = conditionStyle(condition);
  const never = condition === NEVER;
  // one circle only [user, 2026-12-25: "only one circle"]: the wire stops at the outer edge of the point it meets, so nothing
  // of it shows inside the point, however many wires meet there
  const zoom = useStore(zoomOf), r = pointRadius(zoom);
  const out = (e: typeof start) => ({ x: e.at.x + e.dir.x * r, y: e.at.y + e.dir.y * r });
  const halves = lineHalves(out(start), start.dir, out(end), end.dir);
  const { d, mid } = halvesPath(halves);
  const hit = hitPath(halves, HIT_TRIM / zoom, useCardBoxes());

  // the curve's middle: where a wire's pick number and toolbar sit
  return (
    <g className={`link-wire${selected ? ' sel' : ''}${never ? ' never' : ''}${ghost ? ' ghost' : ''}`}
      data-condition={style.name} style={{ color: style.colour }}>
      <path className="wire-hit" d={hit} />
      {/* under the line: the neutral halo, shown only while picked [user, 2026-12-24] */}
      <path className="line-halo outer" d={d} /><path className="line-halo inner" d={d} />
      <path className={`wire${selected ? ' sel' : ''}${running ? ' running' : ''}`} d={d} fill="none" />
      <EdgeExtras id={id} pick={pick} self={ghostKey ? { kind: 'ghost', key: ghostKey } : { kind: 'wire', from, to }} selected={selected} x={mid.x - 4.5} y={mid.y - 4} />
    </g>
  );
}
