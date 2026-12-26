import { Handle, NodeToolbar, Position, type NodeProps } from '@xyflow/react';
import type { LiveStatus } from '../../api/liveStatus';
import { CIRCLE_D, CIRCLE_X } from '../geometry';
import { CIRCLE_GAP, circlePoint, circlePosition, handleId } from '../points';
import { ItemToolbar, useHasToolbar } from '../ItemToolbar';
import type { Pick } from '../selection';
import type { PickInfo } from '../toFlow';
import { useCanLand } from '../edges/MovingLine';
import { PickBadge } from './PickBadge';
import { PointRing } from './CardHandles';
import { RunRing } from './RunRing';
import { UnsavedMark } from './UnsavedMark';

/** A point's size, as on a card (board.css): 5 px [user, 2026-12-24: "the circles are very big, make them much smaller"]. */
const HANDLE = 5;
/** How far inside the circle's edge a point's mark's middle sits: right beside its point [user, 2026-12-24]. */
const MARK_IN = 8;
const TONE: Record<LiveStatus, 'on' | 'off' | 'wait'> = { running: 'on', stopped: 'off', checking: 'wait', unknown: 'wait' };
const LABEL: Record<LiveStatus, string> = { running: 'running', stopped: 'stopped', checking: 'checking…', unknown: 'checking…' };
const R = CIRCLE_D / 2;

/**
 * A workflow [user, 2026-12-25, mock P8RwnWsNsE8VprAK3bEpTU]: a 120 px circle with its icon, name and run state inside,
 * centred, so a name can't be read as a neighbour's. Stopped is slate with a ■ and "stopped"; running is a ▶ and "running"
 * inside a slowly turning dashed ring, green on dev and pink on prod (--ring-run). A long name is cut with "…"; its tooltip
 * holds it whole. Lines leave from any of
 * its twelve points (0 at the right, then every 30° clockwise): entry arrows to steps, dotted lines to caches. A point no
 * line uses hides until the circle is hovered or a line is being drawn. A problem badge counts the last dry run's
 * problems; a failure outline marks a Save BaseAPI refused on it.
 */
export function CircleNode({ id, data, selected }: NodeProps) {
  const { workflowId, name, status, hue, problems = 0, ghost = false, ghostKey, failed = false, unsaved, pick, used = [], outs = [] } = data as {
    workflowId: string; name: string; status: LiveStatus; hue: string | null; problems?: number; ghost?: boolean; ghostKey?: string; failed?: boolean; unsaved?: boolean; pick?: PickInfo;
    used?: number[]; outs?: number[];
  };
  const tone = TONE[status];
  const run = status === 'running';
  const on = selected || hue !== null;
  const self: Pick = ghostKey ? { kind: 'ghost', key: ghostKey } : { kind: 'workflow', id: workflowId };
  const toolbar = useHasToolbar(self);
  const canLand = useCanLand();
  return (
    <div className={`tri ${run ? 'running' : 'stopped'}${on ? ' sel' : ''}${failed ? ' failed' : ''}${ghost ? ' ghost' : ''}`} data-workflow={workflowId}>
      <PickBadge pick={pick} />
      <UnsavedMark on={unsaved} />
      {problems > 0 && <span className="tri-problems" title={`${problems} problem${problems === 1 ? '' : 's'} in the last dry run`}>{problems}</span>}
      {selected && pick?.solo && toolbar && (
        <NodeToolbar isVisible position={Position.Top} offset={10}><ItemToolbar pick={self} /></NodeToolbar>
      )}
      <svg className="tri-shape" width={CIRCLE_D} height={CIRCLE_D} viewBox={`0 0 ${CIRCLE_D} ${CIRCLE_D}`} aria-hidden="true" style={{ marginLeft: CIRCLE_X }}>
        {on && <circle className="tri-halo" cx={R} cy={R} r={R + 1} style={hue !== null && !selected ? { fill: `color-mix(in srgb, ${hue} 16%, transparent)` } : undefined} />}
        <circle className="tri-body" cx={R} cy={R} r={R - 4} />
        {/* running: a dashed ring that turns slowly [user, 2026-12-25: "I want the dashed spinner when running state"]; it speeds up on a start and slows to rest on a stop */}
        <RunRing id={workflowId} status={status} c={R} r={R - 1} />
        {run
          ? <path className="tri-play" d={`M${R - 4} ${R - 30} l10 7 l-10 7z`} />
          : <rect className="tri-stop" x={R - 5} y={R - 28} width={10} height={10} rx={2} />}
      </svg>
      {/* twelve points round the circle, touching its ring (CIRCLE_GAP), where its lines end */}
      {Array.from({ length: 12 }, (_, i) => {
        const at = circlePoint(CIRCLE_D + 2 * CIRCLE_GAP, i);
        return (
          <Handle key={i} id={handleId(i)} type="source" position={circlePosition(i)} className={`port${used.includes(i) ? ' used' : ''}${canLand(id, i)}`}
            style={{ left: CIRCLE_X + at.x - CIRCLE_GAP - HANDLE / 2, top: at.y - CIRCLE_GAP - HANDLE / 2, right: 'auto', bottom: 'auto', transform: 'none' }}>
            <PointRing />
          </Handle>
        );
      })}
      {/* an entry arrow's point: a chevron just inside the circle, pointing out [user, 2026-12-24]; a cache line's point has none */}
      {!ghost && outs.map((i) => {
        const at = circlePoint(CIRCLE_D - 2 * MARK_IN, i);
        return (
          <svg key={`out${i}`} className="pt-mark out" data-role="out" width={10} height={10} viewBox="0 0 10 10" aria-hidden="true"
            style={{ left: CIRCLE_X + MARK_IN + at.x - 5, top: MARK_IN + at.y - 5, transform: `rotate(${i * 30}deg)` }}>
            <path className="pt-halo" d="M3 1.5 L7 5 L3 8.5" />
            <path d="M3 1.5 L7 5 L3 8.5" />
          </svg>
        );
      })}
      <div className="tri-in" style={{ left: CIRCLE_X, width: CIRCLE_D, height: CIRCLE_D }}>
        <div className="tri-nm" title={name}>{name}</div>
        <div className={`tri-st ${tone}`} data-status={status}>{LABEL[status]}</div>
      </div>
      {ghost && <div className="ghost-tag">deleted · ghost</div>}
    </div>
  );
}
