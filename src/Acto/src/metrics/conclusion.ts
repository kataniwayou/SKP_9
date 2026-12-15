// The Metrics tab's conclusion (Metrics overlay spec §6.4, §7): Acto's own chat model explains the problems the code marked.
import { modelOf, requestTurn, type ChatWire } from '../chat/kimi';
import { falling, type Derived, type Problem, type Readings } from './derive';
import { duration, durationUp, exactNumber, mib, percent, perMinute, rate, workTime } from './format';

const SYSTEM = 'You explain the state of one processor of a message pipeline to its operator. The code has already marked the problems '
  + '(the "problems" list); do not look for others. Say the likely cause and what to do, in at most 4 sentences. '
  + 'Use only the readings given; do not guess other numbers. Quote numbers exactly as given, with their units. '
  + 'Memory growing over 15 minutes cannot tell a leak from a process still warming up after a start: do not call it a leak; '
  + 'say it is growing, when it would be full if the trend held, and to watch it. '
  + 'Suggest another copy only if the problems include "busy".';

const NONE = 'no reading';
const BYTES_PER_MIB = 1024 * 1024;
const opt = (v: number | null, f: (n: number) => string): string => (v === null ? NONE : f(v));

/**
 * The readings as the tab shows them, every value a string with its unit [load test round 2, 12-14: given raw numbers the
 * model quoted "~53,246 time units" and "15,492 bytes/s"].
 */
function shown(r: Readings, d: Derived): { readings: Record<string, string>; derived: Record<string, string> } {
  const memory = r.memory === null ? NONE
    : r.memoryLimit === null ? mib(r.memory) : `${mib(r.memory)} of ${mib(r.memoryLimit)} (${percent(r.memory / r.memoryLimit)})`;
  return {
    readings: {
      waiting: `${exactNumber(r.waiting)} messages`,
      waitingTrend: perMinute(falling(r) < 0 ? falling(r) : r.waitingTrend),
      consumers: exactNumber(r.consumers),
      copies: exactNumber(r.copies),
      handled: rate(r.handled, false),
      out: rate(r.out, false),
      workAvg: opt(r.workAvg, workTime),
      workP95: opt(r.workP95, workTime),
      queueWaitP95: opt(r.queueWaitP95, workTime),
      parkedLast15Min: `${exactNumber(r.parked15)} of ${exactNumber(r.consumed15)} handled`,
      requeuedLast15Min: exactNumber(r.requeued15),
      failedSendsLast15Min: `${exactNumber(r.failed15)} of ${exactNumber(r.sends15)} sends`,
      deadLetter: `${exactNumber(r.deadLetter)} messages`,
      memory,
      memoryTrend: r.memory === null ? NONE : perMinute(r.memoryTrend / BYTES_PER_MIB, 'MiB'),
      restartsLast15Min: exactNumber(r.restarts15),
      gate: r.gateOpen === null ? NONE : r.gateOpen ? 'open' : 'shut',
    },
    derived: {
      waitForNew: Number.isFinite(d.waitForNew) ? durationUp(d.waitForNew) : 'never',
      emptiesIn: typeof d.emptiesIn === 'number' ? duration(d.emptiesIn) : d.emptiesIn,
      arriving: rate(Math.max(0, d.arriving), false),
      keepingUp: opt(d.keepingUp, percent),
      capacity: opt(d.capacity, (n) => rate(n, false)),
      busy: opt(d.busy, percent),
      parkedShare: opt(d.parkedShare, percent),
      failedShare: opt(d.failedShare, percent),
      memoryFullIn: d.memoryFullIn === null ? NONE
        : d.memoryFullIn === 'steady' ? 'steady' : `~${duration(d.memoryFullIn)} if the last 15 min trend held`,
    },
  };
}

/** The request: the system rules, then the processor's readings, derived values, problems, rank and usage as JSON (no Analyst data). */
export function conclusionPrompt(
  name: string, r: Readings, d: Derived, problems: Problem[], rank: string | null, usage: { workflow: string; steps: number }[],
): ChatWire[] {
  return [
    { role: 'system', content: SYSTEM },
    { role: 'user', content: JSON.stringify({ processor: name, ...shown(r, d), problems, rank, usage }) },
  ];
}

/** Asks the chat's model for the explanation; the answer's text. Errors (ChatError) are the caller's to show. */
export async function writeConclusion(prompt: ChatWire[], signal: AbortSignal, fetchFn?: typeof fetch): Promise<string> {
  const model = await modelOf(signal, fetchFn);
  const turn = await requestTurn(model, prompt, [], signal, () => {}, fetchFn);
  return turn.text.trim();
}
