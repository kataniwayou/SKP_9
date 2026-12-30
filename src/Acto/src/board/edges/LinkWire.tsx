import { useStore, type EdgeProps } from '@xyflow/react';
import { conditionStyle } from '../wires';
import { cutMarks, halvesPath, hitPath, lineBreak, lineHalves } from '../wirePath';
import type { LineEnds, PickInfo } from '../toFlow';
import { EdgeExtras } from './EdgeExtras';
import { useLineFlow, type LineMovers } from './useLineFlow';
import { HIT_TRIM, useCardBoxes, useLineEnds, zoomOf } from './lineEnds';
import { EndKnob, clearOfKnobs } from './MovingLine';

/** The `Never` entry condition. */
const NEVER = 5;

/**
 * One wire (edge type `wire`): a thin curve in the colour of the entry condition of the step it leads into. Dashes move
 * as the ring of the workflow that fires it (useLineFlow). No letter [user, 2026-11-25]: the target step's pill already shows it. No arrowhead [user, 2026-12-24]:
 * the marks of the points it joins show the way it runs. A wire into a Never step never fires, so it is faded and broken near
 * that step with pink cut marks, as a frozen entry arrow is [user, 2026-12-25: "the never can be applied on each of the steps"].
 * `data-condition` names the target's condition, for tests and tools. It curves on its own, never by hand
 * [user, 2026-12-24].
 */
export function LinkWire({ id, source, target, data, selected, sourceX, sourceY, targetX, targetY }: EdgeProps) {
  const { condition, from, to, ghost = false, ghostKey, pick } = data as {
    condition: number; from: string; to: string; ghost?: boolean; ghostKey?: string; pick?: PickInfo;
  };
  // the points it uses, on any sides [user, 2026-12-24]
  const movable = (data as { movable?: boolean }).movable === true;
  const zoom = useStore(zoomOf);
  const { start, end } = useLineEnds(source, target, data as unknown as LineEnds, { sx: sourceX, sy: sourceY, tx: targetX, ty: targetY });
  const { flowing, line } = useLineFlow(data as LineMovers);
  const style = conditionStyle(condition);
  const never = condition === NEVER;
  // its ends stop at the points' outer edges (useLineEnds, atRim)
  const halves = lineHalves(start.at, start.dir, end.at, end.dir);
  const { d, mid } = halvesPath(halves);
  const cut = never && !ghost ? lineBreak(halves) : null;
  const hit = hitPath(halves, HIT_TRIM / zoom, useCardBoxes());

  // the curve's middle: where a wire's pick number and toolbar sit
  return (
    <g className={`link-wire${selected ? ' sel' : ''}${never ? ' never' : ''}${ghost ? ' ghost' : ''}`}
      data-condition={style.name} style={{ color: style.colour }}>
      <path className="wire-hit" d={hit} />
      {/* under the line: the neutral halo, shown only while picked [user, 2026-12-24] */}
      <path className="line-halo outer" d={d} /><path className="line-halo inner" d={d} />
      <path ref={line} className={`wire${selected ? ' sel' : ''}${flowing ? ' running' : ''}`} d={d} fill="none" style={cut ? { strokeDasharray: cut.dash } : undefined} />
      {cut && <path className="entry-cut frozen" d={cutMarks(cut.point, cut.dir)} />}
      {movable && <><EndKnob end={start} /><EndKnob end={end} /></>}
      <EdgeExtras id={id} pick={pick} self={ghostKey ? { kind: 'ghost', key: ghostKey } : { kind: 'wire', from, to }} selected={selected} x={mid.x - 4.5} y={movable ? clearOfKnobs(mid.x - 4.5, mid.y - 4, [start, end], zoom) : mid.y - 4} />
    </g>
  );
}
