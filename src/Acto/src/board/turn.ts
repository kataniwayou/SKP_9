import { Position } from '@xyflow/react';
import { TRI_SHAPE_H, TRI_SHAPE_W } from './geometry';

/**
 * A card's turn on the board [user, 2026-12-23, mock option A, 90° only]: a quarter turn clockwise per press. What turns
 * is where its lines attach (a step's in and out, a triangle's tip and back, a cache's entry); the words stay upright.
 */
export type Turn = 0 | 90 | 180 | 270;

/** A stored value as a turn: anything else (null, junk, 45) is 0. */
export function turnOf(v: unknown): Turn {
  return v === 90 || v === 180 || v === 270 ? v : 0;
}

/** The next quarter turn clockwise (270 comes back to 0). */
export const nextTurn = (t: Turn | undefined): Turn => turnOf(((t ?? 0) + 90) % 360);

const CLOCKWISE = [Position.Right, Position.Bottom, Position.Left, Position.Top] as const;

/** The side `base` ends on after the turn: Right turned 90 is Bottom, Left turned 90 is Top. */
export function turnSide(base: Position, t: Turn | undefined): Position {
  return CLOCKWISE[(CLOCKWISE.indexOf(base as (typeof CLOCKWISE)[number]) + (t ?? 0) / 90) % 4]!;
}

/** The outward unit vector of a side (screen axes: y grows down). */
export function sideVector(p: Position): { x: number; y: number } {
  switch (p) {
    case Position.Right: return { x: 1, y: 0 };
    case Position.Bottom: return { x: 0, y: 1 };
    case Position.Left: return { x: -1, y: 0 };
    default: return { x: 0, y: -1 };
  }
}

/** The triangle turns about its shape's centre; its tip and back are half the shape's width from it. */
export function triangleEnds(t: Turn | undefined) {
  const tip = turnSide(Position.Right, t), v = sideVector(tip), c = { x: TRI_SHAPE_W / 2, y: TRI_SHAPE_H / 2 }, r = TRI_SHAPE_W / 2;
  return { tip, back: turnSide(Position.Left, t), tipAt: { x: c.x + v.x * r, y: c.y + v.y * r }, backAt: { x: c.x - v.x * r, y: c.y - v.y * r } };
}
