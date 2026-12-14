// The Metrics tab's conclusion (Metrics overlay spec §6.4, §7): Acto's own chat model explains the problems the code marked.
import { modelOf, requestTurn, type ChatWire } from '../chat/kimi';
import type { Derived, Problem, Readings } from './derive';

const SYSTEM = 'You explain the state of one processor of a message pipeline to its operator. The code has already marked the problems '
  + '(the "problems" list); do not look for others. Say the likely cause and what to do, in at most 4 sentences. '
  + 'Use only the readings given; do not guess other numbers. '
  + 'Suggest another copy only if the problems include "busy".';

/** JSON cannot carry Infinity: it becomes "never" (a wait that never ends). */
const finite = (_k: string, v: unknown): unknown => (typeof v === 'number' && !Number.isFinite(v) ? (Number.isNaN(v) ? null : 'never') : v);

/** The request: the system rules, then the processor's readings, derived values, problems, rank and usage as JSON (no Analyst data). */
export function conclusionPrompt(
  name: string, r: Readings, d: Derived, problems: Problem[], rank: string | null, usage: { workflow: string; steps: number }[],
): ChatWire[] {
  return [
    { role: 'system', content: SYSTEM },
    { role: 'user', content: JSON.stringify({ processor: name, readings: r, derived: d, problems, rank, usage }, finite) },
  ];
}

/** Asks the chat's model for the explanation; the answer's text. Errors (ChatError) are the caller's to show. */
export async function writeConclusion(prompt: ChatWire[], signal: AbortSignal, fetchFn?: typeof fetch): Promise<string> {
  const model = await modelOf(signal, fetchFn);
  const turn = await requestTurn(model, prompt, [], signal, () => {}, fetchFn);
  return turn.text.trim();
}
