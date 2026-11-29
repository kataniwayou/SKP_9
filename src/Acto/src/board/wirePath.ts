import type { Point } from '../model/geometry';

/**
 * A wire's shape, as two cubic halves. With no bend it is the one curve the board always drew (out level to the
 * right, in level from the left, a 9 px gap for the head), split at its middle. A bend moves that middle, and the
 * handles beside it, by exactly the bend; the outer handles stay level, so the wire always leaves level and enters
 * level and the arrowhead never turns. The level runs grow with the bend, so a long pull sweeps instead of hooking
 * at the ends [user, 2026-11-29: the approved mock, version 5].
 */
export type WireHalves = [[Point, Point, Point, Point], [Point, Point, Point, Point]];

/** How much the level runs at the ends grow per unit of bend. */
const GROW = 0.35;

export function wireHalves(out: Point, inn: Point, bend: Point | null = null): WireHalves {
  const tx = inn.x - 9;
  const dx = Math.max(40, Math.abs(tx - out.x) / 2);
  const p0 = out, p1 = { x: out.x + dx, y: out.y }, p2 = { x: tx - dx, y: inn.y }, p3 = { x: tx, y: inn.y };
  const b = bend ?? { x: 0, y: 0 };
  const grow = GROW * Math.hypot(b.x, b.y);
  const mid = (w: number[], ps: Point[]): Point => ({
    x: w.reduce((s, k, i) => s + k * ps[i]!.x, 0) + b.x,
    y: w.reduce((s, k, i) => s + k * ps[i]!.y, 0) + b.y,
  });
  const q2 = mid([0.25, 0.5, 0.25], [p0, p1, p2]);
  const m = mid([0.125, 0.375, 0.375, 0.125], [p0, p1, p2, p3]);
  const r1 = mid([0.25, 0.5, 0.25], [p1, p2, p3]);
  const a = { x: (p0.x + p1.x) / 2 + grow, y: p0.y };
  const d = { x: (p2.x + p3.x) / 2 - grow, y: p3.y };
  return [[p0, a, q2, m], [m, r1, d, p3]];
}

const cubic = ([p0, p1, p2, p3]: [Point, Point, Point, Point], t: number): Point => {
  const u = 1 - t;
  return {
    x: u * u * u * p0.x + 3 * u * u * t * p1.x + 3 * u * t * t * p2.x + t * t * t * p3.x,
    y: u * u * u * p0.y + 3 * u * u * t * p1.y + 3 * u * t * t * p2.y + t * t * t * p3.y,
  };
};

/** The point at `s` along the whole wire (0 its start, 0.5 its middle, 1 its end). */
export function pointAlong(h: WireHalves, s: number): Point {
  return s < 0.5 ? cubic(h[0], s * 2) : cubic(h[1], s * 2 - 1);
}

/** The `s` of the wire's point nearest `p` (what a grab picked up). */
export function nearestAlong(h: WireHalves, p: Point): number {
  let best = 0.5, bd = Infinity;
  for (let i = 0; i <= 200; i++) {
    const q = pointAlong(h, i / 200), dd = (q.x - p.x) ** 2 + (q.y - p.y) ** 2;
    if (dd < bd) { bd = dd; best = i / 200; }
  }
  return best;
}

/**
 * The bend that puts the wire's point at `s` on `goal`: what keeps the grabbed spot under the cursor. The point at `s`
 * moves less than the bend (the ends are pinned), so it is corrected a few times by what is still missing.
 */
export function bendToReach(out: Point, inn: Point, s: number, goal: Point, start: Point | null): Point {
  const t = s < 0.5 ? s * 2 : s * 2 - 1, u = 1 - t;
  const reach = Math.max(0.25, s < 0.5 ? 3 * u * t * t + t * t * t : u * u * u + 3 * u * u * t);
  let b = start ? { ...start } : { x: 0, y: 0 };
  for (let i = 0; i < 12; i++) {
    const q = pointAlong(wireHalves(out, inn, b), s);
    b = { x: b.x + (goal.x - q.x) / reach, y: b.y + (goal.y - q.y) / reach };
  }
  return b;
}

const n = (v: number) => Math.round(v * 100) / 100;

/** The wire's SVG path, and its middle (where a bent wire's dot, its pick number and its toolbar sit). */
export function wirePath(out: Point, inn: Point, bend: Point | null = null): { d: string; mid: Point } {
  const [[p0, a, q2, m], [, r1, d, p3]] = wireHalves(out, inn, bend);
  return {
    d: `M ${n(p0.x)} ${n(p0.y)} C ${n(a.x)} ${n(a.y)}, ${n(q2.x)} ${n(q2.y)}, ${n(m.x)} ${n(m.y)} C ${n(r1.x)} ${n(r1.y)}, ${n(d.x)} ${n(d.y)}, ${n(p3.x)} ${n(p3.y)}`,
    mid: m,
  };
}
