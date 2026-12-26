import { useMemo } from 'react';
import { useInternalNode, useStore, type InternalNode, type ReactFlowState } from '@xyflow/react';
import type { CardBox } from '../wirePath';
import type { Point } from '../../model/geometry';
import { CIRCLE_D, CIRCLE_X } from '../geometry';
import { CIRCLE_GAP, LINE_GAP, cardPoint, circleDir, circlePoint, sideDir } from '../points';
import type { LineEnds } from '../toFlow';

/** One end of a line: its spot on the board and the outward direction of the side or circle point it sits on. */
export interface LineEnd { at: Point; dir: Point; /** The middle of its point, where the line itself stops short at the rim. */ on?: Point }

/** An end's spot: LINE_GAP (0, on the edge) out from a card side's middle (its one point), or CIRCLE_GAP from a circle point. */
export function endOn(n: InternalNode, side: number | undefined, circle: number | undefined): LineEnd {
  const pos = n.internals.positionAbsolute;
  if (circle !== undefined) {
    const c = circlePoint(CIRCLE_D, circle), dir = circleDir(circle);
    return { at: { x: pos.x + CIRCLE_X + c.x + dir.x * CIRCLE_GAP, y: pos.y + c.y + dir.y * CIRCLE_GAP }, dir };
  }
  const s = side ?? 0, dir = sideDir(s);
  const p = cardPoint(n.width ?? n.measured.width ?? 0, n.height ?? n.measured.height ?? 0, s);
  return { at: { x: pos.x + p.x + dir.x * LINE_GAP, y: pos.y + p.y + dir.y * LINE_GAP }, dir };
}

/**
 * A line's two ends from its nodes and its edge data [user, 2026-12-24]: the points it uses. Lines sharing a side all meet at
 * its one point [user, 2026-12-24: "it always connect to one single contact point in card side"].
 * Until a node is known the handle's own position stands in.
 */
export function useLineEnds(source: string, target: string, d: LineEnds, fallback: { sx: number; sy: number; tx: number; ty: number }): { start: LineEnd; end: LineEnd } {
  const s = useInternalNode(source), t = useInternalNode(target);
  const zoom = useStore(zoomOf);
  return {
    start: s ? atRim(endOn(s, d.fromSide, d.fromCircle), rimOf(s.type, zoom)) : { at: { x: fallback.sx, y: fallback.sy }, dir: d.fromCircle !== undefined ? circleDir(d.fromCircle) : sideDir(d.fromSide ?? 0) },
    end: t ? atRim(endOn(t, d.toSide, undefined), rimOf(t.type, zoom)) : { at: { x: fallback.tx, y: fallback.ty }, dir: sideDir(d.toSide ?? 0) },
  };
}

/** One circle at every point [user, 2026-12-25: "only one circle", then "entry and cache lines too ... consistent behavior"]:
 *  every line (step wire, entry line, cache line) stops at the outer edge of the point it meets, so nothing of it shows inside
 *  the point, however many lines meet there. */
export const atRim = (e: LineEnd, r: number): LineEnd => ({ at: { x: e.at.x + e.dir.x * r, y: e.at.y + e.dir.y * r }, dir: e.dir, on: e.at });
/** A point's outer radius in board units: a step card's grows with zoom out (board.css `.board .node` handle); a cache's and a
 *  workflow circle's are 5 px across at every zoom (board.css `.cache-chip` / `.tri` handle). */
export const SMALL_POINT_R = 2.5;
export const rimOf = (nodeType: string | undefined, zoom: number): number => (nodeType === 'step' ? pointRadius(zoom) : SMALL_POINT_R);

/** Screen px a line's pick band stops short of each end, clear of the point's catch zone (24 px, 1.3x on hover): see hitPath. */
export const HIT_TRIM = 18;
/** A card point's outer radius in board units at a zoom: half its width in board.css, clamp(6px, 6px / zoom, 18px). */
export const pointRadius = (zoom: number): number => Math.min(18, Math.max(6, 6 / zoom)) / 2;
/** The board's zoom, to turn screen px into board units. */
export const zoomOf = (s: ReactFlowState) => s.transform[2];

/** Every node's box as one string, so the store hands a line a new value only when a box really changed. */
const boxesKey = (s: ReactFlowState) => {
  let k = '';
  for (const n of s.nodeLookup.values()) {
    const p = n.internals.positionAbsolute, w = n.measured.width ?? n.width ?? 0, h = n.measured.height ?? n.height ?? 0;
    if (w && h) k += `${Math.round(p.x)},${Math.round(p.y)},${Math.round(w)},${Math.round(h)};`;
  }
  return k;
};
/** The boxes of every card on the board (ghosts and circles too): where a line's pick band is cut (hitPath). */
export function useCardBoxes(): CardBox[] {
  const key = useStore(boxesKey);
  return useMemo(() => key.split(';').filter(Boolean).map((r) => { const [x, y, w, h] = r.split(',').map(Number); return { x: x!, y: y!, w: w!, h: h! }; }), [key]);
}
