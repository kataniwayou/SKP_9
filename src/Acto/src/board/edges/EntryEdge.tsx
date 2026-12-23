import type { CSSProperties } from 'react';
import type { EdgeProps } from '@xyflow/react';
import type { Point } from '../../model/geometry';
import type { EntryIdle, PickInfo } from '../toFlow';
import { EdgeExtras } from './EdgeExtras';
import { sideVector } from '../turn';
import { cachePath, cacheShape } from '../wirePath';
import { useEntryBend } from '../nodes/boardContext';
import { useBendDrag } from './useBendDrag';

/**
 * An entry arrow (edge type `entry`): solid ink from a triangle's tip to an entry step; accent while its workflow is selected or it is picked.
 * An arrow that never fires [user, 2026-11-25] is faded with a hollow head and says why beside its middle: `⏱ not scheduled` (no
 * cron) or the step card's pink N square and `frozen` (the step is Never). It never moves, whatever its workflow does. An arrow
 * that does fire shows no cron on the board [user, 2026-11-30: "remove the cron labels on canvas"]: its Link tab and the
 * workflow's Schedules section show it.
 * <p>
 * Grab it to bend it, as a wire or a cache line [user, 2026-12-23: "the not scheduled wire not response to drag"]: the
 * open hand, the grabbed spot under the cursor, the dashed natural curve while dragging (snaps straight near it), one drag
 * one undo step, a still press still picks. Unbent it is React Flow's bezier, as it always was. A ghost does not bend.
 */
export function EntryEdge({ id, data, selected, sourceX, sourceY, targetX, targetY, sourcePosition, targetPosition }: EdgeProps) {
  const { workflowId, stepId, hue, running = false, idle = null, ghost = false, ghostKey, pick, bend = null } = data as {
    workflowId: string; stepId: string; hue: string | null; running?: boolean; idle?: EntryIdle; ghost?: boolean; ghostKey?: string; pick?: PickInfo; bend?: Point | null;
  };
  const onBend = useEntryBend();
  const tv = sideVector(targetPosition);
  // the head sits 2 px out of the step's side; the curve is React Flow's bezier (the cache line's shape), square to both sides
  const tip = { x: sourceX, y: sourceY }, end = { x: targetX + tv.x * 2, y: targetY + tv.y * 2 };
  const sides = { from: sideVector(sourcePosition), to: tv };
  const { preview, live, onPointerDown, bendable } = useBendDrag(cacheShape(tip, end, sides), bend,
    onBend && !ghost ? (b) => onBend(workflowId, stepId, b) : null);
  const { d, mid } = cachePath(tip, end, live, sides);
  const mx = mid.x, my = mid.y;
  const marker = `arrow-${id}`;
  const label = idle === 'frozen' ? 'frozen' : idle === 'unscheduled' ? '⏱ not scheduled' : null;
  // beside the midpoint, on the side the curve leaves empty (below-left of a descending arrow, below-right of a rising one)
  const descending = targetY >= sourceY;
  const lx = descending ? mx - 10 : mx + 10;
  const ly = my + 16;
  // frozen: the step card's N square [user, 2026-11-25] (18 px, Never's pink, the letter in white), then "frozen". The label is mono,
  // so its width is known without measuring: 6 characters at 0.6 em of 10 px.
  const SQ = 18, GAP = 4, FROZEN_W = 36;
  const sqX = descending ? lx - FROZEN_W - GAP - SQ : lx;
  return (
    <g className={`entry-edge${selected || hue !== null ? ' on' : ''}${idle ? ` idle ${idle}` : ''}${ghost ? ' ghost' : ''}${bendable ? ' bendable' : ''}${preview ? ' bending' : ''}`} data-idle={idle ?? undefined}
      data-bent={live ? 'true' : undefined}
      style={hue !== null ? ({ '--hue': hue } as CSSProperties) : undefined}>
      <defs>
        <marker id={marker} viewBox="0 0 10 10" refX="9" refY="5" markerWidth="8" markerHeight="8" markerUnits="userSpaceOnUse" orient="auto">
          {/* the hollow head is inset a unit so its outline is not clipped by the marker box */}
          <path className={`entry-head${idle ? ' hollow' : ''}`} d={idle ? 'M 1 1 L 9 5 L 1 9 z' : 'M 0 0 L 10 5 L 0 10 z'} />
        </marker>
      </defs>
      {preview && <path className={`wire-guide${preview.bend ? '' : ' near'}`} d={cachePath(tip, end, null, sides).d} />}
      <path className={`edge-hit${bendable ? ' nopan' : ''}`} d={d} onPointerDown={onPointerDown} />
      <path className={`entry-line${running ? ' running' : ''}`} d={d} fill="none" markerEnd={`url(#${marker})`} />
      {preview
        ? <circle className="wire-grip" cx={preview.grip.x} cy={preview.grip.y} r={5} />
        : live && <circle className="wire-bent" cx={mx} cy={my} r={2.6} />}
      {/* below the picked-state toolbar and multi-pick badge */}
      {idle === 'frozen' && (
        <g className="entry-never-sq">
          <rect x={sqX} y={ly - 12.5} width={SQ} height={SQ} rx={4} />
          <text x={sqX + SQ / 2} y={ly} textAnchor="middle">N</text>
        </g>
      )}
      {label && (
        <text className={`entry-cron${idle ? ` idle ${idle}` : ''}`} x={idle === 'frozen' && !descending ? lx + SQ + GAP : lx} y={ly} textAnchor={descending ? 'end' : 'start'}>
          {label}
        </text>
      )}
      <EdgeExtras id={id} pick={pick} self={ghostKey ? { kind: 'ghost', key: ghostKey } : { kind: 'entry', workflowId, stepId }} selected={selected} x={mx} y={my - 4} />
    </g>
  );
}
