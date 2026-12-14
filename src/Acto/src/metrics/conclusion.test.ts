import { describe, expect, it } from 'vitest';
import { conclusionPrompt } from './conclusion';
import { derive, problemsOf, type Readings } from './derive';

const r: Readings = {
  waiting: 1000, consumers: 1, waitingTrend: 0.1, waitingRise: 1, handled: 0, out: 0, parked15: 0, requeued15: 0, consumed15: 0, failed15: 0, sends15: 0,
  deadLetter: 0, workAvg: 10, workP95: null, queueWaitP95: null, memory: null, memoryLimit: null, memoryTrend: 0, restarts15: 0, gateOpen: true, copies: 1,
};

describe('conclusionPrompt', () => {
  const d = derive(r);
  const p = conclusionPrompt('Normalizer', r, d, problemsOf(r, d), 'worst of 3', [{ workflow: 'Feed', steps: 2 }]);
  it('has a system message: problems already marked, cause and action, at most 4 sentences, only the readings', () => {
    expect(p[0]!.role).toBe('system');
    const s = p[0]!.content;
    expect(s).toMatch(/already marked the problems/);
    expect(s).toMatch(/at most 4 sentences/);
    expect(s).toMatch(/Use only the readings/);
    expect(s).toMatch(/another copy only if the problems include "busy"/);
  });
  it('has a user message of valid JSON with readings, derived, problems, rank and usage, never Infinity, no analyst', () => {
    const o = JSON.parse(p[1]!.content) as Record<string, unknown>;
    expect(Object.keys(o).sort()).toEqual(['derived', 'problems', 'processor', 'rank', 'readings', 'usage']);
    expect((o.derived as { waitForNew: unknown }).waitForNew).toBe('never');
    expect(o.usage).toEqual([{ workflow: 'Feed', steps: 2 }]);
    expect(p[1]!.content.toLowerCase()).not.toContain('analyst');
  });
});
