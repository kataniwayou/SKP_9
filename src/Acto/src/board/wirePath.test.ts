import { describe, expect, it } from 'vitest';
import { lineHalves, linePath, pointAlong } from './wirePath';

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
    const { d, mid } = linePath({ x: 0, y: 0 }, R, { x: 200, y: 0 }, L);
    expect(mid).toEqual({ x: 100, y: 0 });
    expect(d.startsWith('M 0 0 C')).toBe(true);
  });
});
