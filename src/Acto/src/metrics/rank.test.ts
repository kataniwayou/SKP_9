import { describe, expect, it } from 'vitest';
import type { Readings } from './derive';
import type { MetricsState, ProcessorMetrics } from './useMetrics';
import { rankOf, usageLine, usageOf, waitsOf, type RankWorkflow } from './rank';

const wf = (id: string, ...procs: (string | null)[]): RankWorkflow => ({ id, name: id, steps: procs.map((processorId) => ({ processorId })) });
const waits = (o: Record<string, number>) => new Map(Object.entries(o));

describe('rankOf (spec §4.5)', () => {
  it('the largest wait of the workflow is the slowest', () => {
    expect(rankOf('p1', [wf('split-chain', 'p1', 'p2', 'p3')], waits({ p1: 9, p2: 4, p3: 1 })))
      .toEqual({ text: 'Slowest of 3 steps in split-chain', worst: true });
  });
  it('another place: its ordinal, not worst', () => {
    expect(rankOf('p2', [wf('split-chain', 'p1', 'p2', 'p3')], waits({ p1: 9, p2: 4, p3: 1 })))
      .toEqual({ text: '2nd slowest of 3 steps in split-chain', worst: false });
    expect(rankOf('p3', [wf('split-chain', 'p1', 'p2', 'p3')], waits({ p1: 9, p2: 4, p3: 1 }))?.text)
      .toBe('3rd slowest of 3 steps in split-chain');
  });
  it('never (Infinity) is the slowest; equal waits share a rank', () => {
    expect(rankOf('p1', [wf('w', 'p1', 'p2')], waits({ p1: Infinity, p2: 5 }))?.worst).toBe(true);
    expect(rankOf('p2', [wf('w', 'p1', 'p2', 'p3')], waits({ p1: 5, p2: 5, p3: 1 })))
      .toEqual({ text: 'Slowest of 3 steps in w', worst: true });
  });
  it('in two workflows: the one where it ranks worst', () => {
    const ws = [wf('hourly', 'p1', 'p2'), wf('split-chain', 'p3', 'p2', 'p4')];
    expect(rankOf('p2', ws, waits({ p1: 9, p2: 4, p3: 1, p4: 2 })))
      .toEqual({ text: 'Slowest of 3 steps in split-chain', worst: true });
  });
  it('opened from a step: ranked in that step\'s own workflow, not the worst one (load test round 2, 12-14)', () => {
    // kafka-exporter runs a step in each workflow; opened from split-exporter (in the chain) it must not read napole's rank
    const ws: RankWorkflow[] = [
      { id: 'chain', name: 'chain', steps: [{ processorId: 'p1', stepId: 's1' }, { processorId: 'p2', stepId: 's2' }, { processorId: 'p3', stepId: 's3' }] },
      { id: 'napole', name: 'napole', steps: [{ processorId: 'p4', stepId: 's4' }, { processorId: 'p2', stepId: 's5' }] },
    ];
    const w = waits({ p1: 9, p2: 4, p3: 1, p4: 2 });
    expect(rankOf('p2', ws, w, 's2')).toEqual({ text: '2nd slowest of 3 steps in chain', worst: false });
    expect(rankOf('p2', ws, w, 's5')).toEqual({ text: 'Slowest of 2 steps in napole', worst: true });
    expect(rankOf('p2', ws, w)).toEqual({ text: 'Slowest of 2 steps in napole', worst: true }); // stepless: worst, as before
    expect(rankOf('p2', ws, w, 'gone')).toEqual({ text: 'Slowest of 2 steps in napole', worst: true }); // step in no running workflow
  });
  it('a single-step workflow, no data or not used: no rank', () => {
    expect(rankOf('p1', [wf('w', 'p1')], waits({ p1: 9 }))).toBeNull();
    expect(rankOf('p1', [wf('w', 'p1', 'p2')], waits({ p2: 9 }))).toBeNull();
    expect(rankOf('p9', [wf('w', 'p1', 'p2')], waits({ p1: 1, p2: 9 }))).toBeNull();
  });
  it('steps without data are not counted', () => {
    expect(rankOf('p1', [wf('w', 'p1', 'p2', null, 'p3')], waits({ p1: 9, p2: 1 }))?.text).toBe('Slowest of 2 steps in w');
  });
});

describe('usageOf and usageLine', () => {
  it('per workflow using the processor, its steps on it', () => {
    const ws = [wf('split-chain', 'p1', 'p2', 'p1'), wf('hourly', 'p1'), wf('other', 'p2')];
    expect(usageOf('p1', ws)).toEqual([{ workflow: 'split-chain', steps: 2 }, { workflow: 'hourly', steps: 1 }]);
    expect(usageLine([{ workflow: 'split-chain', steps: 2 }])).toBe('used by 2 steps in split-chain');
    expect(usageLine([{ workflow: 'hourly', steps: 1 }])).toBe('used by 1 step in hourly');
    expect(usageLine([{ workflow: 'split-chain', steps: 2 }, { workflow: 'hourly', steps: 1 }])).toBe('used by 2 steps in split-chain, 1 in hourly');
    expect(usageLine([])).toBe('');
  });
});

describe('waitsOf', () => {
  const R = (over: Partial<Readings>): Readings => ({
    waiting: 0, consumers: 1, waitingTrend: 0, waitingRise: 1, handled: 0, out: 0, parked15: 0, requeued15: 0, consumed15: 0, failed15: 0,
    sends15: 0, deadLetter: 0, workAvg: null, workP95: null, queueWaitP95: null, memory: null, memoryLimit: null,
    memoryTrend: 0, restarts15: 0, gateOpen: true, copies: 1, ...over,
  });
  it('the wait for a new message of each processor with readings', () => {
    const by = new Map<string, ProcessorMetrics>([
      ['p1', { state: 'live', readings: R({ waiting: 100, handled: 10 }), at: 1, staleSince: null }],
      ['p2', { state: 'nodata', readings: null, at: 1, staleSince: null }],
    ]);
    const m: MetricsState = { available: true, byProcessor: by };
    expect([...waitsOf(m)]).toEqual([['p1', 10]]);
  });
});
