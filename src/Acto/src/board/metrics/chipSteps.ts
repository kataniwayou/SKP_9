// Which steps get a Metrics entrance chip (spec §2.2, §5.1): the one rule both the chips and the board poll's id list use.
import type { LiveStatus } from '../../api/liveStatus';
import type { BoardState } from '../../design/board';
import type { Id } from '../../model/graph';
import { runningStepIds } from '../toFlow';

/**
 * Step id → processor id of every step that has a chip. `saved` is BaseAPI's board as last read (the store's base), so the
 * overlay shows saved state only: a draft step is not in it (and a row without a stamp is skipped), a ghost still saved is,
 * and "running" is read from the saved wiring with the card's own rule (runningStepIds). A step without a processor has none.
 */
export function chipStepsOf(saved: BoardState, live: (workflowId: Id) => LiveStatus): Map<Id, Id> {
  const out = new Map<Id, Id>();
  const running = runningStepIds(saved, live);
  for (const s of Object.values(saved.steps)) {
    if (!running.has(s.id) || s.updatedAt === null || !s.processorId) continue;
    out.set(s.id, s.processorId);
  }
  return out;
}

/**
 * Each running workflow of `saved` with its own chip steps (the steps it runs, by the card's rule, that have a chip), as
 * the Metrics tab's rank and usage read them (spec §4.5, §6.2). A step shared by two running workflows counts in both; a
 * workflow with no chip step is left out.
 */
export function chipWorkflowsOf(saved: BoardState, live: (workflowId: Id) => LiveStatus, steps: ReadonlyMap<Id, Id>):
  { id: Id; name: string; steps: { processorId: Id; stepId: Id }[] }[] {
  return Object.values(saved.workflows).flatMap((w) => {
    if (live(w.id) !== 'running') return [];
    const own = runningStepIds(saved, (id) => (id === w.id ? 'running' : 'stopped'));
    const mine = [...own].flatMap((sid) => { const p = steps.get(sid); return p === undefined ? [] : [{ processorId: p, stepId: sid }]; });
    return mine.length > 0 ? [{ id: w.id, name: w.name, steps: mine }] : [];
  });
}

/**
 * Whether Metrics shows under Processor (spec §6.1): the overlay is on (`steps` given) and some chip step runs the
 * processor. The Inspector and the chat's read_selection both ask this.
 */
export function hasChip(steps: ReadonlyMap<Id, Id> | null | undefined, processorId: Id | null): boolean {
  if (!steps || processorId === null) return false;
  for (const p of steps.values()) if (p === processorId) return true;
  return false;
}

/** The processors with a chip, each once, in first-seen order: the board poll's id list. */
export function chipProcessorIds(steps: ReadonlyMap<Id, Id>): string[] {
  return [...new Set(steps.values())];
}
