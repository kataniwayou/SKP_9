import type { CSSProperties } from 'react';
import type { EdgeProps } from '@xyflow/react';
import type { Point } from '../../model/geometry';
import type { LineEnds, PickInfo } from '../toFlow';
import { halvesPath, lineHalves, type Shape } from '../wirePath';
import { useCacheBend } from '../nodes/boardContext';
import { EdgeExtras } from './EdgeExtras';
import { useBendDrag } from './useBendDrag';
import { useLineEnds } from './lineEnds';

/**
 * A cache link (edge type `cacheLink`): a dashed line from a point of a workflow's circle to a point of one of its caches.
 * <p>
 * Grab it to bend it, as a wire [user, 2026-11-30]: the open hand, the grabbed spot under the cursor, the dashed natural
 * curve while dragging (a line brought back near it snaps straight), one drag one undo step, a still press still picks.
 * It leaves square out of its circle point and enters square into the cache's side. A ghost and a read-only board do
 * not bend.
 */
export function CacheLinkEdge({ id, source, target, data, selected, sourceX, sourceY, targetX, targetY }: EdgeProps) {
  const { workflowId, cacheId, hue, ghost = false, ghostKey, pick, bend = null } = data as {
    workflowId: string; cacheId: string; hue: string | null; ghost?: boolean; ghostKey?: string; pick?: PickInfo; bend?: Point | null;
  };
  const onBend = useCacheBend();
  const { start, end } = useLineEnds(source, target, data as unknown as LineEnds, { sx: sourceX, sy: sourceY, tx: targetX, ty: targetY });
  const shape: Shape = (b) => lineHalves(start.at, start.dir, end.at, end.dir, b, false);
  const { preview, live, onPointerDown, bendable } = useBendDrag(shape, bend,
    onBend && !ghost ? (b) => onBend(workflowId, cacheId, b) : null);
  const { d, mid } = halvesPath(shape(live));
  return (
    <g className={`cache-edge${selected || hue !== null ? ' on' : ''}${selected ? ' sel' : ''}${ghost ? ' ghost' : ''}${bendable ? ' bendable' : ''}${preview ? ' bending' : ''}`}
      data-bent={live ? 'true' : undefined} style={hue !== null ? ({ '--hue': hue } as CSSProperties) : undefined}>
      {preview && <path className={`wire-guide${preview.bend ? '' : ' near'}`} d={halvesPath(shape(null)).d} />}
      <path className={`edge-hit${bendable ? ' nopan' : ''}`} d={d} onPointerDown={onPointerDown} />
      <path className="cache-line" d={d} fill="none" />
      {preview
        ? <circle className="wire-grip" cx={preview.grip.x} cy={preview.grip.y} r={5} />
        : live && <circle className="wire-bent" cx={mid.x} cy={mid.y} r={2.6} />}
      <EdgeExtras id={id} pick={pick} self={ghostKey ? { kind: 'ghost', key: ghostKey } : { kind: 'cacheLink', workflowId, cacheId }} selected={selected} x={mid.x} y={mid.y - 4} />
    </g>
  );
}
