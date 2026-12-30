import type { Connection } from '@xyflow/react';
import type { BoardState, LinePoints } from '../design/board';
import type { Id } from '../model/graph';
import { CLASSIC, pointOfHandle } from './points';
import { moveLine, type LineRef } from '../design/edits';
import { entryRefusal, wireRefusal } from '../design/roles';

export type ConnectionKind = 'wire' | 'entry' | 'cacheLink';

type NodeKind = 'workflow' | 'step' | 'cache' | 'schema' | 'processor';
const TAG: Record<NodeKind, string> = { workflow: 'wf', step: 'st', cache: 'ca', schema: 'sc', processor: 'pr' };
const KIND_OF = new Map<string, NodeKind>(Object.entries(TAG).map(([k, t]) => [t, k as NodeKind]));

/** Node ids: `wf:<id>`, `st:<id>`, `ca:<id>`, and in the Schemas mode `sc:<id>` (a schema card) and `pr:<id>` (a processor card). */
export const nodeId = (kind: NodeKind, id: string) => `${TAG[kind]}:${id}`;
export function itemOfNode(node: string): { kind: NodeKind; id: string } | null {
  const i = node.indexOf(':');
  const kind = i < 0 ? undefined : KIND_OF.get(node.slice(0, i));
  return kind ? { kind, id: node.slice(i + 1) } : null;
}

/**
 * What a connection React Flow offers would make, by the kinds of its two nodes alone (any point on either): step to step a
 * wire, workflow to step an entry arrow, workflow to cache or cache to workflow a cache link; anything else (nothing leads
 * into a workflow, a cache joins only its workflow, or an item the board does not have) null. The React Flow
 * `isValidConnection`, and what `onConnect` branches on.
 */
export function connectionKind(c: Pick<Connection, 'source' | 'target' | 'sourceHandle' | 'targetHandle'>, b: BoardState): ConnectionKind | null {
  const a = itemOfNode(c.source);
  const t = itemOfNode(c.target);
  if (!a || !t) return null;
  if (a.kind === 'step' && t.kind === 'step') return b.steps[a.id] && b.steps[t.id] ? 'wire' : null;
  if (a.kind === 'workflow' && t.kind === 'step') return b.workflows[a.id] && b.steps[t.id] ? 'entry' : null;
  if (a.kind === 'workflow' && t.kind === 'cache') return b.workflows[a.id] && b.caches[t.id] ? 'cacheLink' : null;
  if (a.kind === 'cache' && t.kind === 'workflow') return b.workflows[t.id] && b.caches[a.id] ? 'cacheLink' : null;
  return null;
}

/**
 * The line a connection makes: its kind, its two items as the row stores them (a drag from a cache onto a circle is the
 * workflow's line to the cache, its points swapped with it), and the points it was drawn between. Null when refused.
 */
export function connectionEnds(c: Pick<Connection, 'source' | 'target' | 'sourceHandle' | 'targetHandle'>, b: BoardState): { kind: ConnectionKind; a: Id; b: Id; points: LinePoints } | null {
  const kind = connectionKind(c, b);
  const s = itemOfNode(c.source), t = itemOfNode(c.target);
  if (!kind || !s || !t) return null;
  const from = pointOfHandle(c.sourceHandle), to = pointOfHandle(c.targetHandle);
  const pts = (f: number | null, e: number | null): LinePoints => ({ ...(f !== null ? { from: f } : {}), ...(e !== null ? { to: e } : {}) });
  return s.kind === 'cache' ? { kind, a: t.id, b: s.id, points: pts(to, from) } : { kind, a: s.id, b: t.id, points: pts(from, to) };
}

/**
 * Why a connection React Flow offers breaks a step point's role (design/roles), or null: a wire out of an input point or
 * into an output point, an entry arrow into an output point, or a wire from a point to itself. A cache line has no
 * direction, so it is never refused here. The board's `isValidConnection` (a refused point never lights up) and, when the
 * line is let go there anyway, the Output line.
 */
export function connectionRefusal(c: Pick<Connection, 'source' | 'target' | 'sourceHandle' | 'targetHandle'>, b: BoardState): string | null {
  const e = connectionEnds(c, b);
  if (!e) return null;
  if (e.kind === 'wire') return wireRefusal(b, e.a, e.points.from ?? CLASSIC.wire.from, e.b, e.points.to ?? CLASSIC.wire.to);
  if (e.kind === 'entry') return entryRefusal(b, e.b, e.points.to ?? CLASSIC.entry.to);
  return null;
}

/** Which end of a line moves: its start (React Flow's source) or its end. */
export type MovingEnd = 'source' | 'target';

/** What a moving line's end may land on, said when it is let go on another kind of item. */
const WRONG_KIND: Record<LineRef['kind'], Record<MovingEnd, string>> = {
  wire: { source: 'This line starts at a step.', target: 'This line ends at a step.' },
  entry: { source: 'An entry line starts at a workflow.', target: 'This line ends at a step.' },
  cache: { source: 'A cache line joins a workflow and a cache.', target: 'A cache line joins a workflow and a cache.' },
};

/**
 * The connection a line let go at `on` makes, `stays` being the end that did not move. React Flow calls the end that stays the
 * drag's "from": while a line's start moves that is where the line arrives, so the two swap and the line keeps its direction.
 */
export function droppedConnection(stays: { node: string; handle: string | null }, on: { node: string; handle: string | null }, moves: MovingEnd): Connection {
  const [s, t] = moves === 'source' ? [on, stays] : [stays, on];
  return { source: s.node, sourceHandle: s.handle, target: t.node, targetHandle: t.handle };
}

/**
 * A connection React Flow offers while an end of `line` moves [user, 2026-12-26]: the line it would become, or why not
 * (another kind of item, or what a new line there is refused for).
 */
export function lineMove(c: Pick<Connection, 'source' | 'target' | 'sourceHandle' | 'targetHandle'>, line: LineRef, b: BoardState, moves: MovingEnd = 'target'): { to: { a: Id; b: Id; points: LinePoints } } | { refused: string } {
  const e = connectionEnds(c, b);
  if (!e || (e.kind === 'cacheLink' ? 'cache' : e.kind) !== line.kind) return { refused: WRONG_KIND[line.kind][moves] };
  const to = { a: e.a, b: e.b, points: e.points };
  const r = moveLine(b, line, to);
  return 'refused' in r ? r : { to };
}
