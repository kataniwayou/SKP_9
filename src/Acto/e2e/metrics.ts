import { expect, type Locator, type Page, type Response } from '@playwright/test';
import { childTab, inspector, pickStep, stNode, tab } from './helpers';
import { getJson, type Row } from './stack';
import type { Oracle } from './prom';
import { chipNumber, rate } from '../src/metrics/format';

// The Metrics overlay as the specs see it (spec docs/superpowers/specs/2026-12-14-acto-metrics-overlay-design.md):
// entrance chips on the board, the Metrics tab under Processor, and the moment of the app's own board poll.

export const chips = (page: Page) => page.locator('[data-testid="entrance-chip"]');
export const chipOf = (page: Page, stepId: string) => page.locator(`[data-testid="entrance-chip"][data-step="${stepId}"]`);

export interface ChipText { waiting: string; handled: string; waitingTone: string; handledTone: string; raised: boolean }

const toneOf = (cls: string | null) => /tone-(\w+)/.exec(cls ?? '')?.[1] ?? '';
export async function chipText(chip: Locator): Promise<ChipText> {
  const w = chip.locator('.chip-waiting'), h = chip.locator('.chip-handled');
  return {
    waiting: (await w.innerText()).trim(), handled: (await h.innerText()).trim(),
    waitingTone: toneOf(await w.getAttribute('class')), handledTone: toneOf(await h.getAttribute('class')),
    raised: (await chip.getAttribute('data-raised')) === 'true',
  };
}

/** What a chip must say for the oracle's readings (spec §5.2-5.5): the app's own formatters, Prometheus's numbers. */
/** The waiting count's arrow for the oracle's readings: ↑ growing; ↓ the steeper of the two slopes falls; else none. */
export function arrowFor(o: Oracle): string {
  const growing = o.waiting > 0 && o.trend > 0 && (o.rise === null || o.rise > 0);
  return o.waiting > 0 ? (growing ? ' ↑' : Math.min(o.trend, o.fast) < 0 ? ' ↓' : '') : '';
}

export function chipFor(o: Oracle): Omit<ChipText, 'raised'> {
  const growing = o.waiting > 0 && o.trend > 0 && (o.rise === null || o.rise > 0);
  const arrow = arrowFor(o);
  const idle = o.waiting <= 0 && o.handled <= 0;
  return {
    waiting: `${chipNumber(o.waiting)}${arrow}`,
    handled: rate(o.handled, true),
    waitingTone: idle ? 'grey' : growing ? 'red' : 'green',
    handledTone: idle ? 'grey' : o.handled <= 0 && o.waiting > 0 ? 'red' : 'green',
  };
}

/** Whether a request is the board poll's waiting query (one per poll, src/metrics/prom.ts fetchReadings). */
const isBoardPoll = (url: string) => url.includes('/prom/api/v1/query?')
  && decodeURIComponent(url).includes('max by (queue)(last_over_time(pipeline_queue_depth');

/**
 * Waits for the next board poll to answer, and for the render after it: returns when that poll's queries were sent, in
 * seconds since the epoch (Prometheus evaluates an instant query without `time` at its arrival, so this is the moment to
 * ask the oracle about).
 */
export async function nextBoardPoll(page: Page, timeoutMs = 70_000): Promise<number> {
  const res: Response = await page.waitForResponse((r) => isBoardPoll(r.url()), { timeout: timeoutMs });
  const t = res.request().timing().startTime;
  // the poll's other queries answer within moments of this one; the chips re-render once they all have
  await page.waitForTimeout(1_000);
  return t / 1000;
}

export const metricsTab = (page: Page) => inspector(page).locator('.metrics-tab');

/** Picks the step and opens Processor › Metrics. */
export async function openMetricsTab(page: Page, stepId: string) {
  if (await stNode(page, stepId).locator('.node.sel').count() === 0) await pickStep(page, stepId);
  await expect(stNode(page, stepId).locator('.node.sel')).toHaveCount(1);
  await tab(page, 'Processor').click();
  await childTab(page, 'Processor', 'Metrics').click();
  await expect(metricsTab(page)).toBeVisible();
}

const NEVER = 5;
/**
 * Step id → processor id of every step a live workflow reaches from its entry steps through nextStepIds (a wire into a
 * Never step does not lead on), read from BaseAPI. A superset of the chip steps: it ignores entry arrows that never fire.
 */
export async function expectedChipSteps(): Promise<Map<string, string>> {
  const [live, workflows, steps] = await Promise.all([
    getJson<string[]>('/orchestration/live'), getJson<Row[]>('/workflows'), getJson<Row[]>('/steps'),
  ]);
  const byId = new Map(steps.map((s) => [s.id, s]));
  const out = new Map<string, string>();
  for (const w of workflows.filter((x) => live.includes(x.id))) {
    const todo = [...((w.entryStepIds as string[] | undefined) ?? [])];
    const seen = new Set<string>();
    while (todo.length) {
      const id = todo.pop()!;
      const s = byId.get(id);
      if (!s || seen.has(id)) continue;
      seen.add(id);
      if (s.processorId) out.set(id, s.processorId as string);
      for (const n of (s.nextStepIds as string[] | undefined) ?? []) if (byId.get(n)?.entryCondition !== NEVER) todo.push(n);
    }
  }
  return out;
}
