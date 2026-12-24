import type { CSSProperties } from 'react';
import { useStore, type EdgeProps } from '@xyflow/react';
import type { EntryIdle, LineEnds, PickInfo } from '../toFlow';
import { EdgeExtras } from './EdgeExtras';
import { HIT_TRIM, useCardBoxes, useLineEnds, zoomOf } from './lineEnds';
import { halvesPath, hitPath, lineHalves } from '../wirePath';

/**
 * An entry arrow (edge type `entry`): solid ink from a point of the workflow's circle to a point of an entry step; its workflow's hue while that workflow is selected;
 * picked, it keeps that colour and wears the neutral halo [user, 2026-12-24: never the accent, which read as an entry condition].
 * An arrow that never fires [user, 2026-11-25] is faded and says why beside its middle: `⏱ not scheduled` (no
 * cron) or the step card's pink N square and `frozen` (the step is Never). It never moves, whatever its workflow does. An arrow
 * that does fire shows no cron on the board [user, 2026-11-30: "remove the cron labels on canvas"]: its Link tab and the
 * workflow's Schedules section show it.
 * <p>
 * The curve is every line's one rule (square out of the circle, square into the step's side), curved on its own, never by hand,
 * with no arrowhead [user, 2026-12-24]: the circle's mark at its point shows the way it runs.
 */
export function EntryEdge({ id, source, target, data, selected, sourceX, sourceY, targetX, targetY }: EdgeProps) {
  const { workflowId, stepId, hue, running = false, idle = null, ghost = false, ghostKey, pick } = data as {
    workflowId: string; stepId: string; hue: string | null; running?: boolean; idle?: EntryIdle; ghost?: boolean; ghostKey?: string; pick?: PickInfo;
  };
  const { start, end } = useLineEnds(source, target, data as unknown as LineEnds, { sx: sourceX, sy: sourceY, tx: targetX, ty: targetY });
  const halves = lineHalves(start.at, start.dir, end.at, end.dir);
  const { d, mid } = halvesPath(halves);
  const hit = hitPath(halves, HIT_TRIM / useStore(zoomOf), useCardBoxes());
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
    <g className={`entry-edge${hue !== null ? ' on' : ''}${selected ? ' sel' : ''}${idle ? ` idle ${idle}` : ''}${ghost ? ' ghost' : ''}`} data-idle={idle ?? undefined}
      style={hue !== null ? ({ '--hue': hue } as CSSProperties) : undefined}>
      <path className="edge-hit" d={hit} />
      <path className="line-halo outer" d={d} /><path className="line-halo inner" d={d} />
      <path className={`entry-line${running ? ' running' : ''}`} d={d} fill="none" />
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
