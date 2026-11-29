import { describe, expect, it } from 'vitest';
import { bendToReach, nearestAlong, pointAlong, wireHalves, wirePath } from './wirePath';

const out = { x: 100, y: 50 }, inn = { x: 400, y: 220 };

/** The one curve the board drew before bends, evaluated at t. */
function oldCurve(t: number) {
  const tx = inn.x - 9, dx = Math.max(40, Math.abs(tx - out.x) / 2);
  const p = [out, { x: out.x + dx, y: out.y }, { x: tx - dx, y: inn.y }, { x: tx, y: inn.y }];
  const u = 1 - t;
  const w = [u * u * u, 3 * u * u * t, 3 * u * t * t, t * t * t];
  return { x: w.reduce((s, k, i) => s + k * p[i]!.x, 0), y: w.reduce((s, k, i) => s + k * p[i]!.y, 0) };
}

const close = (a: { x: number; y: number }, b: { x: number; y: number }, eps = 1e-6) =>
  expect(Math.hypot(a.x - b.x, a.y - b.y)).toBeLessThan(eps);

describe('wirePath', () => {
  it('with no bend is exactly the curve the board always drew', () => {
    const h = wireHalves(out, inn, null);
    for (const s of [0, 0.1, 0.25, 0.4, 0.5, 0.6, 0.75, 0.9, 1]) close(pointAlong(h, s), oldCurve(s));
  });

  it('a bend moves the middle by exactly the bend and keeps both ends where they were', () => {
    const bend = { x: -120, y: 80 };
    const h = wireHalves(out, inn, bend);
    close(pointAlong(h, 0.5), { x: oldCurve(0.5).x + bend.x, y: oldCurve(0.5).y + bend.y });
    close(pointAlong(h, 0), out);
    close(pointAlong(h, 1), { x: inn.x - 9, y: inn.y });
  });

  it('whatever the bend, the wire leaves level to the right and arrives level from the left: the head never turns', () => {
    for (const bend of [{ x: 0, y: -300 }, { x: -400, y: 60 }, { x: 500, y: 500 }, { x: 30, y: -10 }]) {
      const [[p0, a], [, , d, p3]] = wireHalves(out, inn, bend);
      expect(a.y).toBe(p0.y);
      expect(a.x).toBeGreaterThan(p0.x);
      expect(d.y).toBe(p3.y);
      expect(d.x).toBeLessThan(p3.x);
    }
  });

  it('the grabbed spot follows the cursor: bendToReach puts the point at s on the goal', () => {
    for (const s of [0.15, 0.3, 0.5, 0.7, 0.85]) {
      const goal = { x: 180, y: 320 };
      const b = bendToReach(out, inn, s, goal, null);
      close(pointAlong(wireHalves(out, inn, b), s), goal, 1.5);
    }
  });

  it('nearestAlong finds where on the wire a press landed', () => {
    const h = wireHalves(out, inn, { x: 40, y: -60 });
    expect(nearestAlong(h, pointAlong(h, 0.3))).toBeCloseTo(0.3, 2);
  });

  it('the path names its middle (where the bent dot, the pick number and the toolbar sit)', () => {
    const { d, mid } = wirePath(out, inn, { x: 10, y: 20 });
    expect(d.startsWith(`M ${out.x} ${out.y} C`)).toBe(true);
    expect(d.match(/ C /g)).toHaveLength(2);
    close(mid, { x: oldCurve(0.5).x + 10, y: oldCurve(0.5).y + 20 });
  });
});
