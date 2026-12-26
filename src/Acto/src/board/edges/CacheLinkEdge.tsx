import type { CSSProperties } from 'react';
import { useStore, type EdgeProps } from '@xyflow/react';
import type { LineEnds, PickInfo } from '../toFlow';
import { halvesPath, hitPath, lineHalves } from '../wirePath';
import { EdgeExtras } from './EdgeExtras';
import { HIT_TRIM, useCardBoxes, useLineEnds, zoomOf } from './lineEnds';
import { EndKnob, clearOfKnobs } from './MovingLine';

/**
 * A cache link (edge type `cacheLink`): a dotted line from a point of a workflow's circle to a point of one of its caches.
 * It leaves square out of its circle point and enters square into the cache's side, curved on its own, never by hand
 * [user, 2026-12-24]. It has no direction [user, 2026-12-24]: no head, and no mark at either end.
 */
export function CacheLinkEdge({ id, source, target, data, selected, sourceX, sourceY, targetX, targetY }: EdgeProps) {
  const { workflowId, cacheId, hue, ghost = false, ghostKey, pick } = data as {
    workflowId: string; cacheId: string; hue: string | null; ghost?: boolean; ghostKey?: string; pick?: PickInfo;
  };
  const movable = (data as { movable?: boolean }).movable === true;
  const zoom = useStore(zoomOf);
  const { start, end } = useLineEnds(source, target, data as unknown as LineEnds, { sx: sourceX, sy: sourceY, tx: targetX, ty: targetY });
  const halves = lineHalves(start.at, start.dir, end.at, end.dir);
  const { d, mid } = halvesPath(halves);
  const hit = hitPath(halves, HIT_TRIM / zoom, useCardBoxes());
  return (
    <g className={`cache-edge${hue !== null ? ' on' : ''}${selected ? ' sel' : ''}${ghost ? ' ghost' : ''}`}
      style={hue !== null ? ({ '--hue': hue } as CSSProperties) : undefined}>
      <path className="edge-hit" d={hit} />
      <path className="line-halo outer" d={d} /><path className="line-halo inner" d={d} />
      <path className="cache-line" d={d} fill="none" />
      {movable && <><EndKnob end={start} /><EndKnob end={end} /></>}
      <EdgeExtras id={id} pick={pick} self={ghostKey ? { kind: 'ghost', key: ghostKey } : { kind: 'cacheLink', workflowId, cacheId }} selected={selected} x={mid.x} y={movable ? clearOfKnobs(mid.x, mid.y - 4, [start, end], zoom) : mid.y - 4} />
    </g>
  );
}
