import type { CSSProperties } from 'react';
import type { EdgeProps } from '@xyflow/react';
import type { Point } from '../../model/geometry';
import type { EntryIdle, LineEnds, PickInfo } from '../toFlow';
import { EdgeExtras } from './EdgeExtras';
import { headPath, useLineEnds } from './lineEnds';
import { halvesPath, lineHalves, type Shape } from '../wirePath';
import { useEntryBend } from '../nodes/boardContext';
import { useBendDrag } from './useBendDrag';

/**
 * An entry arrow (edge type `entry`): solid ink from a point of the workflow's circle to a point of an entry step; accent while its workflow is selected or it is picked.
 * An arrow that never fires [user, 2026-11-25] is faded with a hollow head and says why beside its middle: `⏱ not scheduled` (no
 * cron) or the step card's pink N square and `frozen` (the step is Never). It never moves, whatever its workflow does. An arrow
 * that does fire shows no cron on the board [user, 2026-11-30: "remove the cron labels on canvas"]: its Link tab and the
 * workflow's Schedules section show it.
 * <p>
 * Grab it to bend it, as a wire or a cache line [user, 2026-12-23: "the not scheduled wire not response to drag"]: the
 * open hand, the grabbed spot under the cursor, the dashed natural curve while dragging (snaps straight near it), one drag
 * one undo step, a still press still picks. The curve is every line's one rule (square out of the circle, square into the
 * step's side), its head pointing straight in. A ghost does not bend.
 */
export function EntryEdge({ id, source, target, data, selected, sourceX, sourceY, targetX, targetY }: EdgeProps) {
  const { workflowId, stepId, hue, running = false, idle = null, ghost = false, ghostKey, pick, bend = null } = data as {
    workflowId: string; stepId: string; hue: string | null; running?: boolean; idle?: EntryIdle; ghost?: boolean; ghostKey?: string; pick?: PickInfo; bend?: Point | null;
  };
  const onBend = useEntryBend();
  const { start, end } = useLineEnds(source, target, data as unknown as LineEnds, { sx: sourceX, sy: sourceY, tx: targetX, ty: targetY });
  const shape: Shape = (b) => lineHalves(start.at, start.dir, end.at, end.dir, b, true);
  const { preview, live, onPointerDown, bendable } = useBendDrag(shape, bend,
    onBend && !ghost ? (b) => onBend(workflowId, stepId, b) : null);
  const { d, mid } = halvesPath(shape(live));
  const mx = mid.x, my = mid.y;
  const label = idle === 'frozen' ? 'frozen' : idle === 'unscheduled' ? '⏱ not scheduled' : null;
  // beside the midpoint, on the side the curve leaves empty (below-left of a descending arrow, below-right of a rising one)
  const descending = end.at.y >= start.at.y;
  const lx = descending ? mx - 10 : mx + 10;
  const ly = my + 16;
  // frozen: the step card's N square [user, 2026-11-25] (18 px, Never's pink, the letter in white), then "frozen". The label is mono,
  // so its width is known without measuring: 6 characters at 0.6 em of 10 px.
  const SQ = 18, GAP = 4, FROZEN_W = 36;
  const sqX = descending ? lx - FROZEN_W - GAP - SQ : lx;
  return (
    <g className={`entry-edge${selected || hue !== null ? ' on' : ''}${selected ? ' sel' : ''}${idle ? ` idle ${idle}` : ''}${ghost ? ' ghost' : ''}${bendable ? ' bendable' : ''}${preview ? ' bending' : ''}`} data-idle={idle ?? undefined}
      data-bent={live ? 'true' : undefined}
      style={hue !== null ? ({ '--hue': hue } as CSSProperties) : undefined}>
      {preview && <path className={`wire-guide${preview.bend ? '' : ' near'}`} d={halvesPath(shape(null)).d} />}
      <path className={`edge-hit${bendable ? ' nopan' : ''}`} d={d} onPointerDown={onPointerDown} />
      <path className={`entry-line${running ? ' running' : ''}`} d={d} fill="none" />
      <path className={`entry-head${idle ? ' hollow' : ''}`} d={headPath(end)} />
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
