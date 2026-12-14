import { describe, expect, it } from 'vitest';
import { STEP_H, STEP_W } from '../board/geometry';
import { CHIP_H, CHIP_W, frontOf, placeChip, type Rect } from './chipPlace';

const card = (x: number, y: number): Rect => ({ x, y, w: STEP_W, h: STEP_H });

describe('placeChip', () => {
  it('sits beside the entrance when nothing is in front', () => {
    const c = card(500, 100);
    expect(placeChip(c, null)).toEqual({ x: 500 - 11 - 50, y: 146 - 18, raised: false, leader: null });
  });

  it('is not raised at a gap of exactly 60', () => {
    const c = card(500, 100);
    const front = card(500 - 60 - STEP_W, 100);
    expect(placeChip(c, front).raised).toBe(false);
  });

  it('is raised at a gap of 59, centred on the gap above the cards', () => {
    const c = card(500, 100);
    const front = card(500 - 59 - STEP_W, 100);
    const p = placeChip(c, front);
    expect(p.raised).toBe(true);
    expect(p.x).toBe((front.x + front.w + c.x) / 2 - CHIP_W / 2);
    expect(p.y).toBe(100 - 6 - CHIP_H);
    expect(p.leader).toEqual({ x: p.x + CHIP_W / 2, y1: p.y + CHIP_H, y2: 146 });
  });

  it('uses the higher card when heights differ', () => {
    const c = card(500, 100);
    const front = card(500 - 20 - STEP_W, 60);
    expect(placeChip(c, front).y).toBe(60 - 6 - CHIP_H);
    const low = card(500 - 20 - STEP_W, 130);
    expect(placeChip(c, low).y).toBe(100 - 6 - CHIP_H);
  });
});

describe('frontOf', () => {
  const c = card(500, 100);
  it('picks the nearest card in front overlapping the entrance height', () => {
    const far = card(0, 100);
    const near = card(200, 120);
    expect(frontOf(c, [far, near, c])).toBe(near);
  });
  it('ignores cards whose band misses the entrance height', () => {
    expect(frontOf(c, [card(200, 300), card(200, -100)])).toBeNull();
  });
  it('ignores cards whose right edge is past the entrance', () => {
    expect(frontOf(c, [card(400, 100)])).toBeNull();
  });
  it('ignores a rect identical to the card', () => {
    expect(frontOf(c, [{ ...c }])).toBeNull();
  });
});
