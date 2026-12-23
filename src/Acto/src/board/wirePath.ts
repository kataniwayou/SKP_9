import type { Point } from '../model/geometry';

/**
 * A wire's shape, as two cubic halves. With no bend it is the one curve the board always drew (out level to the
 * right, in level from the left, a 9 px gap for the head), split at its middle. A bend moves that middle, and the
 * handles beside it, by exactly the bend; the outer handles keep their direction, so the wire always leaves level and
 * enters level and the arrowhead never turns. The end runs grow with the bend, so a long pull sweeps instead of
 * hooking at the ends [user, 2026-11-29: the approved mock, version 5].
 * <p>
 * A cache line [user, 2026-11-30: "the bending wire behavior should be applied on cache wire as well"] bends the same
 * way: it always leaves the triangle's back leftward and always enters the cache from above.
 */
export type WireHalves = [[Point, Point, Point, Point], [Point, Point, Point, Point]];

/** A curve's natural shape (no bend): its cubic, and the way it leaves its start and enters its end (unit vectors). */
interface Natural { c: [Point, Point, Point, Point]; leave: Point; enter: Point }

/** How much the end runs grow per unit of bend. */
const GROW = 0.35;

/** The natural cubic split at its middle, the middle and its inner handles moved by the bend, the end runs grown. */
function bent({ c: [p0, p1, p2, p3], leave, enter }: Natural, bend: Point | null): WireHalves {
  const b = bend ?? { x: 0, y: 0 };
  const grow = GROW * Math.hypot(b.x, b.y);
  const mid = (w: number[], ps: Point[]): Point => ({
    x: w.reduce((s, k, i) => s + k * ps[i]!.x, 0) + b.x,
    y: w.reduce((s, k, i) => s + k * ps[i]!.y, 0) + b.y,
  });
  const q2 = mid([0.25, 0.5, 0.25], [p0, p1, p2]);
  const m = mid([0.125, 0.375, 0.375, 0.125], [p0, p1, p2, p3]);
  const r1 = mid([0.25, 0.5, 0.25], [p1, p2, p3]);
  // the end handles: the natural ones' halves (de Casteljau), pushed further along the way the curve leaves and enters
  const a = { x: (p0.x + p1.x) / 2 + grow * leave.x, y: (p0.y + p1.y) / 2 + grow * leave.y };
  const d = { x: (p2.x + p3.x) / 2 - grow * enter.x, y: (p2.y + p3.y) / 2 - grow * enter.y };
  return [[p0, a, q2, m], [m, r1, d, p3]];
}

/** Outward unit vectors of the sides a line leaves from and enters by: unturned, a wire leaves right and enters left. */
export interface Sides { from: Point; to: Point }
const WIRE_SIDES: Sides = { from: { x: 1, y: 0 }, to: { x: -1, y: 0 } };
const CACHE_SIDES: Sides = { from: { x: -1, y: 0 }, to: { x: 0, y: -1 } };
const dot = (a: Point, b: Point) => a.x * b.x + a.y * b.y;

/**
 * A step wire's natural curve: out square to its side, in square to the target's side, ending 9 px short for the head.
 * Unturned that is level out to the right and level in from the left, exactly as before [cards turn, user 2026-12-23].
 */
function wireNatural(out: Point, inn: Point, s: Sides = WIRE_SIDES): Natural {
  const end = { x: inn.x + s.to.x * 9, y: inn.y + s.to.y * 9 };
  const k = Math.max(40, Math.abs(dot({ x: end.x - out.x, y: end.y - out.y }, s.from)) / 2);
  return {
    c: [out, { x: out.x + s.from.x * k, y: out.y + s.from.y * k }, { x: end.x + s.to.x * k, y: end.y + s.to.y * k }, end],
    leave: s.from, enter: { x: -s.to.x, y: -s.to.y },
  };
}

/** React Flow's bezier control offset (curvature 0.25): what the cache line always drew. */
const offset = (distance: number) => (distance >= 0 ? 0.5 * distance : 0.25 * 25 * Math.sqrt(-distance));

/** A cache line's natural curve: React Flow's bezier from the triangle's back (unturned: leaving left) into the cache's entry (unturned: its top, entering down). */
function cacheNatural(back: Point, top: Point, s: Sides = CACHE_SIDES): Natural {
  const a = offset(dot({ x: top.x - back.x, y: top.y - back.y }, s.from));
  const b = offset(dot({ x: back.x - top.x, y: back.y - top.y }, s.to));
  return {
    c: [back, { x: back.x + s.from.x * a, y: back.y + s.from.y * a }, { x: top.x + s.to.x * b, y: top.y + s.to.y * b }, top],
    leave: s.from, enter: { x: -s.to.x, y: -s.to.y },
  };
}

export function wireHalves(out: Point, inn: Point, bend: Point | null = null, sides?: Sides): WireHalves {
  return bent(wireNatural(out, inn, sides), bend);
}

export function cacheHalves(back: Point, top: Point, bend: Point | null = null, sides?: Sides): WireHalves {
  return bent(cacheNatural(back, top, sides), bend);
}

/** A curve's halves for a bend: one of the two shapes above, its ends fixed. */
export type Shape = (bend: Point | null) => WireHalves;

export const wireShape = (out: Point, inn: Point, sides?: Sides): Shape => (bend) => wireHalves(out, inn, bend, sides);
export const cacheShape = (back: Point, top: Point, sides?: Sides): Shape => (bend) => cacheHalves(back, top, bend, sides);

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
 * The bend that puts the curve's point at `s` on `goal`: what keeps the grabbed spot under the cursor. The point at `s`
 * moves less than the bend (the ends are pinned), so it is corrected a few times by what is still missing.
 */
export function bendToReachOn(shape: Shape, s: number, goal: Point, start: Point | null): Point {
  const t = s < 0.5 ? s * 2 : s * 2 - 1, u = 1 - t;
  const reach = Math.max(0.25, s < 0.5 ? 3 * u * t * t + t * t * t : u * u * u + 3 * u * u * t);
  let b = start ? { ...start } : { x: 0, y: 0 };
  for (let i = 0; i < 12; i++) {
    const q = pointAlong(shape(b), s);
    b = { x: b.x + (goal.x - q.x) / reach, y: b.y + (goal.y - q.y) / reach };
  }
  return b;
}

/** {@link bendToReachOn} for a step wire. */
export function bendToReach(out: Point, inn: Point, s: number, goal: Point, start: Point | null): Point {
  return bendToReachOn(wireShape(out, inn), s, goal, start);
}

const n = (v: number) => Math.round(v * 100) / 100;

/** The SVG path of two halves, and their middle (where a bent line's dot, its pick number and its toolbar sit). */
export function halvesPath([[p0, a, q2, m], [, r1, d, p3]]: WireHalves): { d: string; mid: Point } {
  return {
    d: `M ${n(p0.x)} ${n(p0.y)} C ${n(a.x)} ${n(a.y)}, ${n(q2.x)} ${n(q2.y)}, ${n(m.x)} ${n(m.y)} C ${n(r1.x)} ${n(r1.y)}, ${n(d.x)} ${n(d.y)}, ${n(p3.x)} ${n(p3.y)}`,
    mid: m,
  };
}

/** A step wire's SVG path, and its middle. */
export function wirePath(out: Point, inn: Point, bend: Point | null = null, sides?: Sides): { d: string; mid: Point } {
  return halvesPath(wireHalves(out, inn, bend, sides));
}

/** A cache line's SVG path, and its middle. */
export function cachePath(back: Point, top: Point, bend: Point | null = null, sides?: Sides): { d: string; mid: Point } {
  return halvesPath(cacheHalves(back, top, bend, sides));
}
