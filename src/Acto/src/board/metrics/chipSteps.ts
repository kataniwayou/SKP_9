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

/** The processors with a chip, each once, in first-seen order: the board poll's id list. */
export function chipProcessorIds(steps: ReadonlyMap<Id, Id>): string[] {
  return [...new Set(steps.values())];
}
