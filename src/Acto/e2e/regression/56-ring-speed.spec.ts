import type { Page } from '@playwright/test';
import { test, expect } from '../fixtures';
import { openAt, wfNode } from '../helpers';
import { seed } from '../seed';

// Regression 56 (user, 2026-12-26): "when starting or stopping the workflow the spinner … should accelerate and stabilize the speed
// when starting and slowdown to 0 velocity". The ring's turning is measured on the page, frame by frame. Nothing is started or
// stopped: the live read is a stub this spec flips.

const SEED = {
  steps: [{ key: 'S', name: 'e2e-u56-s', at: { x: 420, y: 100 } }],
  workflows: [{ key: 'W', name: 'e2e-u56-wf', at: { x: 100, y: 80 }, entry: ['S'] }],
} as const;
const STEADY = 60; // degrees a second: one turn in 6 s
interface Frame { t: number; deg: number | null; opacity: number }

/** Every frame's ring angle from now, for as long as the page lives: window.__ring. */
const record = (page: Page, id: string) => page.evaluate((wf) => {
  const w = window as unknown as { __ring: Frame[]; __run: number };
  w.__ring = []; w.__run = (w.__run ?? 0) + 1; const run = w.__run;
  const tick = (now: number) => {
    if (w.__run !== run) return;
    const el = document.querySelector(`.react-flow__node-workflow[data-id="wf:${wf}"] .tri-ring`);
    const cs = el && getComputedStyle(el), m = cs && new DOMMatrix(cs.transform);
    w.__ring.push({ t: now, deg: m ? Math.atan2(m.b, m.a) * 180 / Math.PI : null, opacity: cs ? Number(cs.opacity) : 0 });
    requestAnimationFrame(tick);
  };
  requestAnimationFrame(tick);
}, id);
const frames = (page: Page) => page.evaluate(() => (window as unknown as { __ring: Frame[] }).__ring);

/** Speed in deg/s over each 100 ms while the ring shows, and the largest turn between two frames. */
function speeds(all: Frame[]) {
  const f = all.filter((x) => x.deg !== null) as (Frame & { deg: number })[];
  const turn = (a: number, b: number) => ((b - a + 540) % 360) - 180;
  const out: { at: number; v: number }[] = [];
  let i = 0, sum = 0, jump = 0;
  for (let j = 1; j < f.length; j++) {
    const d = turn(f[j - 1]!.deg, f[j]!.deg);
    sum += d; jump = Math.max(jump, Math.abs(d) - STEADY * (f[j]!.t - f[j - 1]!.t) / 1000);
    if (f[j]!.t - f[i]!.t >= 100) { out.push({ at: f[j]!.t - f[0]!.t, v: sum / ((f[j]!.t - f[i]!.t) / 1000) }); i = j; sum = 0; }
  }
  return { v: out, jump };
}
const mean = (xs: number[]) => xs.reduce((a, b) => a + b, 0) / xs.length;

async function open(page: Page, state: { running: boolean }, id: string) {
  await page.routeWebSocket('**/api/hubs/liveness', (ws) => { ws.close(); });
  await page.route('**/api/v1/orchestration/live', async (route) => {
    if (route.request().method() !== 'GET') return route.fallback();
    const answer = await route.fetch();
    return route.fulfill({ response: answer, json: [...((await answer.json()) as string[]), ...(state.running ? [id] : [])] });
  });
  await openAt(page, { x: 0, y: 0 }, 1);
}

test('56 · the ring speeds up to a steady turn on a start, and slows to rest and fades on a stop, with no jump', async ({ page }) => {
  const id = await seed(SEED), state = { running: false }, wf = id.W!;
  await open(page, state, wf);
  const ring = wfNode(page, wf).locator('.tri-ring');
  await expect(wfNode(page, wf).locator('.tri-st')).toHaveText('stopped');
  await expect(ring).toHaveCount(0);

  await record(page, wf);
  state.running = true;
  await expect(ring).toHaveCount(1, { timeout: 20_000 });
  await expect(ring).toHaveAttribute('data-spin', 'steady');
  await page.waitForTimeout(800);
  const up = speeds(await frames(page));
  console.log('up  ', up.v.map((x) => Math.round(x.v)).join(' '));
  expect(up.v[0]!.v, 'starts from rest').toBeLessThan(STEADY * 0.2);
  for (let i = 1; i < up.v.length; i++) expect(up.v[i]!.v, `never slows while starting (${i})`).toBeGreaterThan(up.v[i - 1]!.v - 8);
  expect(Math.abs(mean(up.v.slice(-5).map((x) => x.v)) - STEADY), 'settles at the steady speed').toBeLessThan(4);
  expect(up.jump, 'no jump while starting').toBeLessThan(2);

  await record(page, wf);
  state.running = false;
  await expect(ring).toHaveAttribute('data-spin', 'down', { timeout: 20_000 });
  await expect(ring).toHaveCount(0);
  const all = await frames(page), last = all.filter((f) => f.deg !== null).at(-1)!;
  const down = speeds(all.filter((f) => f.t > last.t - 2600)); // the slowdown (2 s), its fade, and a moment before
  console.log('down', down.v.map((x) => Math.round(x.v)).join(' '));
  expect(down.v[0]!.v, 'from the steady speed').toBeGreaterThan(STEADY * 0.85);
  for (let i = 1; i < down.v.length; i++) expect(down.v[i]!.v, `never speeds up while stopping (${i})`).toBeLessThan(down.v[i - 1]!.v + 8);
  expect(Math.abs(down.v.at(-1)!.v), 'comes to rest').toBeLessThan(1);
  expect(last.opacity, 'fades out').toBeLessThan(0.3);
  expect(speeds(all).jump, 'no jump while stopping').toBeLessThan(2);
});

test('56 · a workflow already running when the board opens turns steadily; reduced motion just shows and hides the ring', async ({ page }) => {
  const id = await seed(SEED), state = { running: true }, wf = id.W!;
  await open(page, state, wf);
  const ring = wfNode(page, wf).locator('.tri-ring');
  await expect(ring).toHaveAttribute('data-spin', 'steady', { timeout: 20_000 });
  await record(page, wf);
  await page.waitForTimeout(700);
  expect(Math.abs(mean(speeds(await frames(page)).v.map((x) => x.v)) - STEADY)).toBeLessThan(4);

  await page.emulateMedia({ reducedMotion: 'reduce' });
  await record(page, wf);
  state.running = false;
  await expect(ring).toHaveCount(0, { timeout: 20_000 });
  expect((await frames(page)).filter((f) => f.deg !== null).every((f) => f.deg === 0 && f.opacity === 1), 'still, then gone').toBe(true);
});
