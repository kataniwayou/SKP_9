import type { CSSProperties } from 'react';
import { Handle, NodeToolbar, Position, type NodeProps } from '@xyflow/react';
import { conditionStyle } from '../wires';
import { CardHandles } from './CardHandles';
import { HealthDot } from '../live/HealthDot';
import { ItemToolbar, useHasToolbar } from '../ItemToolbar';
import { useKeyChipOpen } from './boardContext';
import type { Pick } from '../selection';
import type { PickInfo, StepChip } from '../toFlow';
import { PickBadge } from './PickBadge';
import { UnsavedMark } from './UnsavedMark';

const PALETTE = [1, 2, 3, 4, 5].map((c) => conditionStyle(c).colour);
export function processorColour(name: string): string {
  let h = 0;
  for (const ch of name) h = (h * 31 + ch.charCodeAt(0)) >>> 0;
  return PALETTE[h % PALETTE.length]!;
}

/**
 * A step, React Flow UI's BaseNode look in React Flow's Turbo Flow frame [user, 2026-12-24]: a gradient frame with a soft glow,
 * a header row (processor square, processor name, entry-condition pill) over a border, the step's name as the body, and the
 * processor's heart in a badge outside the upper-right corner. Key chips of the selected workflows hang under the card; a running
 * workflow reaching it draws the green ring.
 */
export function StepCard({ data, selected }: NodeProps) {
  const { stepId, name, used, ins, outs, processor, processorId, condition = 1, running = false, chips = [], ghost = false, ghostKey, failed = false, unsaved, pick, refs = false } = data as {
    stepId: string; name: string; used?: number[]; ins?: number[]; outs?: number[]; processor: string | null; processorId: string | null; condition?: number; running?: boolean; chips?: StepChip[];
    ghost?: boolean; ghostKey?: string; failed?: boolean; unsaved?: boolean; pick?: PickInfo;
    /** Schemas mode: the hidden sources its processor's reference wires leave from. */
    refs?: boolean;
  };
  const self: Pick = ghostKey ? { kind: 'ghost', key: ghostKey } : { kind: 'step', id: stepId };
  const toolbar = useHasToolbar(self);
  const openChip = useKeyChipOpen();
  const cond = conditionStyle(condition);
  const proc = processorColour(processor ?? '');
  return (
    <div className={`node${selected ? ' sel' : ''}${running ? ' running' : ''}${failed ? ' failed' : ''}${ghost ? ' ghost' : ''}`} style={{ '--proc': proc } as CSSProperties}>
      <PickBadge pick={pick} />
      <UnsavedMark on={unsaved} />
      {selected && pick?.solo && toolbar && (
        <NodeToolbar isVisible position={Position.Top} offset={10}><ItemToolbar pick={self} /></NodeToolbar>
      )}
      <CardHandles used={used} ins={ghost ? [] : ins} outs={ghost ? [] : outs} name={name} />
      {refs && (['I', 'O', 'C'] as const).map((l, i) => (
        <Handle key={l} id={`ref-${l}`} type="source" position={Position.Bottom} isConnectable={false} className="ref-handle hidden" style={{ left: `${30 + 20 * i}%` }} />
      ))}
      <div className="bn-header">
        <span className="ico" style={{ background: proc }}>{(processor ?? '?').charAt(0).toUpperCase()}</span>
        <span className="sp2">{processor ?? 'no processor'}</span>
        <span className="cond-pill" style={{ background: cond.colour }} title={cond.name}>{cond.letter}</span>
      </div>
      {/* the card's heart, its processor's health, in a round badge outside the upper-right corner [user, 2026-12-24, Turbo Flow look] */}
      {!ghost && <span className="heart-badge"><span className="heart-in"><HealthDot processorId={processorId} /></span></span>}
      <div className="bn-body"><span className="sn">{name}</span></div>
      {ghost && <span className="ghost-tag">deleted · ghost</span>}
      {chips.length > 0 && (
        <div className="key-chips">
          {chips.map((c, i) => (openChip && !ghost
            ? <button key={`${i}:${c.text}`} type="button" className="key-chip link nodrag nopan" style={{ borderColor: c.hue }}
                title={`${c.text} · open this assignment`} aria-label={`Open assignment ${c.text}`}
                onPointerDown={(e) => e.stopPropagation()} onMouseDown={(e) => e.stopPropagation()}
                onClick={(e) => { e.stopPropagation(); openChip(stepId, c.workflowId); }}><span className="kt">{c.text}</span></button>
            : <span key={`${i}:${c.text}`} className="key-chip" style={{ borderColor: c.hue }} title={c.text}>{c.text}</span>))}
        </div>
      )}
    </div>
  );
}
