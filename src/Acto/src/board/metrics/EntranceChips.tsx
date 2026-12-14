import { Fragment, useMemo, type KeyboardEvent, type MouseEvent, type PointerEvent } from 'react';
import { useStore, type Node } from '@xyflow/react';
import { chipTones, type ChipTone, type Readings } from '../../metrics/derive';
import { chipNumber, rate } from '../../metrics/format';
import { frontOf, placeChip, type ChipPlace, type Rect } from '../../metrics/chipPlace';
import type { MetricsState, ProcessorMetrics } from '../../metrics/useMetrics';
import type { Id } from '../../model/graph';
import { STEP_H, STEP_W } from '../geometry';
import './chip.css';

export interface EntranceChipsProps {
  metrics: MetricsState;
  /** Step id → processor id of the steps with a chip (chipStepsOf): only these steps' cards get one. */
  steps: ReadonlyMap<Id, Id>;
  /** A click on a chip: opens its step's Processor › Metrics. Absent, the chip does not take the pointer. */
  onOpen?: (stepId: Id) => void;
}

/** What the chip says and in which tones (spec §5.3, §5.4, §7). */
export function chipFace(p: ProcessorMetrics | undefined): { waiting: string; handled: string; tones: { waiting: ChipTone; handled: ChipTone } } {
  const r: Readings | null = p?.readings ?? null;
  if (!p || p.state === 'nodata' || r === null) return { waiting: '–', handled: '–', tones: { waiting: 'grey', handled: 'grey' } };
  const arrow = r.waiting > 0 ? (r.waitingTrend > 0 ? ' ↑' : r.waitingTrend < 0 ? ' ↓' : '') : '';
  return {
    waiting: `${chipNumber(r.waiting)}${arrow}`,
    handled: rate(r.handled, true),
    tones: p.state === 'live' ? chipTones(r) : { waiting: 'grey', handled: 'grey' },
  };
}

/** The link chip's accessible name: the step's name, then what the chip shows, in words (the arrow read as rising / falling). */
export function chipLabel(name: string, p: ProcessorMetrics | undefined): string {
  const r = p?.readings ?? null;
  if (!p || p.state === 'nodata' || r === null) return `${name}: no readings. Open Metrics`;
  const trend = r.waiting > 0 ? (r.waitingTrend > 0 ? ', rising' : r.waitingTrend < 0 ? ', falling' : '') : '';
  const stale = p.state === 'live' ? '' : ', not current';
  return `${name}: ${chipNumber(r.waiting)} waiting${trend}; ${rate(r.handled, true)} handled${stale}. Open Metrics`;
}

const boxOf =(n: Node, w: number, h: number): Rect =>
  ({ x: n.position.x, y: n.position.y, w: n.measured?.width ?? n.width ?? w, h: n.measured?.height ?? n.height ?? h });

/**
 * One chip per step with a chip, at its entrance, in flow coordinates (mounted in a ViewportPortal). The card in front is the
 * nearest step card or workflow triangle, ghosts included: those are what sit on a step's incoming wires. Caches, schemas and
 * processor cards are left out: they never sit on a wire.
 */
export function EntranceChips({ metrics, steps, onOpen }: EntranceChipsProps) {
  const nodes = useStore((s) => s.nodes);
  const placed = useMemo(() => {
    const cards = nodes.filter((n) => n.type === 'step' || n.type === 'workflow').map((n) => ({ n, box: boxOf(n, STEP_W, STEP_H) }));
    const others = cards.map((c) => c.box);
    const out: { stepId: Id; name: string; processorId: Id; place: ChipPlace }[] = [];
    for (const { n, box } of cards) {
      if (n.type !== 'step') continue;
      const { stepId, name } = n.data as { stepId?: Id; name?: string };
      const processorId = stepId === undefined ? undefined : steps.get(stepId);
      if (stepId === undefined || processorId === undefined) continue;
      out.push({ stepId, name: name || stepId, processorId, place: placeChip(box, frontOf(box, others.filter((o) => o !== box))) });
    }
    return out;
  }, [nodes, steps]);

  if (placed.length === 0) return null;
  return (
    <>
      {placed.map(({ stepId, name, processorId, place }) => {
        const p = metrics.byProcessor.get(processorId);
        const face = chipFace(p);
        return (
          <Fragment key={stepId}>
            {place.leader && (
              <div className="chip-leader" data-step={stepId} aria-hidden="true"
                style={{ left: place.leader.x, top: place.leader.y1, height: place.leader.y2 - place.leader.y1 }} />
            )}
            <div className={onOpen ? 'entrance-chip link nodrag nopan' : 'entrance-chip'} data-testid="entrance-chip" data-step={stepId}
              data-processor={processorId} {...(place.raised ? { 'data-raised': 'true' } : {})} style={{ left: place.x, top: place.y }}
              {...(onOpen ? {
                role: 'button', tabIndex: 0, title: 'Open Metrics', 'aria-label': chipLabel(name, p),
                onPointerDown: (e: PointerEvent) => e.stopPropagation(),
                onClick: (e: MouseEvent) => { e.stopPropagation(); onOpen(stepId); },
                // a native button's keys: Enter or Space opens; the board never sees them (Space would pan, Enter pick)
                onKeyDown: (e: KeyboardEvent) => {
                  if (e.key !== 'Enter' && e.key !== ' ') return;
                  e.preventDefault(); e.stopPropagation(); onOpen(stepId);
                },
              } : {})}>
              <span className={`chip-waiting tone-${face.tones.waiting}`}>{face.waiting}</span>
              <span className="chip-hair" />
              <span className={`chip-handled tone-${face.tones.handled}`}>{face.handled}</span>
            </div>
          </Fragment>
        );
      })}
    </>
  );
}
