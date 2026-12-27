import type { Page } from '@playwright/test';
import { test, expect } from '../fixtures';
import { entryEdge, openAt, selectWorkflowAlone, toolbar, wfNode, wireEdge } from '../helpers';
import { seed } from '../seed';

// Regression 58 (user, 2026-12-26): "the wire behave exactly the same as the spinner". Every frame's playback rate and drawn dash
// offset of an entry arrow and a wire are recorded beside the ring's. Nothing is started or stopped: the live read is a stub, and
// the pressed Start / Stop is answered in the browser.

const cron = '0 * * * * *';
const SEED = {
  steps: [
    { key: 'A', name: 'e2e-u58-a', at: { x: 420, y: 80 }, next: ['B'] },
    { key: 'B', name: 'e2e-u58-b', at: { x: 760, y: 80 } },
  ],
  workflows: [
    { key: 'W', name: 'e2e-u58-wf', at: { x: 100, y: 60 }, entry: ['A'], entryCrons: { A: cron } },
    { key: 'V', name: 'e2e-u58-other', at: { x: 100, y: 300 }, entry: ['A'], entryCrons: { A: cron } },
  ],
} as const;
const STEADY = 11 / 0.6; // px a second: one dash and gap in 0.6 s
const STEP = 1; // px: the dashes take 11 repeating positions (board.css wire-flow), so a 100 ms speed is up to one step off
interface Line { rate: number; off: number; dash: string }
interface Frame { t: number; label: string; live: string; ring: number | null; fade: number; entry: Line | null; wire: Line | null }

const record = (page: Page, wf: string, entry: string, wire: string) => page.evaluate(({ wf, entry, wire }) => {
  const w = window as unknown as { __f: Frame[]; __run: number };
  w.__f = []; w.__run = (w.__run ?? 0) + 1; const run = w.__run;
  const line = (id: string, cls: string): Line | null => {
    const el = document.querySelector(`.react-flow__edge[data-id="${id}"] ${cls}`)!;
    const flow = el.getAnimations().find((a) => (a as CSSAnimation).animationName === 'wire-flow');
    const cs = getComputedStyle(el);
    return flow ? { rate: flow.playbackRate, off: parseFloat(cs.strokeDashoffset), dash: cs.strokeDasharray } : null;
  };
  const tick = (t: number) => {
    if (w.__run !== run) return;
    const node = document.querySelector(`.react-flow__node-workflow[data-id="wf:${wf}"]`)!;
    const ring = node.querySelector('.tri-ring'), spin = ring?.getAnimations()[0];
    w.__f.push({
      t, live: node.querySelector('.tri-st')!.textContent!, ring: spin ? spin.playbackRate : null, fade: ring ? 1 - Number(getComputedStyle(ring).opacity) : 1,
      label: document.querySelector('[role="toolbar"][aria-label="workflow actions"] button')?.textContent ?? '',
      entry: line(entry, '.entry-line'), wire: line(wire, '.wire'),
    });
    requestAnimationFrame(tick);
  };
  requestAnimationFrame(tick);
}, { wf, entry, wire });
const frames = (page: Page) => page.evaluate(() => (window as unknown as { __f: Frame[] }).__f);

/** The most a line's drawn dashes moved in one frame beyond the steady speed, and its speed over each 100 ms. */
function drawn(f: Frame[], of: 'entry' | 'wire') {
  const v: number[] = []; let jump = 0, sum = 0, from: number | null = null;
  for (let i = 1; i < f.length; i++) {
    const a = f[i - 1]![of], b = f[i]![of];
    if (!a || !b) { sum = 0; from = null; continue; }
    from ??= f[i - 1]!.t;
    const d = ((((a.off - b.off + 5.5) % 11) + 11) % 11) - 5.5; // the offset runs 0 → -11
    jump = Math.max(jump, Math.abs(d) - STEADY * (f[i]!.t - f[i - 1]!.t) / 1000);
    sum += d;
    if (f[i]!.t - from >= 100) { v.push(sum / ((f[i]!.t - from) / 1000)); sum = 0; from = null; }
  }
  return { v, jump };
}
/** Every frame: the line shows its dashes exactly while the ring shows, at the ring's own rate. */
function asRing(f: Frame[], what: string) {
  for (const of of ['entry', 'wire'] as const) {
    const off = f.filter((x) => (x.ring ?? null) !== (x[of]?.rate ?? null));
    expect(off.map((x) => ({ ring: x.ring, line: x[of]?.rate ?? null })), `${what}: the ${of} line is not at the ring's speed`).toEqual([]);
  }
}

async function open(page: Page, state: { running: string[] }, wf: string) {
  await page.routeWebSocket('**/api/hubs/liveness', (ws) => { ws.close(); });
  await page.route('**/api/v1/orchestration/live', async (route) => {
    if (route.request().method() !== 'GET') return route.fallback();
    const answer = await route.fetch();
    return route.fulfill({ response: answer, json: [...((await answer.json()) as string[]), ...state.running] });
  });
  await page.route(/\/orchestration\/(start|stop)$/, (route) => {
    state.running = [...state.running.filter((x) => x !== wf), ...(route.request().url().endsWith('start') ? [wf] : [])];
    return route.fulfill({ status: 204 });
  });
  await openAt(page, { x: 0, y: 0 }, 1);
}

test('58 · the entry arrow and the wire start, speed up, slow and come to rest with the ring, frame by frame', async ({ page }) => {
  const id = await seed(SEED), wf = id.W!, state = { running: [] as string[] };
  await open(page, state, wf);
  await selectWorkflowAlone(page, wf);
  const tb = toolbar(page, 'workflow'), ring = wfNode(page, wf).locator('.tri-ring');
  const start = tb.getByRole('button', { name: '▶ Start' }), stop = tb.getByRole('button', { name: '■ Stop' });
  const ids = [wf, `entry:${wf}:${id.A}`, `wire:${id.A}:${id.B}`] as const;
  await expect(start).toBeEnabled();

  await record(page, ...ids);
  await start.click();
  await expect(ring).toHaveAttribute('data-spin', 'steady', { timeout: 25_000 });
  await page.waitForTimeout(500);
  const up = await frames(page);
  asRing(up, 'start');
  expect(up.filter((f) => f.label.includes('Starting…')).every((f) => !f.wire && !f.entry), 'still while Starting…').toBe(true);
  for (const of of ['entry', 'wire'] as const) {
    const s = drawn(up, of);
    console.log(`up   ${of}`, s.v.map((x) => Math.round(x)).join(' '));
    expect(s.v[0]!, 'from rest').toBeLessThan(STEADY * 0.2 + STEP / 0.1);
    const last = s.v.slice(-6);
    expect(Math.abs(last.reduce((a, b) => a + b, 0) / last.length - STEADY), 'to the steady speed').toBeLessThan(2.5);
    expect(s.jump, 'no jump').toBeLessThan(STEP + 0.1);
  }

  await record(page, ...ids);
  await stop.click();
  await expect(ring).toHaveCount(0, { timeout: 25_000 });
  await page.waitForTimeout(200);
  const down = await frames(page);
  asRing(down, 'stop');
  for (const of of ['entry', 'wire'] as const) {
    const s = drawn(down, of);
    console.log(`down ${of}`, s.v.slice(-26).map((x) => Math.round(x)).join(' '));
    expect(Math.abs(s.v.at(-1)!), 'comes to rest').toBeLessThan(0.5);
    expect(s.jump, 'no jump').toBeLessThan(STEP + 0.1);
    // as the ring fades the gaps close: the last dashes are nearly the solid line
    const last = down.filter((f) => f[of]).at(-1)!;
    const gap = parseFloat(last[of]!.dash.split(/[ ,]+/)[1]!);
    expect(Math.abs(gap - 4 * (1 - last.fade)), `gap ${gap} at fade ${last.fade}`).toBeLessThan(0.2);
    expect(gap).toBeLessThan(1);
  }
});

test('58 · a wire another running workflow also fires keeps its steady speed; reduced motion shows still dashes', async ({ page }) => {
  const id = await seed(SEED), wf = id.W!, state = { running: [id.V!, wf] };
  await open(page, state, wf);
  const ring = wfNode(page, wf).locator('.tri-ring');
  await expect(ring).toHaveAttribute('data-spin', 'steady', { timeout: 25_000 });
  await record(page, wf, `entry:${wf}:${id.A}`, `wire:${id.A}:${id.B}`);
  state.running = [id.V!];
  await expect(ring).toHaveCount(0, { timeout: 25_000 });
  const f = await frames(page);
  expect(f.every((x) => x.wire?.rate === 1 && /^7px, 4px$/.test(x.wire.dash)), 'the shared wire never slows').toBe(true);
  expect(f.some((x) => x.entry && x.entry.rate > 0.2 && x.entry.rate < 0.8), "the stopped one's own arrow does").toBe(true);

  await page.emulateMedia({ reducedMotion: 'reduce' });
  state.running = [];
  await expect(wireEdge(page, id.A!, id.B!).locator('.wire')).not.toHaveClass(/\brunning\b/, { timeout: 25_000 });
  state.running = [wf];
  const arrow = entryEdge(page, wf, id.A!).locator('.entry-line');
  await expect(arrow).toHaveClass(/\brunning\b/, { timeout: 25_000 });
  expect(await arrow.evaluate((e) => ({ n: e.getAnimations().length, dash: getComputedStyle(e).strokeDasharray }))).toEqual({ n: 0, dash: '7px, 4px' });
});
