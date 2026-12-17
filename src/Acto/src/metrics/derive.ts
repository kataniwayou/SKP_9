// Pure calculation core of the Metrics overlay (spec §4.5, §5.3, §6.3).
// Never returns NaN: a division by 0 gives null (or Infinity for waitForNew).

export interface Readings {
  waiting: number; consumers: number; waitingTrend: number; // per s
  /**
   * The last minute's lowest waiting count minus the highest of 4-5 minutes ago (burst-trend design): above 0 means the whole
   * queue moved up. null: no history that far back yet (a new or restarted queue); the trend alone decides then.
   */
  waitingRise: number | null;
  /**
   * The last minute's slope of the raw depth, per s; absent when not read. Follows a fast drain the 5-min low-point trend
   * lags behind [load test round 2, 12-14].
   */
  waitingFast?: number;
  handled: number; out: number;                              // per s
  parked15: number; requeued15: number; consumed15: number;
  failed15: number; sends15: number; deadLetter: number;
  workAvg: number | null; workP95: number | null; queueWaitP95: number | null; // s
  memory: number | null; memoryLimit: number | null; memoryTrend: number;      // bytes, bytes per s
  restarts15: number; gateOpen: boolean | null; copies: number;
}

export interface Derived {
  arriving: number; waitForNew: number; emptiesIn: number | 'empty' | 'never' | 'steady';
  keepingUp: number | null; capacity: number | null; busy: number | null;
  parkedShare: number | null; failedShare: number | null;
  memoryShare: number | null; memoryFullIn: number | 'steady' | null;
}

export type Problem = 'emptiesNever' | 'keepingUp' | 'busy' | 'parked' | 'failedSends' | 'memory' | 'restarts' | 'gate';
export type ChipTone = 'green' | 'red' | 'grey';

/**
 * Growing (burst-trend design): messages wait, the queue's low point slopes up, and its lowest count of the last minute is
 * above its highest of 4-5 minutes ago. A standing queue whose noise only wobbles around a flat floor is not growing.
 */
export const rising = (r: Readings): boolean =>
  r.waiting > 0 && r.waitingTrend > 0 && (r.waitingRise === null || r.waitingRise > 0);

/**
 * How fast the queue goes down, per s (negative), or 0 when it does not: the steeper of the 5-min low-point trend and the
 * last minute's slope. Never while growing, so the tab never shows an empties-in time beside the chip's ↑.
 */
export const falling = (r: Readings): number =>
  rising(r) ? 0 : Math.min(0, r.waitingTrend, r.waitingFast ?? 0);

/**
 * Memory counts as growing only when the 15-min trend would fill the limit within this time. A slower creep is GC noise
 * (a few B/s that flips sign between readings) and read as "full in ~2 years" it moved the Memory row to the top and back.
 */
export const MEMORY_HORIZON_S = 24 * 3600;

const ratio = (a: number, b: number | null): number | null =>
  b === null || !(b > 0) ? null : a / b;

export function derive(r: Readings): Derived {
  // Nothing waiting: whatever arrived was handled. The 5-min trend of an empty queue is noise, and read as arrivals it
  // made an idle importer "Keeping up 110.7% · arriving 0/s" [load test round 2, 12-14].
  const arriving = r.waiting <= 0 ? r.handled : r.handled + r.waitingTrend;
  const waitForNew = r.waiting <= 0 ? 0 : r.handled > 0 ? r.waiting / r.handled : Infinity;
  const fall = falling(r);
  const emptiesIn: Derived['emptiesIn'] =
    r.waiting <= 0 ? 'empty' : rising(r) ? 'never' : fall < 0 ? r.waiting / -fall : 'steady';
  const keepingUp = arriving > 0 ? r.handled / arriving : null;
  const capacity = ratio(r.consumers, r.workAvg);
  const busy = capacity !== null && capacity > 0 ? r.handled / capacity : null;
  const memoryShare = r.memory !== null && r.memoryLimit !== null ? ratio(r.memory, r.memoryLimit) : null;
  const fillsIn = r.memoryTrend > 0 && r.memoryLimit !== null && r.memory !== null
    ? Math.max(0, (r.memoryLimit - r.memory) / r.memoryTrend) : Infinity;
  const memoryFullIn: Derived['memoryFullIn'] =
    r.memory === null || r.memoryLimit === null || !(r.memoryLimit > 0) ? null
      : fillsIn > MEMORY_HORIZON_S ? 'steady' : fillsIn;
  return {
    arriving, waitForNew, emptiesIn, keepingUp, capacity, busy,
    parkedShare: ratio(r.parked15, r.consumed15),
    failedShare: ratio(r.failed15, r.sends15),
    memoryShare, memoryFullIn,
  };
}

// In the row order of spec §6.2.
export function problemsOf(r: Readings, d: Derived): Problem[] {
  const p: Problem[] = [];
  if (d.emptiesIn === 'never') p.push('emptiesNever');
  // rising only with messages waiting [spec §5.3]: right after a queue drains the 5-min trend can still be positive
  if (d.keepingUp !== null && d.keepingUp < 1 && rising(r)) p.push('keepingUp');
  if (d.busy !== null && d.busy >= 1 - 1e-9 && r.waiting > 0) p.push('busy');
  if (r.parked15 > 0 || r.deadLetter > 0) p.push('parked');
  if (r.failed15 > 0) p.push('failedSends');
  if (typeof d.memoryFullIn === 'number') p.push('memory');
  if (r.restarts15 > 0) p.push('restarts');
  if (r.gateOpen === false) p.push('gate');
  return p;
}

// Live readings only; callers grey stale / no-data themselves (spec §5.3).
export function chipTones(r: Readings): { waiting: ChipTone; handled: ChipTone } {
  if (r.waiting <= 0 && r.handled <= 0) return { waiting: 'grey', handled: 'grey' };
  return {
    waiting: rising(r) ? 'red' : 'green',
    handled: r.handled <= 0 && r.waiting > 0 ? 'red' : 'green',
  };
}
