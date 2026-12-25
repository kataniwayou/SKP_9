import type { CSSProperties } from 'react';
import { useStore, type EdgeProps } from '@xyflow/react';
import type { EntryIdle, LineEnds, PickInfo } from '../toFlow';
import { EdgeExtras } from './EdgeExtras';
import { HIT_TRIM, useCardBoxes, useLineEnds, zoomOf } from './lineEnds';
import { halvesPath, hitPath, lineBreak, lineHalves } from '../wirePath';

/**
 * An entry arrow (edge type `entry`): solid ink from a point of the workflow's circle to a point of an entry step; its workflow's hue while that workflow is selected;
 * picked, it keeps that colour and wears the neutral halo [user, 2026-12-24: never the accent, which read as an entry condition].
 * An arrow that never fires [user, 2026-11-25] is faded and BROKEN near its step, with two cut marks in the gap: grey when it has no
 * cron (unscheduled), Never's pink when the step is Never (frozen); no label, no hover text [user, 2026-12-25: labels beside
 * the middle read as another line's when several entry lines leave one circle; option B of
 * https://claude.ai/artifact/PYqqnuqFqhnF6W4FG37oiu without its hover]. It never moves, whatever its workflow does. An arrow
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
  // the break: a 12 px gap 70% along the line, two slanted cut marks across it (ghosts keep their own dashes, unbroken)
  const cut = idle && !ghost ? lineBreak(halves) : null;
  const marks = cut ? cutMarks(cut.point, cut.dir) : null;
  return (
    <g className={`entry-edge${hue !== null ? ' on' : ''}${selected ? ' sel' : ''}${idle ? ` idle ${idle}` : ''}${ghost ? ' ghost' : ''}`} data-idle={idle ?? undefined}
      style={hue !== null ? ({ '--hue': hue } as CSSProperties) : undefined}>
      <path className="edge-hit" d={hit} />
      <path className="line-halo outer" d={d} /><path className="line-halo inner" d={d} />
      <path className={`entry-line${running ? ' running' : ''}`} d={d} fill="none" style={cut ? { strokeDasharray: cut.dash } : undefined} />
      {marks && <path className={`entry-cut ${idle}`} d={marks} />}
      <EdgeExtras id={id} pick={pick} self={ghostKey ? { kind: 'ghost', key: ghostKey } : { kind: 'entry', workflowId, stepId }} selected={selected} x={mx} y={my - 4} />
    </g>
  );
}

/** Two short slanted strokes across the gap at `p`, 3 px either side of it, leaning 30 degrees off square to the line. */
function cutMarks(p: { x: number; y: number }, u: { x: number; y: number }): string {
  const nx = -u.y, ny = u.x;
  const vx = nx + u.x * 0.55, vy = ny + u.y * 0.55, vl = Math.hypot(vx, vy) || 1, L = 5 / vl;
  const r = (v: number) => Math.round(v * 100) / 100;
  return [-3, 3].map((o) => {
    const cx = p.x + u.x * o, cy = p.y + u.y * o;
    return `M ${r(cx - vx * L)} ${r(cy - vy * L)} L ${r(cx + vx * L)} ${r(cy + vy * L)}`;
  }).join(' ');
}
