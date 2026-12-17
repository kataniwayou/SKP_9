import { describe, expect, it } from 'vitest';
import { chipTones, derive, falling, problemsOf, type Readings } from './derive';

const base: Readings = {
  waiting: 0, consumers: 1, waitingTrend: 0, waitingRise: 1, handled: 5, out: 5,
  parked15: 0, requeued15: 0, consumed15: 100, failed15: 0, sends15: 100, deadLetter: 0,
  workAvg: 0.1, workP95: 0.2, queueWaitP95: 0.1,
  memory: null, memoryLimit: null, memoryTrend: 0,
  restarts15: 0, gateOpen: true, copies: 1,
};
const r = (o: Partial<Readings>): Readings => ({ ...base, ...o });
const check = (o: Partial<Readings>) => { const x = r(o); const d = derive(x); return { x, d, p: problemsOf(x, d) }; };

describe('derive', () => {
  it('problem step', () => {
    const { d, p } = check({ waiting: 1000, handled: 0.1, waitingTrend: 0.1, consumers: 1, workAvg: 10 });
    expect(d.arriving).toBeCloseTo(0.2);
    expect(d.waitForNew).toBeCloseTo(10000);
    expect(d.emptiesIn).toBe('never');
    expect(d.keepingUp).toBeCloseTo(0.5);
    expect(d.capacity).toBeCloseTo(0.1);
    expect(d.busy).toBeCloseTo(1);
    expect(p).toEqual(['emptiesNever', 'keepingUp', 'busy']);
  });
  it('a standing queue whose low point does not clear its earlier peak is steady, not growing (burst-trend design)', () => {
    const { x, d, p } = check({ waiting: 20, handled: 19, waitingTrend: 0.05, waitingRise: -3 });
    expect(d.emptiesIn).toBe('steady');
    expect(p).not.toContain('emptiesNever');
    expect(p).not.toContain('keepingUp');
    expect(chipTones(x).waiting).toBe('green');
  });
  it('growing needs both the low-point slope and the rise above the earlier peak', () => {
    expect(check({ waiting: 20, waitingTrend: 0.05, waitingRise: 0 }).d.emptiesIn).toBe('steady');
    expect(check({ waiting: 20, waitingTrend: 0, waitingRise: 5 }).d.emptiesIn).toBe('steady');
    const { x, d, p } = check({ waiting: 486, handled: 3, waitingTrend: 0.5, waitingRise: 40 });
    expect(d.emptiesIn).toBe('never');
    expect(p).toContain('emptiesNever');
    expect(chipTones(x).waiting).toBe('red');
  });
  it('no rise reading yet (under 5 min of history): the trend alone decides, so a new backlog still goes red', () => {
    const { x, d, p } = check({ waiting: 5000, handled: 1, waitingTrend: 25, waitingRise: null });
    expect(d.emptiesIn).toBe('never');
    expect(p).toContain('emptiesNever');
    expect(chipTones(x).waiting).toBe('red');
    expect(check({ waiting: 20, waitingTrend: 0, waitingRise: null }).d.emptiesIn).toBe('steady');
  });
  it('healthy step', () => {
    const { d, p } = check({ waiting: 0 });
    expect(d.waitForNew).toBe(0);
    expect(d.emptiesIn).toBe('empty');
    expect(p).toEqual([]);
  });
  it('just drained: a positive 5-min trend with nothing waiting is no keepingUp problem (and grey chips agree)', () => {
    const { x, d, p } = check({ waiting: 0, handled: 0, waitingTrend: 0.2 });
    expect(d.keepingUp).toBeNull(); // nothing waiting: arriving is what was handled, here nothing
    expect(p).not.toContain('keepingUp');
    expect(chipTones(x)).toEqual({ waiting: 'grey', handled: 'grey' });
    expect(check({ waiting: 0, handled: 5, waitingTrend: 0.2 }).p).not.toContain('keepingUp');
    expect(check({ waiting: 3, handled: 0.1, waitingTrend: 0.2 }).p).toContain('keepingUp');
  });
  it('nothing waiting: arriving is what was handled and keeping up is 100%, whatever the trend (load test round 2, 12-14)', () => {
    // the importer read "Keeping up 110.7% · arriving 0/s": a tiny negative trend on an empty queue
    const { d } = check({ waiting: 0, handled: 0.1, waitingTrend: -0.0097 });
    expect(d.arriving).toBeCloseTo(0.1);
    expect(d.keepingUp).toBe(1);
  });
  it('draining: over 100% still reads while messages wait', () => {
    expect(check({ waiting: 400, handled: 80, waitingTrend: -8 }).d.keepingUp).toBeCloseTo(80 / 72);
  });
  it('a fast drain is followed by the last minute\'s slope, not only the slow 5-min low-point trend (load test round 2, 12-14)', () => {
    // FileFetcher drained 422 -> 0 in 50 s at 80/s while the tab read "≈ 1h 55m · shrinking 3.6/min"
    const fast = check({ waiting: 422, handled: 80, waitingTrend: -0.06, waitingFast: -8.4, waitingRise: -10 });
    expect(fast.d.emptiesIn).toBeCloseTo(422 / 8.4);
    expect(falling(fast.x)).toBeCloseTo(-8.4);
    // the 5-min trend still positive from the build-up, but the queue is going down now: no longer "steady"
    expect(check({ waiting: 300, handled: 80, waitingTrend: 0.4, waitingFast: -6, waitingRise: -50 }).d.emptiesIn).toBeCloseTo(50);
    // growing wins, as on the chip: a dip inside a growing queue is not an empties-in estimate
    expect(check({ waiting: 500, handled: 3, waitingTrend: 0.5, waitingFast: -2, waitingRise: 40 }).d.emptiesIn).toBe('never');
    // no fast reading: the 5-min trend alone, as before
    expect(check({ waiting: 18, waitingTrend: -0.5 }).d.emptiesIn).toBeCloseTo(36);
  });
  it('shrinking', () => {
    expect(check({ waiting: 18, waitingTrend: -0.5 }).d.emptiesIn).toBeCloseTo(36);
  });
  it('nobody handling', () => {
    const { x, d } = check({ handled: 0, waiting: 5, waitingTrend: 0.1 });
    expect(d.waitForNew).toBe(Infinity);
    expect(chipTones(x)).toEqual({ waiting: 'red', handled: 'red' });
  });
  it('never returns NaN', () => {
    const { d } = check({ handled: 0, waiting: 0, waitingTrend: 0, consumed15: 0, sends15: 0, consumers: 0, workAvg: 0 });
    for (const v of Object.values(d)) expect(Number.isNaN(v)).toBe(false);
    expect(d.waitForNew).toBe(0);
    expect(d.keepingUp).toBeNull();
    expect(d.capacity).toBeNull();
    expect(d.busy).toBeNull();
    expect(d.parkedShare).toBeNull();
    expect(d.failedShare).toBeNull();
  });
  it('falling behind', () => {
    expect(chipTones(r({ waiting: 41, waitingTrend: 0.033, handled: 9.8 }))).toEqual({ waiting: 'red', handled: 'green' });
  });
  it('idle', () => {
    expect(chipTones(r({ waiting: 0, handled: 0 }))).toEqual({ waiting: 'grey', handled: 'grey' });
  });
  it('waiting steady or shrinking is green', () => {
    expect(chipTones(r({ waiting: 10, waitingTrend: -1, handled: 5 }))).toEqual({ waiting: 'green', handled: 'green' });
  });
  it('parked share and dead-letter', () => {
    const a = check({ parked15: 7, consumed15: 8820 });
    expect(a.d.parkedShare).toBeCloseTo(0.000794, 6);
    expect(a.p).toContain('parked');
    expect(check({ deadLetter: 1 }).p).toContain('parked');
  });
  it('failed sends', () => {
    const a = check({ failed15: 2, sends15: 100 });
    expect(a.d.failedShare).toBeCloseTo(0.02);
    expect(a.p).toContain('failedSends');
  });
  it('memory steady', () => {
    const Mi = 1024 * 1024;
    const { d, p } = check({ memory: 223 * Mi, memoryLimit: 384 * Mi, memoryTrend: 0 });
    expect(d.memoryShare).toBeCloseTo(0.58, 2);
    expect(d.memoryFullIn).toBe('steady');
    expect(p).not.toContain('memory');
  });
  it('memory growing', () => {
    const { d, p } = check({ memory: 200, memoryLimit: 400, memoryTrend: 2 });
    expect(d.memoryFullIn).toBeCloseTo(100);
    expect(p).toContain('memory');
  });
  it('memory creeping too slowly to fill within 24h is steady, not a problem (GC noise)', () => {
    const Mi = 1024 * 1024;
    // 2 B/s with 160 Mi free would read "full in ~2.7 years" and flip the row to the top on every sign change
    const slow = check({ memory: 224 * Mi, memoryLimit: 384 * Mi, memoryTrend: 2 });
    expect(slow.d.memoryFullIn).toBe('steady');
    expect(slow.p).not.toContain('memory');
    const edge = check({ memory: 0, memoryLimit: 24 * 3600 * 10, memoryTrend: 10 }); // fills in exactly 24h
    expect(edge.d.memoryFullIn).toBe(24 * 3600);
    expect(edge.p).toContain('memory');
    const over = check({ memory: 0, memoryLimit: 24 * 3600 * 10 + 10, memoryTrend: 10 }); // 24h and 1s
    expect(over.d.memoryFullIn).toBe('steady');
  });
  it('memory unknown', () => {
    const { d } = check({ memory: null, memoryLimit: null });
    expect(d.memoryShare).toBeNull();
    expect(d.memoryFullIn).toBeNull();
  });
  it('memory limit 0 (no limit) is unknown, not a problem', () => {
    const { d, p } = check({ memory: 100, memoryLimit: 0, memoryTrend: 5 });
    expect(d.memoryShare).toBeNull();
    expect(d.memoryFullIn).toBeNull();
    expect(p).not.toContain('memory');
  });
  it('memory over the limit', () => {
    const grow = check({ memory: 500, memoryLimit: 400, memoryTrend: 2 });
    expect(grow.d.memoryFullIn).toBe(0);
    expect(grow.p).toContain('memory');
    const flat = check({ memory: 500, memoryLimit: 400, memoryTrend: 0 });
    expect(flat.d.memoryFullIn).toBe('steady');
    expect(flat.p).not.toContain('memory');
  });
  it('busy threshold', () => {
    expect(check({ waiting: 5, handled: 0.95, consumers: 1, workAvg: 1 / 1 }).p).not.toContain('busy');
    expect(check({ waiting: 5, handled: 1, consumers: 1, workAvg: 1 }).p).toContain('busy');
    expect(check({ waiting: 0, handled: 1, consumers: 1, workAvg: 1 }).p).not.toContain('busy');
  });
  it('gate and restarts', () => {
    expect(check({ gateOpen: false }).p).toContain('gate');
    expect(check({ gateOpen: null }).p).not.toContain('gate');
    expect(check({ restarts15: 2 }).p).toContain('restarts');
  });
  it('orders problems as the rows', () => {
    const { p } = check({
      waiting: 10, waitingTrend: 1, handled: 1, consumers: 1, workAvg: 1, parked15: 1,
      failed15: 1, memory: 1, memoryLimit: 10, memoryTrend: 1, restarts15: 1, gateOpen: false,
    });
    expect(p).toEqual(['emptiesNever', 'keepingUp', 'busy', 'parked', 'failedSends', 'memory', 'restarts', 'gate']);
  });
});
