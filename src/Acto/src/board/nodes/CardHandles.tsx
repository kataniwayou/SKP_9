import { Handle, Position } from '@xyflow/react';
import { handleId } from '../points';

const SIDES = [Position.Right, Position.Bottom, Position.Left, Position.Top] as const;

/**
 * A card's four connection points [user, 2026-12-24], one in the middle of each side (0 right, 1 bottom, 2 left, 3 top):
 * faint until the card is hovered, full while a line uses one. All are sources; the board's Loose mode makes each a target too.
 */
export function CardHandles({ used = [] }: { used?: number[] }) {
  return (
    <>
      {SIDES.map((pos, side) => (
        <Handle key={side} id={handleId(side)} type="source" position={pos} className={`port${used.includes(side) ? ' used' : ''}`} />
      ))}
    </>
  );
}
