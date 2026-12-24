import { Position } from '@xyflow/react';
import type { Point } from '../model/geometry';
import type { LinePoints } from '../design/board';

/**
 * Connection points [user, 2026-12-24]: a step or cache card has one per side (0 right, 1 bottom, 2 left, 3 top,
 * clockwise from the right), a workflow circle has 12 (0 at the right, then every 30 degrees clockwise on screen).
 * A line that names no point uses its classic one, so a board drawn before points looks as it did.
 */
export const CLASSIC: { wire: Required<LinePoints>; entry: Required<LinePoints>; cache: Required<LinePoints> } = {
  wire: { from: 0, to: 2 },
  entry: { from: 0, to: 2 },
  cache: { from: 6, to: 3 },
};

/** The outward unit vector of a card side (screen axes: y grows down). */
export function sideDir(side: number): Point {
  switch (((side % 4) + 4) % 4) {
    case 0: return { x: 1, y: 0 };
    case 1: return { x: 0, y: 1 };
    case 2: return { x: -1, y: 0 };
    default: return { x: 0, y: -1 };
  }
}

/** The outward unit vector of a circle point. */
export function circleDir(i: number): Point {
  const a = (i * Math.PI) / 6;
  return { x: Math.cos(a), y: Math.sin(a) };
}

/** The middle of a card's side, node-local. */
export function cardPoint(w: number, h: number, side: number): Point {
  const d = sideDir(side);
  return { x: w / 2 + (d.x * w) / 2, y: h / 2 + (d.y * h) / 2 };
}

/** A point on the edge of a circle of diameter `d` whose shape starts at the node's origin, node-local. */
export function circlePoint(d: number, i: number): Point {
  const v = circleDir(i), r = d / 2;
  return { x: r + v.x * r, y: r + v.y * r };
}

/** The side of a w x h card whose middle is nearest `local`. */
export function nearestCardSide(w: number, h: number, local: Point): number {
  let best = 0, bd = Infinity;
  for (let s = 0; s < 4; s++) {
    const p = cardPoint(w, h, s), dd = (p.x - local.x) ** 2 + (p.y - local.y) ** 2;
    if (dd < bd) { bd = dd; best = s; }
  }
  return best;
}

/** The circle point (0..11) nearest `local`. */
export function nearestCirclePoint(d: number, local: Point): number {
  let best = 0, bd = Infinity;
  for (let i = 0; i < 12; i++) {
    const p = circlePoint(d, i), dd = (p.x - local.x) ** 2 + (p.y - local.y) ** 2;
    if (dd < bd) { bd = dd; best = i; }
  }
  return best;
}

/** How far apart lines sharing a side sit. */
const SPREAD = 16;

/**
 * Lines sharing one side fan out along it: 16 px apart, centred on the side's middle, in the order of where their other
 * ends lie along the side (top to bottom on a left or right side, left to right on a top or bottom one), so they do not cross.
 */
export function spread(ends: { key: string; side: number; other: Point }[]): Map<string, number> {
  const out = new Map<string, number>();
  const bySide = new Map<number, typeof ends>();
  for (const e of ends) bySide.set(e.side, [...(bySide.get(e.side) ?? []), e]);
  for (const [side, group] of bySide) {
    const alongY = side % 2 === 0;
    const sorted = [...group].sort((a, b) => (alongY ? a.other.y - b.other.y : a.other.x - b.other.x));
    sorted.forEach((e, i) => out.set(e.key, (i - (sorted.length - 1) / 2) * SPREAD));
  }
  return out;
}

const SIDE_POSITIONS = [Position.Right, Position.Bottom, Position.Left, Position.Top] as const;
/** A card side's React Flow Position (0 right, 1 bottom, 2 left, 3 top). */
export const sidePosition = (side: number): Position => SIDE_POSITIONS[((side % 4) + 4) % 4]!;
/** A circle point's React Flow Position: the side of the node it is nearest. */
export const circlePosition = (i: number): Position => sidePosition(Math.round(i / 3));

/** A point's React Flow handle id. */
export const handleId = (n: number): string => `p${n}`;

/** The point a handle id names, or null for anything else (the old `in` and `out` ids). */
export function pointOfHandle(id: string | null | undefined): number | null {
  const m = /^p(\d+)$/.exec(id ?? '');
  return m ? Number(m[1]) : null;
}
