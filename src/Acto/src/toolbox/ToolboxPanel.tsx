import { useEffect, useLayoutEffect, useRef, useState, type DragEvent, type KeyboardEvent } from 'react';
import type { Processor } from '../model/graph';
import { HealthDot } from '../board/live/HealthDot';
import { CIRCLE_D } from '../board/geometry';
import { processorColour } from '../board/nodes/StepCard';
import { useProcessorLive } from '../live/LiveContext';
import { livenessText } from '../live/liveState';
import { DRAG_TYPE, type ToolboxDrag } from './drag';
import { HideButton } from '../shell/HideButton';
import { inOrder, landingY, moveItem, readToolboxOrder, shiftY, writeToolboxOrder, type Band } from './order';

const R = CIRCLE_D / 2;

const dragOf = (item: ToolboxDrag) => (e: DragEvent) => {
  e.dataTransfer.setData(DRAG_TYPE, JSON.stringify(item));
  e.dataTransfer.effectAllowed = 'copy';
};


interface ItemProps {
  processor: Processor;
  /** This item is the one being dragged: its place shows as a dashed slot. */
  from: boolean;
  shift: number;
  onStart: (e: DragEvent<HTMLDivElement>) => void;
  onEnd: () => void;
  onKey: (e: KeyboardEvent<HTMLDivElement>) => void;
  itemRef: (el: HTMLDivElement | null) => void;
}

function ProcessorItem({ processor, from, shift, onStart, onEnd, onKey, itemRef }: ItemProps) {
  const { known, processor: live } = useProcessorLive(processor.id);
  return (
    <div ref={itemRef} className={`tool${from ? ' from' : ''}`} data-testid="toolbox-step" data-processor={processor.id} draggable tabIndex={0}
      aria-label={`${processor.name}: drag onto the board, or within Steps to reorder`} aria-keyshortcuts="Alt+ArrowUp Alt+ArrowDown"
      style={shift ? { transform: `translateY(${shift}px)` } : undefined}
      onDragStart={onStart} onDragEnd={onEnd} onKeyDown={onKey}>
      <span className="ti" aria-hidden="true" style={{ background: processorColour(processor.name) }}>{processor.name.slice(0, 1).toUpperCase()}</span>
      <span className="tx">{processor.name}<small className="lv">{livenessText(known, live)}</small></span>
      {/* the board card's heart badge, outside the upper-right corner [user, 2026-12-24: toolbox cards as the board's] */}
      <span className="heart-badge"><span className="heart-in"><HealthDot processorId={processor.id} /></span></span>
    </div>
  );
}

interface Reorder {
  from: number;
  /** Each item's band when the drag began, and the Steps list's box: where a release reorders. */
  rects: Band[];
  zone: { left: number; right: number; top: number; bottom: number };
  inside: boolean;
  to: number;
  /** Lifted: the browser has taken its drag picture, so the slot may show. */
  on: boolean;
}

export interface ToolboxPanelProps {
  processors: Processor[];
  /** Where the Steps order is remembered (localStorage); none: it lasts the page. */
  storage?: Storage | null;
}

/**
 * The toolbox (spec §7): Create › Workflow and Cache, and Steps (one per processor, with its live health); each dropped
 * anywhere on the board. Steps reorder by drag and drop [user, 2026-12-23, the sticky metrics' way]: while a step is held
 * over the Steps list the others step aside to open its landing place and a release there drops it; held anywhere else
 * nothing moves (over the board it still makes a step). Alt+Up / Alt+Down moves the focused step. The order is kept per
 * browser; a new processor joins at the end.
 */
export function ToolboxPanel({ processors, storage = null }: ToolboxPanelProps) {
  const [order, setOrder] = useState<string[]>(() => readToolboxOrder(storage));
  const steps = inOrder(processors, order);
  const ids = steps.map((p) => p.id);
  const els = useRef(new Map<string, HTMLDivElement>());
  const listEl = useRef<HTMLDivElement>(null);
  const [drag, setDrag] = useState<Reorder | null>(null);
  const dragRef = useRef<Reorder | null>(null);
  dragRef.current = drag;
  const refocus = useRef<string | null>(null);

  useLayoutEffect(() => {
    if (refocus.current === null) return;
    els.current.get(refocus.current)?.focus();
    refocus.current = null;
  }, [order]);

  const commit = (next: string[]) => {
    if (next.join('\n') === ids.join('\n')) return;
    setOrder(next);
    writeToolboxOrder(storage, next);
  };

  // while a step is held, follow the pointer everywhere (dragover fires over any element): over the list it opens a landing
  useEffect(() => {
    if (!drag) return;
    const over = (e: globalThis.DragEvent) => {
      const d = dragRef.current;
      if (!d) return;
      const z = d.zone;
      const inside = e.clientX >= z.left && e.clientX <= z.right && e.clientY >= z.top && e.clientY <= z.bottom;
      const to = inside ? landingY(d.rects, e.clientY) : d.from;
      if (inside !== d.inside || to !== d.to) setDrag({ ...d, inside, to });
    };
    window.addEventListener('dragover', over);
    return () => window.removeEventListener('dragover', over);
  }, [drag !== null]); // eslint-disable-line react-hooks/exhaustive-deps

  const start = (i: number, p: Processor) => (e: DragEvent<HTMLDivElement>) => {
    dragOf({ kind: 'step', processorId: p.id })(e);
    // copy onto the board, move within the list
    e.dataTransfer.effectAllowed = 'copyMove';
    const box = (r: DOMRect | undefined) => ({ left: r?.left ?? 0, right: r?.right ?? 0, top: r?.top ?? 0, bottom: r?.bottom ?? 0 });
    const rects = ids.map((id) => box(els.current.get(id)?.getBoundingClientRect()));
    const zone = box(listEl.current?.getBoundingClientRect());
    setDrag({ from: i, rects, zone, inside: true, to: i, on: false });
    // the slot shows once the browser has its picture of the item (a dashed empty slot would be what it drags)
    setTimeout(() => { const d = dragRef.current; if (d && d.from === i) setDrag({ ...d, on: true }); }, 0);
  };
  const end = () => setDrag(null);
  const overList = (e: DragEvent<HTMLDivElement>) => {
    if (!dragRef.current) return;
    e.preventDefault();
    e.dataTransfer.dropEffect = 'move';
  };
  const dropOnList = (e: DragEvent<HTMLDivElement>) => {
    const d = dragRef.current;
    if (!d) return;
    e.preventDefault();
    const to = landingY(d.rects, e.clientY);
    setDrag(null);
    commit(moveItem(ids, d.from, to));
  };
  const key = (i: number) => (e: KeyboardEvent<HTMLDivElement>) => {
    if (!e.altKey || (e.key !== 'ArrowUp' && e.key !== 'ArrowDown')) return;
    e.preventDefault();
    const next = e.key === 'ArrowUp' ? moveItem(ids, i, i - 1) : moveItem(ids, i, i + 2);
    if (next.join('\n') === ids.join('\n')) return;
    refocus.current = ids[i]!;
    commit(next);
  };

  const live = drag?.on ? drag : null;
  return (
    <>
      <div className="ph"><span>Toolbox</span><span className="sp" /><HideButton /></div>
      <div className="tools-body">
      {/* the hint is the section's, not each item's [user, 2026-12-26] */}
      <h2>Create <span className="h2-hint">- drop on the board</span></h2>
      {/* as on the board, at the steps' scale [user, 2026-12-26: "the workflow size not proportional"]: a workflow is its circle,
          stopped as a new one starts (the board's .tri look), its name inside; a cache is its block */}
      <button type="button" className="tool big wf-tool" draggable onDragStart={dragOf({ kind: 'workflow' })}>
        <span className="tri stopped wf-circle">
          <svg className="tri-shape" viewBox={`0 0 ${CIRCLE_D} ${CIRCLE_D}`} aria-hidden="true">
            <circle className="tri-body" cx={R} cy={R} r={R - 4} />
            <rect className="tri-stop" x={R - 7} y={R - 28} width={14} height={14} rx={2.5} />
          </svg>
          <span className="wf-nm">Workflow</span>
        </span>
      </button>
      <button type="button" className="tool big cache-tool" draggable onDragStart={dragOf({ kind: 'cache' })}>
        <span className="cache-ico" aria-hidden="true">⛁</span>
        <span className="cache-nm">Cache</span>
      </button>
      <h2>Steps</h2>
      <div ref={listEl} className={`tool-steps${live ? ' dragging' : ''}`} role="list" aria-label="Steps" data-testid="toolbox-steps"
        data-drag={live ? (live.inside ? 'inside' : 'outside') : undefined} data-landing={live ? live.to : undefined}
        onDragOver={overList} onDrop={dropOnList}>
        {steps.map((p, i) => (
          <ProcessorItem key={p.id} processor={p} from={live?.from === i}
            shift={live && live.inside ? shiftY(live.rects, live.from, live.to, i) : 0}
            onStart={start(i, p)} onEnd={end} onKey={key(i)}
            itemRef={(el) => { if (el) els.current.set(p.id, el); else els.current.delete(p.id); }} />
        ))}
      </div>
      </div>
    </>
  );
}
