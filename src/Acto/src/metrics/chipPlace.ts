// Placement of a step's entrance chip, in flow coordinates (y grows downwards).

export const CHIP_W = 50, CHIP_H = 37, CHIP_GAP = 6, RAISE_BELOW = 60;

/** The entrance handle sits just left of the card edge; the chip clears it by CHIP_GAP. */
const HANDLE = 5;

export interface Rect { x: number; y: number; w: number; h: number }
export interface ChipPlace {
  x: number;
  y: number;
  raised: boolean;
  leader: { x: number; y1: number; y2: number } | null;
}

/** The card whose right edge is nearest in front of `card`'s entrance, overlapping its height band. */
export function frontOf(card: Rect, others: readonly Rect[]): Rect | null {
  const entranceY = card.y + card.h / 2;
  let best: Rect | null = null;
  for (const o of others) {
    if (o.x === card.x && o.y === card.y && o.w === card.w && o.h === card.h) continue;
    const right = o.x + o.w;
    if (right > card.x) continue;
    if (entranceY < o.y || entranceY > o.y + o.h) continue;
    if (best === null || right > best.x + best.w) best = o;
  }
  return best;
}

export function placeChip(card: Rect, front: Rect | null): ChipPlace {
  const entranceY = card.y + card.h / 2;
  const gap = front === null ? Infinity : card.x - (front.x + front.w);
  if (front === null || gap >= RAISE_BELOW) {
    return {
      x: card.x - (CHIP_GAP + HANDLE) - CHIP_W,
      y: entranceY - Math.floor(CHIP_H / 2),
      raised: false,
      leader: null,
    };
  }
  const x = (front.x + front.w + card.x) / 2 - CHIP_W / 2;
  const y = Math.min(card.y, front.y) - CHIP_GAP - CHIP_H;
  return { x, y, raised: true, leader: { x: x + CHIP_W / 2, y1: y + CHIP_H, y2: entranceY } };
}
