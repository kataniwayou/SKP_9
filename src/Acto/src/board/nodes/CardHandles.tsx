import { Handle } from '@xyflow/react';
import { handleId, sidePosition } from '../points';

/**
 * A card's four connection points [user, 2026-12-24], one in the middle of each side (0 right, 1 bottom, 2 left, 3 top):
 * faint until the card is hovered, full while a line uses one. All are sources; the board's Loose mode makes each a target too.
 */
export function CardHandles({ used = [] }: { used?: number[] }) {
  return (
    <>
      {[0, 1, 2, 3].map((side) => (
        <Handle key={side} id={handleId(side)} type="source" position={sidePosition(side)} className={`port${used.includes(side) ? ' used' : ''}`} />
      ))}
    </>
  );
}
