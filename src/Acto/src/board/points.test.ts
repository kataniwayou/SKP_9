import { describe, expect, it } from 'vitest';
import { Position } from '@xyflow/react';
import { CLASSIC, cardPoint, circleDir, circlePoint, circlePosition, handleId, nearestCardSide, nearestCirclePoint, pointOfHandle, sideDir, sidePosition, spread } from './points';

const near = (a: { x: number; y: number }, b: { x: number; y: number }) => {
  expect(a.x).toBeCloseTo(b.x, 9);
  expect(a.y).toBeCloseTo(b.y, 9);
};

describe('points', () => {
  it('classic points', () => {
    expect(CLASSIC).toEqual({ wire: { from: 0, to: 2 }, entry: { from: 0, to: 2 }, cache: { from: 6, to: 3 } });
  });
  it('directions', () => {
    near(circleDir(0), { x: 1, y: 0 });
    near(circleDir(3), { x: 0, y: 1 });
    near(circleDir(6), { x: -1, y: 0 });
    near(circleDir(9), { x: 0, y: -1 });
    expect([0, 1, 2, 3].map(sideDir)).toEqual([{ x: 1, y: 0 }, { x: 0, y: 1 }, { x: -1, y: 0 }, { x: 0, y: -1 }]);
  });
  it('card and circle points, and the nearest', () => {
    expect(cardPoint(200, 64, 1)).toEqual({ x: 100, y: 64 });
    expect(cardPoint(200, 64, 0)).toEqual({ x: 200, y: 32 });
    expect(nearestCardSide(200, 64, { x: 190, y: 30 })).toBe(0);
    near(circlePoint(72, 0), { x: 72, y: 36 });
    near(circlePoint(72, 9), { x: 36, y: 0 });
    for (let i = 0; i < 12; i++) expect(nearestCirclePoint(72, circlePoint(72, i))).toBe(i);
  });
  it('spread fans lines on a side, centred, in the order of their other ends', () => {
    const m = spread([
      { key: 'a', side: 3, other: { x: 300, y: 0 } },
      { key: 'b', side: 3, other: { x: 100, y: 0 } },
      { key: 'c', side: 3, other: { x: 200, y: 0 } },
      { key: 'solo', side: 0, other: { x: 0, y: 0 } },
    ]);
    expect([m.get('b'), m.get('c'), m.get('a')]).toEqual([-16, 0, 16]);
    expect(m.get('solo')).toBe(0);
  });
  it('spread orders a left or right side by y', () => {
    const m = spread([{ key: 'a', side: 2, other: { x: 0, y: 50 } }, { key: 'b', side: 2, other: { x: 0, y: 10 } }]);
    expect(m.get('b')).toBe(-8);
    expect(m.get('a')).toBe(8);
  });
  it('handle ids', () => {
    expect(handleId(11)).toBe('p11');
    expect(pointOfHandle('p3')).toBe(3);
    expect(pointOfHandle('in')).toBeNull();
    expect(pointOfHandle(null)).toBeNull();
  });
});

describe('sidePosition, circlePosition', () => {
  it('names the React Flow side of a card side and of a circle point', () => {
    expect([0, 1, 2, 3].map(sidePosition)).toEqual([Position.Right, Position.Bottom, Position.Left, Position.Top]);
    expect(Array.from({ length: 12 }, (_, i) => circlePosition(i))).toEqual([
      Position.Right, Position.Right, Position.Bottom, Position.Bottom, Position.Bottom, Position.Left,
      Position.Left, Position.Left, Position.Top, Position.Top, Position.Top, Position.Right]);
  });
});
