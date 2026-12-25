import type { Point } from '../model/geometry';

/**
 * Every line's one shape [user, 2026-12-24: "on the earlier versions the user cannot curve the wire, it behave
 * automatically"]: out square to the side or circle point it leaves, in square to the side it enters, as two cubic halves
 * split at its middle (where a line's pick number and toolbar sit). No arrowhead [user, 2026-12-24]: the point's mark shows
 * the direction, so every line runs right up to its point.
 */
export type WireHalves = [[Point, Point, Point, Point], [Point, Point, Point, Point]];

/**
 * A line's two halves: `out` and `inn` are the outward unit vectors of the two ends' sides. Both handles are
 * `max(40, span / 2.4)` long, the span being the straight run between the ends.
 */
export function lineHalves(start: Point, out: Point, end: Point, inn: Point): WireHalves {
  const k = Math.max(40, Math.hypot(end.x - start.x, end.y - start.y) / 2.4);
  const p0 = start, p1 = { x: start.x + out.x * k, y: start.y + out.y * k }, p2 = { x: end.x + inn.x * k, y: end.y + inn.y * k }, p3 = end;
  // de Casteljau at t = 0.5
  const mid = (a: Point, b: Point): Point => ({ x: (a.x + b.x) / 2, y: (a.y + b.y) / 2 });
  const a = mid(p0, p1), bc = mid(p1, p2), d = mid(p2, p3), q2 = mid(a, bc), r1 = mid(bc, d), m = mid(q2, r1);
  return [[p0, a, q2, m], [m, r1, d, p3]];
}

const cubic = ([p0, p1, p2, p3]: [Point, Point, Point, Point], t: number): Point => {
  const u = 1 - t;
  return {
    x: u * u * u * p0.x + 3 * u * u * t * p1.x + 3 * u * t * t * p2.x + t * t * t * p3.x,
    y: u * u * u * p0.y + 3 * u * u * t * p1.y + 3 * u * t * t * p2.y + t * t * t * p3.y,
  };
};

/** The point at `s` along the whole line (0 its start, 0.5 its middle, 1 its end). */
export function pointAlong(h: WireHalves, s: number): Point {
  return s < 0.5 ? cubic(h[0], s * 2) : cubic(h[1], s * 2 - 1);
}

const n = (v: number) => Math.round(v * 100) / 100;

/** The SVG path of two halves, and their middle. */
export function halvesPath([[p0, a, q2, m], [, r1, d, p3]]: WireHalves): { d: string; mid: Point } {
  return {
    d: `M ${n(p0.x)} ${n(p0.y)} C ${n(a.x)} ${n(a.y)}, ${n(q2.x)} ${n(q2.y)}, ${n(m.x)} ${n(m.y)} C ${n(r1.x)} ${n(r1.y)}, ${n(d.x)} ${n(d.y)}, ${n(p3.x)} ${n(p3.y)}`,
    mid: m,
  };
}

/** A card's box on the board (flow units). */
export interface CardBox { x: number; y: number; w: number; h: number }

/**
 * A line's pick band, `trim` short of each end, and cut wherever it passes over a card (`boxes`). Lines are drawn above the
 * cards [user, 2026-12-24: "the wire always be on top and not under"], but only the stroke: where a line crosses a card the
 * card keeps the hover and the press (its points show, its name is clicked, a line is drawn from it); the line is picked
 * anywhere else. A polyline along the curve: it is only ever hit, never seen. A line too short to trim keeps a band round its
 * middle.
 */
export function hitPath(h: WireHalves, trim: number, boxes: readonly CardBox[] = []): string {
  const N = 64;
  const pts: Point[] = [];
  const len: number[] = [0];
  for (let i = 0; i <= N; i++) {
    const p = pointAlong(h, i / N);
    if (i > 0) len.push(len[i - 1]! + Math.hypot(p.x - pts[i - 1]!.x, p.y - pts[i - 1]!.y));
    pts.push(p);
  }
  const total = len[N]!;
  const cut = Math.min(trim, Math.max(0, total / 2 - 6));
  const over = (p: Point) => boxes.some((b) => p.x > b.x && p.x < b.x + b.w && p.y > b.y && p.y < b.y + b.h);
  let d = '', open = false;
  pts.forEach((p, i) => {
    const keep = len[i]! >= cut && len[i]! <= total - cut && !over(p);
    if (keep) { d += `${d ? ' ' : ''}${open ? 'L' : 'M'} ${n(p.x)} ${n(p.y)}`; open = true; } else open = false;
  });
  return d;
}

/**
 * Where an idle entry line breaks [user, 2026-12-25: "show that the wire is broken", option B of
 * https://claude.ai/artifact/PYqqnuqFqhnF6W4FG37oiu, no label]: the point `at` of the line's LENGTH along (0.7: near the step),
 * the unit direction the line runs there, the line's length, and the dash pattern that leaves a `gap`-px hole centred on it.
 * The length is measured on 64 samples, close enough for a dash on a curve.
 */
export function lineBreak(h: WireHalves, at = 0.7, gap = 12): { point: Point; dir: Point; length: number; dash: string } {
  const N = 64;
  const pts = Array.from({ length: N + 1 }, (_, i) => pointAlong(h, i / N));
  const acc = [0];
  for (let i = 1; i <= N; i++) acc.push(acc[i - 1]! + Math.hypot(pts[i]!.x - pts[i - 1]!.x, pts[i]!.y - pts[i - 1]!.y));
  const length = acc[N]!;
  const goal = length * at;
  let i = 1;
  while (i < N && acc[i]! < goal) i++;
  const a = pts[i - 1]!, b = pts[i]!, seg = acc[i]! - acc[i - 1]! || 1, f = (goal - acc[i - 1]!) / seg;
  const point = { x: a.x + (b.x - a.x) * f, y: a.y + (b.y - a.y) * f };
  const dir = { x: (b.x - a.x) / seg, y: (b.y - a.y) / seg };
  const before = Math.max(0, goal - gap / 2);
  return { point, dir, length, dash: `${n(before)} ${gap} ${n(length)}` };
}

/** An idle line's break [user, 2026-12-25]: two short slanted strokes across the gap at `p`, 3 px either side of it, leaning 30 degrees off square to the line. */
export function cutMarks(p: { x: number; y: number }, u: { x: number; y: number }): string {
  const nx = -u.y, ny = u.x;
  const vx = nx + u.x * 0.55, vy = ny + u.y * 0.55, vl = Math.hypot(vx, vy) || 1, L = 5 / vl;
  const r = (v: number) => Math.round(v * 100) / 100;
  return [-3, 3].map((o) => {
    const cx = p.x + u.x * o, cy = p.y + u.y * o;
    return `M ${r(cx - vx * L)} ${r(cy - vy * L)} L ${r(cx + vx * L)} ${r(cy + vy * L)}`;
  }).join(' ');
}
