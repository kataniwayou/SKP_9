import type { CSSProperties } from 'react';
import type { EdgeProps } from '@xyflow/react';
import type { Point } from '../../model/geometry';
import type { PickInfo } from '../toFlow';
import { cachePath, cacheShape } from '../wirePath';
import { useCacheBend } from '../nodes/boardContext';
import { EdgeExtras } from './EdgeExtras';
import { useBendDrag } from './useBendDrag';
import { sideVector } from '../turn';

/**
 * A cache link (edge type `cacheLink`): a dashed line from a triangle's back to one of its caches.
 * <p>
 * Grab it to bend it, as a wire [user, 2026-11-30]: the open hand, the grabbed spot under the cursor, the dashed natural
 * curve while dragging (a line brought back near it snaps straight), one drag one undo step, a still press still picks.
 * It always leaves the triangle's back leftward and always enters the cache from above. A ghost and a read-only board
 * do not bend.
 */
export function CacheLinkEdge({ id, data, selected, sourceX, sourceY, targetX, targetY, sourcePosition, targetPosition }: EdgeProps) {
  const { workflowId, cacheId, hue, ghost = false, ghostKey, pick, bend = null } = data as {
    workflowId: string; cacheId: string; hue: string | null; ghost?: boolean; ghostKey?: string; pick?: PickInfo; bend?: Point | null;
  };
  const onBend = useCacheBend();
  const back = { x: sourceX, y: sourceY }, top = { x: targetX, y: targetY };
  const sides = { from: sideVector(sourcePosition), to: sideVector(targetPosition) };
  const { preview, live, onPointerDown, bendable } = useBendDrag(cacheShape(back, top, sides), bend,
    onBend && !ghost ? (b) => onBend(workflowId, cacheId, b) : null);
  const { d, mid } = cachePath(back, top, live, sides);
  return (
    <g className={`cache-edge${selected || hue !== null ? ' on' : ''}${ghost ? ' ghost' : ''}${bendable ? ' bendable' : ''}${preview ? ' bending' : ''}`}
      data-bent={live ? 'true' : undefined} style={hue !== null ? ({ '--hue': hue } as CSSProperties) : undefined}>
      {preview && <path className={`wire-guide${preview.bend ? '' : ' near'}`} d={cachePath(back, top, null, sides).d} />}
      <path className={`edge-hit${bendable ? ' nopan' : ''}`} d={d} onPointerDown={onPointerDown} />
      <path className="cache-line" d={d} fill="none" />
      {preview
        ? <circle className="wire-grip" cx={preview.grip.x} cy={preview.grip.y} r={5} />
        : live && <circle className="wire-bent" cx={mid.x} cy={mid.y} r={2.6} />}
      <EdgeExtras id={id} pick={pick} self={ghostKey ? { kind: 'ghost', key: ghostKey } : { kind: 'cacheLink', workflowId, cacheId }} selected={selected} x={mid.x} y={mid.y - 4} />
    </g>
  );
}
