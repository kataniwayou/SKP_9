import { createContext, useContext } from 'react';
import { ConnectionLineType, getBezierPath, useStore, type ConnectionLineComponentProps } from '@xyflow/react';
import type { LineRef } from '../../design/edits';
import type { Id } from '../../model/graph';
import type { MovingEnd } from '../connect';
import { pointOfHandle } from '../points';
import { conditionStyle } from '../wires';
import { halvesPath, lineHalves } from '../wirePath';
import { atRim, endOn, rimOf, zoomOf, type LineEnd } from './lineEnds';

/**
 * Moving a picked line's end to another point [user, 2026-12-26, mock https://claude.ai/artifact/EV9r2D1N5wDjvAW5z5a4Ga]: both
 * ends of every line [user, 2026-12-30]. While one moves, this holds the line, which end it is, which points can take it, and the
 * entry condition of a step (a wire wears the colour of the step it leads into, so of the step its moving end is over).
 */
export interface Moving {
  line: LineRef;
  /** The end that moves; the other stays where it is. */
  end: MovingEnd;
  /** Whether the end may land on this point of this item. */
  can: (node: string, point: number) => boolean;
  /** A step's entry condition, by its node id. */
  condition: (node: string) => number | undefined;
}
export const MovingContext = createContext<Moving | null>(null);
/** The class a point wears while a line's end moves: `can` when it may land there. */
export const useCanLand = (): ((node: string, point: number) => string) => {
  const m = useContext(MovingContext);
  return (node, point) => (m?.can(node, point) ? ' can' : '');
};

/** The blue dot on a picked line's movable end. It only shows: React Flow's own anchor under it (board.css) takes the press. */
export function EndKnob({ end }: { end: LineEnd }) {
  const at = end.on ?? end.at;
  return <circle className="line-knob" cx={at.x} cy={at.y} />;
}

/**
 * Where a line's toolbar stands (its tip's y) so that it covers none of the line's movable ends: on a short line it would lie over
 * the dot and take its press. `y` as it is when it is clear; else just above the dot it would cover. Sizes are screen px.
 */
export function clearOfKnobs(x: number, y: number, ends: readonly LineEnd[], zoom: number): number {
  const HALF = 110, TALL = 56, GAP = 16;
  let top = y;
  for (const e of [...ends].sort((a, b) => (b.on ?? b.at).y - (a.on ?? a.at).y)) {
    const p = e.on ?? e.at;
    if (Math.abs(p.x - x) * zoom < HALF && (p.y - top) * zoom < GAP && (top - p.y) * zoom < TALL) top = p.y - GAP / zoom;
  }
  return top;
}

const LINE_CLASS = { wire: ['link-wire sel', 'wire sel'], entry: ['entry-edge sel', 'entry-line'], cache: ['cache-edge sel', 'cache-line'] } as const;

/** The line under the pointer: React Flow's plain curve while one is drawn, the line itself, in its own look, while its end moves. */
export function DrawnLine({ fromNode, fromHandle, fromX, fromY, toX, toY, fromPosition, toPosition, connectionStatus, toNode, toHandle, connectionLineStyle }: ConnectionLineComponentProps) {
  const moving = useContext(MovingContext);
  const zoom = useStore(zoomOf);
  if (!moving) {
    const [d] = getBezierPath({ sourceX: fromX, sourceY: fromY, sourcePosition: fromPosition, targetX: toX, targetY: toY, targetPosition: toPosition });
    return <path d={d} fill="none" className="react-flow__connection-path" style={connectionLineStyle} data-type={ConnectionLineType.Bezier} />;
  }
  const endAt = (n: typeof fromNode, handle: string | null | undefined): LineEnd => {
    const p = pointOfHandle(handle) ?? 0;
    return atRim(n.type === 'workflow' ? endOn(n, undefined, p) : endOn(n, p, undefined), rimOf(n.type, zoom));
  };
  const from = endAt(fromNode, fromHandle.id);
  const landed = connectionStatus === 'valid' && toNode && toHandle ? toNode : null;
  const to: LineEnd = landed ? endAt(landed, toHandle!.id) : { at: { x: toX, y: toY }, dir: { x: -from.dir.x, y: -from.dir.y } };
  const { line } = moving;
  const { d } = halvesPath(lineHalves(from.at, from.dir, to.at, to.dir));
  const condition = line.kind === 'wire' ? moving.condition(landed && moving.end === 'target' ? landed.id : `st:${line.to as Id}`) : undefined;
  const [group, stroke] = LINE_CLASS[line.kind];
  return (
    <g className={`${group} moving-line`} style={condition !== undefined ? { color: conditionStyle(condition).colour } : undefined}>
      <path className="line-halo outer" d={d} /><path className="line-halo inner" d={d} />
      <path className={stroke} d={d} fill="none" />
      <EndKnob end={to} />
    </g>
  );
}
