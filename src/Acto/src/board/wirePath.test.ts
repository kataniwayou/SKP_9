import { describe, expect, it } from 'vitest';
import { bendToReach, bendToReachOn, cacheHalves, cachePath, cacheShape, lineHalves, linePath, nearestAlong, pointAlong, wireHalves, wirePath } from './wirePath';

const out = { x: 100, y: 50 }, inn = { x: 400, y: 220 };

/** The one curve rule for a left-to-right wire (handle max(40, span / 2.4), 9 px head gap), evaluated at t. */
function oldCurve(t: number) {
  const tx = inn.x - 9, dx = Math.max(40, Math.hypot(tx - out.x, inn.y - out.y) / 2.4);
  const p = [out, { x: out.x + dx, y: out.y }, { x: tx - dx, y: inn.y }, { x: tx, y: inn.y }];
  const u = 1 - t;
  const w = [u * u * u, 3 * u * u * t, 3 * u * t * t, t * t * t];
  return { x: w.reduce((s, k, i) => s + k * p[i]!.x, 0), y: w.reduce((s, k, i) => s + k * p[i]!.y, 0) };
}

const close = (a: { x: number; y: number }, b: { x: number; y: number }, eps = 1e-6) =>
  expect(Math.hypot(a.x - b.x, a.y - b.y)).toBeLessThan(eps);

describe('wirePath', () => {
  it('with no bend is the one curve rule', () => {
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

describe('cachePath', () => {
  // a triangle's back, and the top of a cache below-left of it (the usual place), right of it, or above it
  const back = { x: 300, y: 120 };
  const tops = [{ x: 180, y: 260 }, { x: 520, y: 330 }, { x: 290, y: 20 }];

  it('with no bend is the one curve rule, headless: handles max(40, span / 2.4) long, out left, in from above', () => {
    for (const top of tops) {
      const k = Math.max(40, Math.hypot(top.x - back.x, top.y - back.y) / 2.4);
      const p = [back, { x: back.x - k, y: back.y }, { x: top.x, y: top.y - k }, top];
      const h = cacheHalves(back, top, null);
      for (const s of [0, 0.2, 0.5, 0.8, 1]) {
        const t = s, u = 1 - t, w = [u * u * u, 3 * u * u * t, 3 * u * t * t, t * t * t];
        close(pointAlong(h, s), { x: w.reduce((a, c, i) => a + c * p[i]!.x, 0), y: w.reduce((a, c, i) => a + c * p[i]!.y, 0) }, 1e-6);
      }
    }
  });

  it('whatever the bend, it leaves the triangle leftward and enters the cache from above', () => {
    for (const top of tops) {
      for (const bend of [{ x: 0, y: -300 }, { x: -400, y: 60 }, { x: 500, y: 500 }, { x: 30, y: -10 }]) {
        const [[p0, a], [, , d, p3]] = cacheHalves(back, top, bend);
        expect(a.y).toBe(p0.y);
        expect(a.x).toBeLessThan(p0.x);
        expect(d.x).toBe(p3.x);
        expect(d.y).toBeLessThan(p3.y);
      }
    }
  });

  it('a bend moves the middle by exactly the bend; the ends stay', () => {
    const top = tops[0]!, bend = { x: -120, y: 80 };
    const straight = cachePath(back, top, null).mid, bent = cachePath(back, top, bend).mid;
    close(bent, { x: straight.x + bend.x, y: straight.y + bend.y });
    close(pointAlong(cacheHalves(back, top, bend), 0), back);
    close(pointAlong(cacheHalves(back, top, bend), 1), top);
  });

  it('the grabbed spot follows the cursor on a cache line too', () => {
    // a drag: the grabbed spot pulled left and down, up and right, far right (near an end, where the line is pinned, a
    // long pull outruns it, on a wire as on a cache line)
    for (const s of [0.3, 0.5, 0.7]) {
      for (const [dx, dy] of [[-90, 120], [60, -40], [200, 0]] as const) {
        const from = pointAlong(cacheHalves(back, tops[0]!, null), s), goal = { x: from.x + dx, y: from.y + dy };
        const b = bendToReachOn(cacheShape(back, tops[0]!), s, goal, null);
        close(pointAlong(cacheHalves(back, tops[0]!, b), s), goal, 0.5);
      }
    }
  });

  it('bendToReach is bendToReachOn for a step wire', () => {
    close(bendToReach(out, inn, 0.3, { x: 180, y: 320 }, null), bendToReachOn((b) => wireHalves(out, inn, b), 0.3, { x: 180, y: 320 }, null), 1e-9);
  });
});

describe('lineHalves', () => {
  const o = { x: 1, y: 0 }, i = { x: -1, y: 0 };
  it('with a head ends 9 px out from the end along inn; without, on the end', () => {
    const end = { x: 249, y: 0 };
    close(pointAlong(lineHalves({ x: 0, y: 0 }, o, end, i, null, true), 1), { x: 240, y: 0 });
    close(pointAlong(lineHalves({ x: 0, y: 0 }, o, end, i, null, false), 1), end);
  });
  it('handle length for a 240 px span is max(40, 240 / 2.4) = 100; zero bend leaves start along out', () => {
    const [[p0, a], [, , d, p3]] = lineHalves({ x: 0, y: 0 }, o, { x: 249, y: 0 }, i, null, true);
    expect(a).toEqual({ x: 50, y: 0 }); // the natural first handle (100) halved by the split
    expect(p0).toEqual({ x: 0, y: 0 });
    expect(d).toEqual({ x: 190, y: 0 });
    expect(p3).toEqual({ x: 240, y: 0 });
  });
  it('a short span keeps the 40 px floor', () => {
    const [[, a]] = lineHalves({ x: 0, y: 0 }, o, { x: 50, y: 0 }, i, null, true);
    expect(a.x).toBe(20);
  });
  it('joins any sides: leaves up, enters from the right', () => {
    const [[p0, a], [, , d, p3]] = lineHalves({ x: 0, y: 0 }, { x: 0, y: -1 }, { x: 200, y: -200 }, { x: 1, y: 0 }, null, false);
    expect(a.x).toBe(p0.x);
    expect(a.y).toBeLessThan(p0.y);
    expect(d.y).toBe(p3.y);
    expect(d.x).toBeGreaterThan(p3.x);
  });
  it('linePath names the middle', () => {
    const { d, mid } = linePath({ x: 0, y: 0 }, o, { x: 200, y: 100 }, i, { x: 5, y: 5 }, true);
    expect(d.startsWith('M 0 0 C')).toBe(true);
    expect(Number.isFinite(mid.x)).toBe(true);
  });
});
