import type { LiveStatus } from '../api/liveStatus';
import type { ItemRef } from '../design/board';
import type { Id } from '../model/graph';
import type { SchemaState } from '../design/schemaStates';
import type { RunOp } from '../operate/runWorkflow';
import type { ToolbarItem } from './nodes/boardContext';
import { pickKey, type Pick } from './picks';

/** What the toolbars act through (App supplies it). */
export interface ToolbarDeps {
  /** The picks now: a triangle's toolbar shows only while it is picked. */
  picks: readonly Pick[];
  /** The workflow's run state now. */
  run(wf: Id): LiveStatus;
  /** Whether BaseAPI holds the workflow: a never-saved one cannot be started [user, 2026-11-23 rev 2]. */
  saved(wf: Id): boolean;
  /** The Start/Stop pressed on the workflow and not yet confirmed by the board. */
  pending(wf: Id): RunOp | null;
  start(wf: Id): void;
  stop(wf: Id): void;
  /** Copy of a triangle, step or cache for Ctrl+V. */
  copy(ref: ItemRef): void;
  /** A quarter turn clockwise [user, 2026-12-23]: one undo step. */
  rotate(ref: ItemRef): void;
  /** Delete of a triangle, step, cache, wire, entry arrow or cache line: one board edit, a ghost until Save. */
  remove(p: Pick): void;
  /** Puts these ghosts back as one board edit (a refusal is an Output warning). */
  restore(keys: string[]): void;
  /** Dismiss: drops these ghosts for this page session; not an undo step. */
  removeGhosts(keys: string[]): void;
  /** Whether BaseAPI holds the picked thing: only then is Remove offered [user, 2026-12-17]. */
  held(p: Pick): boolean;
  /** The question while this pick's Remove waits for its confirm; null otherwise. */
  question(p: Pick): string | null;
  /** Remove pressed: ask first, on the toolbar. */
  askRemove(p: Pick): void;
  /** Remove confirmed: delete it in BaseAPI now, in one stage. */
  removeNow(p: Pick): void;
  cancelRemove(): void;
  /** A schema's state now (orphan: Delete is offered). */
  schemaState(id: Id): SchemaState;
}

/**
 * The toolbar over a lone pick (spec §6): triangle Start/Stop · Copy · Delete (a ghost, like every delete [user, 2026-11-23]); step and cache Copy · Delete [user, 2026-11-19]; wire, entry arrow and cache line Delete; ghost Restore · Dismiss.
 * Every Delete has a Remove beside it when BaseAPI holds the thing [user, 2026-12-17]: asked once on the toolbar (question ·
 * Remove · Cancel), then deleted in BaseAPI at once; a workflow must be stopped.
 */
const rotateItem = (d: ToolbarDeps, ref: ItemRef): ToolbarItem => ({ label: 'Rotate', title: 'Turn it a quarter turn clockwise', onClick: () => d.rotate(ref) });

export function toolbarFor(p: Pick, d: ToolbarDeps): ToolbarItem[] | null {
  if (p.kind === 'workflow' && !d.picks.some((x) => pickKey(x) === pickKey(p))) return null;
  const q = d.question(p);
  if (q !== null) {
    return [
      { label: q, note: true, onClick: () => undefined },
      { label: 'Remove', tone: 'danger', onClick: () => d.removeNow(p) },
      { label: 'Cancel', onClick: () => d.cancelRemove() },
    ];
  }
  const del: ToolbarItem = { label: 'Delete', tone: 'danger', onClick: () => d.remove(p) };
  const stopped = p.kind !== 'workflow' || d.run(p.id) === 'stopped';
  const rm: ToolbarItem[] = d.held(p)
    ? [{ label: 'Remove', tone: 'danger', disabled: !stopped, title: stopped ? 'Delete it in BaseAPI now, in one step' : 'Stop the workflow first', onClick: () => d.askRemove(p) }]
    : [];
  switch (p.kind) {
    case 'workflow': {
      const run = d.run(p.id);
      const wait = d.pending(p.id);
      const runItem: ToolbarItem = wait
        ? { label: wait === 'start' ? 'Starting…' : 'Stopping…', tone: wait === 'start' ? 'go' : 'stop', disabled: true, busy: true, onClick: () => undefined }
        : run === 'running'
        ? { label: '■ Stop', tone: 'stop', onClick: () => d.stop(p.id) }
        : { label: '▶ Start', tone: 'go', disabled: run !== 'stopped' || !d.saved(p.id), onClick: () => d.start(p.id) };
      return [runItem, { label: 'Copy', onClick: () => d.copy({ kind: 'workflow', id: p.id }) }, rotateItem(d, { kind: 'workflow', id: p.id }), del, ...rm];
    }
    case 'step': case 'cache': return [{ label: 'Copy', onClick: () => d.copy({ kind: p.kind, id: p.id }) }, rotateItem(d, { kind: p.kind, id: p.id }), del, ...rm];
    case 'wire': case 'entry': case 'cacheLink': return [del, ...rm];
    case 'schema': return d.schemaState(p.id) === 'orphan' ? [del, ...rm] : null;
    case 'processor': return null; // processors are never deleted
    case 'ghost': return [
      { label: 'Restore', onClick: () => d.restore([p.key]) },
      { label: 'Dismiss', tone: 'danger', title: 'Hide this ghost for this session', onClick: () => d.removeGhosts([p.key]) },
    ];
  }
}
