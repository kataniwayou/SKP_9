import { describe, expect, it } from 'vitest';
import type { LiveStatus } from '../../api/liveStatus';
import { scheduledBoard } from '../../design/boardFixtures';
import { chipStepsOf, chipWorkflowsOf, hasChip } from './chipSteps';

const runs = (...ids: string[]) => (wf: string): LiveStatus => (ids.includes(wf) ? 'running' : 'stopped');

describe('chipWorkflowsOf (rank and usage of the Metrics tab)', () => {
  it('each running workflow with its own chip steps; a stopped one is left out', () => {
    const b = scheduledBoard();
    b.steps.expand = { ...b.steps.expand!, processorId: 'p2' };
    const live = runs('daily');
    expect(chipWorkflowsOf(b, live, chipStepsOf(b, live))).toEqual([
      { id: 'daily', name: 'daily', steps: [{ processorId: 'p1', stepId: 'fetch' }, { processorId: 'p2', stepId: 'expand' }] },
    ]);
  });
  it('a step shared by two running workflows counts in both', () => {
    const b = scheduledBoard();
    const live = runs('daily', 'hourly');
    expect(chipWorkflowsOf(b, live, chipStepsOf(b, live)).map((w) => [w.id, w.steps.length])).toEqual([['daily', 2], ['hourly', 2]]);
  });
  it('a workflow with no chip step is left out', () => {
    const b = scheduledBoard();
    const live = runs('daily');
    expect(chipWorkflowsOf(b, live, new Map())).toEqual([]);
  });
});

describe('hasChip (Metrics under Processor, spec §6.1)', () => {
  it('a processor with a chip step; none with the overlay off (null) or no processor', () => {
    const steps = new Map([['fetch', 'p1']]);
    expect(hasChip(steps, 'p1')).toBe(true);
    expect(hasChip(steps, 'p2')).toBe(false);
    expect(hasChip(null, 'p1')).toBe(false);
    expect(hasChip(steps, null)).toBe(false);
  });
});
