import type { Page } from '@playwright/test';
import { test, expect } from '../fixtures';
import { openAt, selbar, selectWorkflowAlone, toolbar, wfNode } from '../helpers';
import { seed } from '../seed';

// Regression 57 (user, 2026-12-26): "click on start it become starting, only after starting ends the spinner start to spin and
// stop appear; click on stop become stopping, only after stopping ends spinner stops", and ▶ Start comes back at its full stop. Every frame's button label is recorded beside the ring's phase and turning speed. Nothing is started or stopped:
// the live read is a stub, and the pressed Start / Stop is answered in the browser.

const SEED = {
  steps: [{ key: 'S', name: 'e2e-u57-s', at: { x: 420, y: 100 } }, { key: 'T', name: 'e2e-u57-t', at: { x: 420, y: 300 } }],
  workflows: [
    { key: 'W', name: 'e2e-u57-wf', at: { x: 100, y: 80 }, entry: ['S'] },
    { key: 'V', name: 'e2e-u57-other', at: { x: 100, y: 280 }, entry: ['T'] },
  ],
} as const;
interface Frame { t: number; label: string; live: string; rate: number | null }

const record = (page: Page, id: string, bar: string) => page.evaluate(({ wf, bar }) => {
  const w = window as unknown as { __f: Frame[]; __run: number };
  w.__f = []; w.__run = (w.__run ?? 0) + 1; const run = w.__run;
  const tick = (t: number) => {
    if (w.__run !== run) return;
    const node = document.querySelector(`.react-flow__node-workflow[data-id="wf:${wf}"]`)!;
    const spin = node.querySelector('.tri-ring')?.getAnimations()[0];
    const label = [...document.querySelectorAll(`[role="toolbar"][aria-label="${bar}"] button`)].map((b) => b.textContent).filter((x) => /Start|Stop/.test(x ?? '')).join('|');
    w.__f.push({ t, label, live: node.querySelector('.tri-st')!.textContent!, rate: spin ? spin.playbackRate : null });
    requestAnimationFrame(tick);
  };
  requestAnimationFrame(tick);
}, { wf: id, bar });
const frames = (page: Page) => page.evaluate(() => (window as unknown as { __f: Frame[] }).__f);
/** The labels in the order they showed, repeats dropped. */
const order = (f: Frame[]) => f.map((x) => x.label).filter((l, i, a) => l !== a[i - 1]);

/** `answerAfter`: how long the pressed Start / Stop stays unanswered, the live state having turned at once. */
async function open(page: Page, state: { running: string[] }, ids: { W: string; V: string }, answerAfter = 0) {
  await page.routeWebSocket('**/api/hubs/liveness', (ws) => { ws.close(); });
  await page.route('**/api/v1/orchestration/live', async (route) => {
    if (route.request().method() !== 'GET') return route.fallback();
    const answer = await route.fetch();
    return route.fulfill({ response: answer, json: [...((await answer.json()) as string[]), ...state.running] });
  });
  await page.route(/\/orchestration\/(start|stop)$/, async (route) => {
    state.running = route.request().url().endsWith('start') ? [ids.W] : [];
    if (answerAfter) await new Promise((r) => { setTimeout(r, answerAfter); });
    return route.fulfill({ status: 204 });
  });
  await openAt(page, { x: 0, y: 0 }, 1);
}

for (const late of [false, true]) {
  test(`57 · Starting… ends, then the ring turns and ■ Stop shows; Stopping… ends with the ring at rest${late ? ' (the live state turns before the answer)' : ''}`, async ({ page }) => {
    const id = await seed(SEED), wf = id.W!, state = { running: [] as string[] };
    // late: longer than the board's live poll, so "running" is on the circle while the press is still unanswered
    await open(page, state, { W: wf, V: id.V! }, late ? 14_000 : 0);
    await selectWorkflowAlone(page, wf);
    const tb = toolbar(page, 'workflow');
    const start = tb.getByRole('button', { name: '▶ Start' }), stop = tb.getByRole('button', { name: '■ Stop' });
    const ring = wfNode(page, wf).locator('.tri-ring');

    await expect(start).toBeEnabled();
    await record(page, wf, 'workflow actions');
    await start.click();
    await expect(stop).toBeEnabled({ timeout: 30_000 });
    await expect(ring).toHaveAttribute('data-spin', 'steady');
    const up = await frames(page);
    expect(order(up)).toEqual(['▶ Start', '◌ Starting…', '■ Stop']);
    const shown = up.find((f) => f.label === '■ Stop')!, turns = up.find((f) => f.rate !== null)!;
    console.log(`start: ring's first frame to ■ Stop ${Math.round(shown.t - turns.t)} ms, ring rate then ${shown.rate?.toFixed(3)}; "running" ${Math.round(shown.t - up.find((f) => f.live === 'running')!.t)} ms before`);
    expect(up.filter((f) => f.label === '◌ Starting…').every((f) => f.rate === null), 'no ring while Starting…').toBe(true);
    expect(shown.t, 'the same frame').toBe(turns.t);
    expect(shown.rate!, 'from rest').toBeLessThan(0.05);
    if (late) expect(up.some((f) => f.live === 'running' && f.label === '◌ Starting…'), 'the live state did turn first').toBe(true);

    await record(page, wf, 'workflow actions');
    await stop.click();
    await expect(start).toBeEnabled({ timeout: 30_000 });
    const down = await frames(page);
    expect(order(down)).toEqual(['■ Stop', '◌ Stopping…', '▶ Start']);
    const rest = down.find((f) => f.label === '▶ Start')!, slows = down.find((f) => f.rate !== null && f.rate < 1)!;
    console.log(`stop: slowing ${Math.round(rest.t - slows.t)} ms, ring rate at ▶ Start ${rest.rate}`);
    expect(rest.rate ?? 0, 'at rest').toBe(0);
    expect(rest.t - slows.t).toBeGreaterThan(1800);
    if (late) expect(down.some((f) => f.live === 'stopped' && f.rate === 1), 'full speed until the answer').toBe(true);
  });
}

test('57 · the selection bar waits too, for a stop seen here but not pressed here; reduced motion waits for nothing', async ({ page }) => {
  const id = await seed(SEED), wf = id.W!, state = { running: [] as string[] };
  await open(page, state, { W: wf, V: id.V! });
  await selectWorkflowAlone(page, wf);
  await wfNode(page, id.V!).locator('.tri-nm').click({ modifiers: ['Control'] });
  const go = selbar(page).getByRole('button', { name: '▶ Start' });
  await expect(go).toBeEnabled();
  await record(page, wf, 'selection actions');
  state.running = [wf];
  await expect(wfNode(page, wf).locator('.tri-ring')).toHaveAttribute('data-spin', 'steady', { timeout: 25_000 });
  await expect(go).toBeEnabled();
  const f = await frames(page);
  expect(order(f), 'a start needs no wait').toEqual(['▶ Start|■ Stop']);

  await record(page, wf, 'selection actions');
  state.running = [];
  await expect(wfNode(page, wf).locator('.tri-ring')).toHaveCount(0, { timeout: 25_000 });
  const g = await frames(page);
  expect(order(g)).toEqual(['▶ Start|■ Stop', '▶ Start|◌ Stopping…', '▶ Start|■ Stop']);
  expect(g.filter((x) => x.rate !== null && x.rate > 0 && x.rate < 1).every((x) => x.label.endsWith('◌ Stopping…')), 'held while slowing').toBe(true);
  state.running = [wf];
  await expect(wfNode(page, wf).locator('.tri-ring')).toHaveAttribute('data-spin', 'steady', { timeout: 25_000 });

  await page.emulateMedia({ reducedMotion: 'reduce' });
  await record(page, wf, 'selection actions');
  state.running = [];
  await expect(wfNode(page, wf).locator('.tri-st')).toHaveText('stopped', { timeout: 25_000 });
  await expect(go).toBeEnabled();
  const still = (await frames(page)).filter((x) => x.label.includes('◌'));
  expect(still.length, 'no wait to speak of').toBeLessThanOrEqual(2);
});
