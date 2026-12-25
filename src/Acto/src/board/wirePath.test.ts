import { describe, expect, it } from 'vitest';
import { halvesPath, hitPath, lineHalves, pointAlong } from './wirePath';

describe('wirePath', () => {
  const R = { x: 1, y: 0 }, L = { x: -1, y: 0 }, U = { x: 0, y: -1 };
  it('runs right up to both points: no stand-off for a head [user, 2026-12-24]', () => {
    const h = lineHalves({ x: 0, y: 0 }, R, { x: 300, y: 100 }, L);
    expect(pointAlong(h, 0)).toEqual({ x: 0, y: 0 });
    expect(pointAlong(h, 1)).toEqual({ x: 300, y: 100 });
  });
  it('leaves square to its start side and enters square to its end side', () => {
    const [[p0, a], [, , d, p3]] = lineHalves({ x: 0, y: 0 }, R, { x: 200, y: -200 }, U);
    expect(a.y).toBe(p0.y);
    expect(a.x).toBeGreaterThan(p0.x);
    expect(d.x).toBe(p3.x);
    expect(d.y).toBeLessThan(p3.y);
  });
  it('a straight run gives a straight line through its middle', () => {
    const { d, mid } = halvesPath(lineHalves({ x: 0, y: 0 }, R, { x: 200, y: 0 }, L));
    expect(mid).toEqual({ x: 100, y: 0 });
    expect(d.startsWith('M 0 0 C')).toBe(true);
  });
});

describe('hitPath [user, 2026-12-24: lines above the cards]', () => {
  const R = { x: 1, y: 0 }, L = { x: -1, y: 0 };
  const ends = (d: string) => { const xs = [...d.matchAll(/[ML] (-?[\d.]+) (-?[\d.]+)/g)].map((m) => [Number(m[1]), Number(m[2])]); return [xs[0]!, xs[xs.length - 1]!]; };
  it('stops `trim` short of both ends, so a press on a point reaches the point', () => {
    const [a, b] = ends(hitPath(lineHalves({ x: 0, y: 0 }, R, { x: 300, y: 0 }, L), 18));
    expect(a[0]).toBeGreaterThanOrEqual(18);
    expect(a[0]).toBeLessThan(18 + 300 / 64 + 0.01);
    expect(b[0]).toBeLessThanOrEqual(300 - 18);
  });
  it('a line too short to trim keeps a band round its middle', () => {
    const d = hitPath(lineHalves({ x: 0, y: 0 }, R, { x: 20, y: 0 }, L), 18);
    expect(d.startsWith('M')).toBe(true);
  });
  it('is cut where the line passes over a card, and picked either side of it', () => {
    const h = lineHalves({ x: 0, y: 0 }, R, { x: 300, y: 0 }, L);
    const d = hitPath(h, 18, [{ x: 100, y: -20, w: 100, h: 40 }]);
    expect(d.match(/M/g)).toHaveLength(2);
    for (const [, x] of d.matchAll(/[ML] (-?[\d.]+) /g)) expect(Number(x) <= 100 || Number(x) >= 200).toBe(true);
  });
});

describe('lineBreak: where an idle entry line breaks [user, 2026-12-25]', () => {
  it('a straight 200 px line breaks 70% along, a 12 px gap centred there, running along the line', async () => {
    const { lineBreak, lineHalves } = await import('./wirePath');
    const h = lineHalves({ x: 0, y: 0 }, { x: 1, y: 0 }, { x: 200, y: 0 }, { x: -1, y: 0 });
    const b = lineBreak(h);
    expect(b.length).toBeCloseTo(200, 0);
    expect(b.point.x).toBeCloseTo(140, 0);
    expect(b.point.y).toBeCloseTo(0, 5);
    expect(b.dir.x).toBeCloseTo(1, 3);
    expect(b.dash).toMatch(/^134(\.\d+)? 12 200(\.\d+)?$/);
  });
});
