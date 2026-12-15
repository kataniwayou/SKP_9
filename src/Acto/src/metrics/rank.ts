// Rank and usage lines of the Metrics tab (spec §4.5, §6.2): a processor compared with the other running chip steps of
// each workflow that uses it.
import { derive } from './derive';
import type { MetricsState } from './useMetrics';

/** A running workflow and its chip steps (see board/metrics/chipSteps.ts chipWorkflowsOf). */
export interface RankWorkflow { id: string; name: string; steps: { processorId: string | null; stepId?: string }[] }
export interface Rank { text: string; worst: boolean }
export interface Usage { workflow: string; steps: number }

const ordinal = (n: number): string => {
  const tens = n % 100;
  const suffix = tens >= 11 && tens <= 13 ? 'th' : ({ 1: 'st', 2: 'nd', 3: 'rd' } as Record<number, string>)[n % 10] ?? 'th';
  return `${n}${suffix}`;
};

/**
 * Where the processor's wait for a new message stands among the steps of each workflow that uses it, counting only steps
 * whose processor has a reading; equal waits share a place. Across several workflows, the one where it ranks worst (the
 * place nearest the slowest; then the larger workflow). null: used by no workflow with two or more steps with readings,
 * or no reading of its own. With `stepId` (the tab opened from a step), only the workflows running that step compete.
 */
export function rankOf(
  processorId: string, workflows: readonly RankWorkflow[], waitByProcessor: ReadonlyMap<string, number>, stepId?: string,
): Rank | null {
  const mine = waitByProcessor.get(processorId);
  if (mine === undefined) return null;
  // Opened from a step: only the workflows that run that step [load test round 2, 12-14: a shared processor read another
  // workflow's rank]. A step in no running workflow, or the stepless card, falls back to all of them.
  const own = stepId === undefined ? [] : workflows.filter((w) => w.steps.some((s) => s.stepId === stepId));
  let best: { place: number; n: number; name: string } | null = null;
  for (const w of own.length > 0 ? own : workflows) {
    if (!w.steps.some((s) => s.processorId === processorId)) continue;
    const waits = w.steps.flatMap((s) => {
      const v = s.processorId === null ? undefined : waitByProcessor.get(s.processorId);
      return v === undefined ? [] : [v];
    });
    if (waits.length < 2) continue;
    const place = 1 + waits.filter((v) => v > mine).length;
    if (!best || place < best.place || (place === best.place && waits.length > best.n)) best = { place, n: waits.length, name: w.name };
  }
  if (!best) return null;
  const of = `of ${best.n} steps in ${best.name}`;
  return best.place === 1 ? { text: `Slowest ${of}`, worst: true } : { text: `${ordinal(best.place)} slowest ${of}`, worst: false };
}

/** Per workflow using the processor, how many of its chip steps run it. */
export function usageOf(processorId: string, workflows: readonly RankWorkflow[]): Usage[] {
  return workflows.flatMap((w) => {
    const n = w.steps.filter((s) => s.processorId === processorId).length;
    return n > 0 ? [{ workflow: w.name, steps: n }] : [];
  });
}

/** `used by 2 steps in split-chain, 1 in hourly`; empty when nothing uses it. */
export function usageLine(usage: readonly Usage[]): string {
  if (usage.length === 0) return '';
  const [first, ...rest] = usage;
  return [`used by ${first!.steps} step${first!.steps === 1 ? '' : 's'} in ${first!.workflow}`, ...rest.map((u) => `${u.steps} in ${u.workflow}`)].join(', ');
}

/** The wait for a new message of each processor that has readings (live or stale). */
export function waitsOf(m: MetricsState): Map<string, number> {
  const out = new Map<string, number>();
  for (const [id, p] of m.byProcessor) if (p.readings) out.set(id, derive(p.readings).waitForNew);
  return out;
}
