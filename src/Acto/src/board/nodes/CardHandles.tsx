import { Handle, useNodeId } from '@xyflow/react';
import { inputPointRefusal } from '../../design/roles';
import { handleId, sidePosition } from '../points';
import { useCanLand } from '../edges/MovingLine';
import { usePointRefuse } from './boardContext';

/** A point's role mark [user, 2026-12-24]: a chevron just inside the card, pointing out of an output point, into an input point. */
export function PointMark({ role, side }: { role: 'in' | 'out'; side: number }) {
  return (
    <svg className={`pt-mark s${side} ${role}`} width={10} height={10} viewBox="0 0 10 10" aria-hidden="true" data-role={role}>
      <path className="pt-halo" d="M3 1.5 L7 5 L3 8.5" />
      <path d="M3 1.5 L7 5 L3 8.5" />
    </svg>
  );
}

/** A point's ring, an SVG circle [user, 2026-12-25: "the ring isn't a perfect circle when hovering"]: a CSS border on a 6-8 px
 *  box at a fractional board position renders flat-sided or oval; a vector circle stays round. Sized and coloured in board.css. */
export function PointRing() {
  return <svg className="pt-ring" aria-hidden="true"><circle /></svg>;
}

/**
 * A card's four connection points [user, 2026-12-24], one in the middle of each side (0 right, 1 bottom, 2 left, 3 top):
 * hidden until the card is hovered, shown while a line uses one. All are sources; the board's Loose mode makes each a target
 * too. A step point a line enters is an input, one a line leaves an output (design/roles): each shows its mark, and a drag
 * cannot start from an input point (the board says why). `name` is the step's, for that refusal.
 */
export function CardHandles({ used = [], ins = [], outs = [], name = '' }: { used?: number[]; ins?: number[]; outs?: number[]; name?: string }) {
  const refuse = usePointRefuse();
  const canLand = useCanLand();
  const node = useNodeId() ?? '';
  return (
    <>
      {[0, 1, 2, 3].map((side) => {
        const input = ins.includes(side);
        return (
          <Handle key={side} id={handleId(side)} type="source" position={sidePosition(side)} className={`port${used.includes(side) ? ' used' : ''}${input ? ' nodrag input' : ''}${canLand(node, side)}`}
            isConnectableStart={!input}
            // capture: React Flow's own press handler on the point must not swallow it; nodrag: the press must not drag the card
            onPointerDownCapture={input && refuse ? () => refuse(inputPointRefusal(name, side)) : undefined}>
            <PointRing />
          </Handle>
        );
      })}
      {ins.map((side) => <PointMark key={`in${side}`} role="in" side={side} />)}
      {outs.map((side) => <PointMark key={`out${side}`} role="out" side={side} />)}
    </>
  );
}
