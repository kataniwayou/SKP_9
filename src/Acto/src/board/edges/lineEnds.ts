import { useInternalNode, type InternalNode } from '@xyflow/react';
import type { Point } from '../../model/geometry';
import { CIRCLE_D, CIRCLE_X } from '../geometry';
import { cardPoint, circleDir, circlePoint, sideDir } from '../points';
import type { LineEnds } from '../toFlow';

/** One end of a line: its spot on the board and the outward direction of the side or circle point it sits on. */
export interface LineEnd { at: Point; dir: Point }

/** An end's spot: a card side's middle moved `offset` along the side, or a circle point. */
export function endOn(n: InternalNode, side: number | undefined, circle: number | undefined, offset: number): LineEnd {
  const pos = n.internals.positionAbsolute;
  if (circle !== undefined) {
    const c = circlePoint(CIRCLE_D, circle);
    return { at: { x: pos.x + CIRCLE_X + c.x, y: pos.y + c.y }, dir: circleDir(circle) };
  }
  const s = side ?? 0, dir = sideDir(s);
  const p = cardPoint(n.width ?? n.measured.width ?? 0, n.height ?? n.measured.height ?? 0, s);
  return { at: { x: pos.x + p.x + (dir.y !== 0 ? offset : 0), y: pos.y + p.y + (dir.x !== 0 ? offset : 0) }, dir };
}

/**
 * A line's two ends from its nodes and its edge data [user, 2026-12-24]: the points it uses, spread along a shared side.
 * Until a node is known the handle's own position stands in.
 */
export function useLineEnds(source: string, target: string, d: LineEnds, fallback: { sx: number; sy: number; tx: number; ty: number }): { start: LineEnd; end: LineEnd } {
  const s = useInternalNode(source), t = useInternalNode(target);
  return {
    start: s ? endOn(s, d.fromSide, d.fromCircle, d.fromOffset ?? 0) : { at: { x: fallback.sx, y: fallback.sy }, dir: d.fromCircle !== undefined ? circleDir(d.fromCircle) : sideDir(d.fromSide ?? 0) },
    end: t ? endOn(t, d.toSide, undefined, d.toOffset ?? 0) : { at: { x: fallback.tx, y: fallback.ty }, dir: sideDir(d.toSide ?? 0) },
  };
}

/** An arrowhead as a path: its tip on the end, pointing straight into the side (never turning with the curve). */
export function headPath({ at: q, dir: d }: LineEnd): string {
  const b = { x: q.x + d.x * 10, y: q.y + d.y * 10 }, n = { x: -d.y * 5.5, y: d.x * 5.5 };
  const r = (v: number) => Math.round(v * 100) / 100;
  return `M ${r(q.x)} ${r(q.y)} L ${r(b.x + n.x)} ${r(b.y + n.y)} L ${r(b.x - n.x)} ${r(b.y - n.y)} Z`;
}
