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
    expect((o.derived as { emptiesIn: unknown }).emptiesIn).toBe('never');
    expect(o.usage).toEqual([{ workflow: 'Feed', steps: 2 }]);
    expect(p[1]!.content.toLowerCase()).not.toContain('analyst');
  });
  it('every value carries its unit, as the tab shows it: no raw bytes, seconds or per-second floats (load test round 2, 12-14)', () => {
    // the model quoted "~53,246 time units" and "15,492 bytes/s" from raw readings
    const m: Readings = { ...r, waiting: 0, handled: 2.5, workAvg: 0.044, memory: 97_517_568, memoryLimit: 536_870_912, memoryTrend: 15_492 };
    const dm = derive(m);
    const o = JSON.parse(conclusionPrompt('FileFetcher', m, dm, problemsOf(m, dm), null, [])[1]!.content) as
      { readings: Record<string, string>; derived: Record<string, string> };
    expect(o.readings.memory).toBe('93 MiB of 512 MiB (18.1%)');
    expect(o.readings.memoryTrend).toBe('+0.8 MiB/min');
    expect(o.readings.handled).toBe('2.5/s');
    expect(o.readings.workAvg).toBe('44ms');
    expect(o.derived.memoryFullIn).toMatch(/^~\d+h \d+m if the last 15 min trend held$/);
    const all = JSON.stringify(o);
    expect(all).not.toContain('15492');
    expect(all).not.toContain('97517568');
    for (const v of [...Object.values(o.readings), ...Object.values(o.derived)]) expect(typeof v).toBe('string');
  });
  it('tells the model growth over 15 minutes is not a leak by itself, and to quote numbers as given', () => {
    const s = p[0]!.content;
    expect(s).toMatch(/do not call it a leak/);
    expect(s).toMatch(/Quote numbers exactly as given, with their units/);
  });
});
