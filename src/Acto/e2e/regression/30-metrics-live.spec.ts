import { mkdirSync, writeFileSync } from 'node:fs';
import { resolve } from 'node:path';
import type { Page } from '@playwright/test';
import { test, expect } from '../fixtures';
import { childLabels, childTab, openFitted, pickStep, tab, waitLoaded } from '../helpers';
import { getJson, type Row } from '../stack';
import { closeLayers, intervalSelect, layersButton, layersPop, metricsTick, openLayers, setMetrics, storedLayers } from '../layersMenu';
import { chipFor, chipOf, chips, chipText, expectedChipSteps, metricsTab, nextBoardPoll, openMetricsTab, type ChipText } from '../metrics';
import { oracle, promAt, type Oracle } from '../prom';
import { exactNumber, rate } from '../../src/metrics/format';

// Regression 30 (user, 2026-12-14): "plan ui inhead e2e regression tests with real workflows and verify by prometheus and
// playwright". The Metrics overlay on the real running workflows, read only: what the chips and the Metrics tab show
// (Playwright) against what Prometheus holds (e2e/prom.ts, the spec's §4.4 queries at the app's own poll moment), while
// tools/simulate-endless-feed.py keeps the chain busy (npm run e2e:metrics). Nothing here writes; the only fakes are M4's
// page.route answers for a failing or empty Prometheus.
// Evidence: test-results/regression-30-evidence.json. Live only (ACTO_E2E_LIVE=1).
// Plan: docs/superpowers/plans/2026-12-14-acto-metrics-e2e.md. Spec: docs/superpowers/specs/2026-12-14-acto-metrics-overlay-design.md.

test.skip(process.env.ACTO_E2E_LIVE !== '1', 'the live run: set ACTO_E2E_LIVE=1');
test.use({ actionTimeout: 60_000 });
test.describe.configure({ mode: 'serial' });

const evidence: Record<string, unknown> = {};
const writeEvidence = () => {
  const dir = resolve(process.cwd(), 'test-results');
  mkdirSync(dir, { recursive: true });
  writeFileSync(resolve(dir, 'regression-30-evidence.json'), JSON.stringify(evidence, null, 2));
};

test('30 · M0 the /prom/ route answers as nginx does', async ({ baseURL }) => {
  const r = (p: string, init?: RequestInit) => fetch(`${baseURL}${p}`, init);
  expect((await r('/prom/-/ready')).status).toBe(200);
  const q = await r('/prom/api/v1/query?query=' + encodeURIComponent('count(pipeline_messages_consumed_total)'));
  expect(q.status).toBe(200);
  expect(((await q.json()) as { status: string }).status).toBe('success');
  expect((await r('/prom/api/v1/query_range?query=up&start=0&end=60&step=30')).status).toBe(200);
  expect((await r('/prom/api/v1/labels')).status).toBe(404);
  expect((await r('/prom/-/ready', { method: 'POST' })).status).toBe(405);
  expect((await promAt('count(pipeline_messages_consumed_total)', Date.now() / 1000)).length).toBe(1);
  evidence.m0 = { ok: true };
  writeEvidence();
});

/** Opens the board fitted to everything, with no Layers setting stored (Metrics off, 15 s). */
async function freshBoard(page: Page) {
  await openFitted(page);
  await page.evaluate(() => localStorage.removeItem('acto.layers'));
  await page.reload();
  await waitLoaded(page);
}
const stepIdOf = (dataId: string | null) => (dataId ?? '').replace(/^st:/, '');
const runningCards = async (page: Page) =>
  (await page.locator('.react-flow__node-step').filter({ has: page.locator('.node.running') }).evaluateAll((ns) => ns.map((n) => n.getAttribute('data-id'))))
    .map(stepIdOf).sort();
const chipSteps = async (page: Page) => (await chips(page).evaluateAll((cs) => cs.map((c) => c.getAttribute('data-step') ?? ''))).sort();

test('30 · M1 Layers ▾ and chips only on running saved steps', async ({ page }) => {
  await freshBoard(page);
  await expect(layersButton(page)).toHaveText('Layers · 0 ▾');
  await openLayers(page);
  await expect(metricsTick(page)).not.toBeChecked();
  await expect(intervalSelect(page)).toHaveValue('15');
  await closeLayers(page);
  await expect(chips(page)).toHaveCount(0);

  await setMetrics(page, true, 5);
  await expect(layersButton(page)).toHaveText('Layers · 1 ▾');
  await expect(layersButton(page), 'Esc gives the focus back to the button').toBeFocused();
  expect(await storedLayers(page)).toEqual({ metrics: true, intervalS: 5 });

  await nextBoardPoll(page);
  const running = await runningCards(page);
  const onChips = await chipSteps(page);
  const expected = await expectedChipSteps();
  expect(running.length, 'the real workflows run steps (tools/dev-up-after-restart.ps1)').toBeGreaterThan(0);
  expect(onChips, 'a chip on every running saved step and nowhere else').toEqual(running);
  for (const s of onChips) {
    expect(expected.has(s), `chip step ${s} is reached by a live workflow (BaseAPI)`).toBe(true);
    await expect(chipOf(page, s)).toHaveAttribute('data-processor', expected.get(s)!);
  }
  const allCards = (await page.locator('.react-flow__node-step').evaluateAll((ns) => ns.map((n) => n.getAttribute('data-id')))).map(stepIdOf);
  const unreached = allCards.filter((s) => !expected.has(s));
  for (const s of unreached) await expect(chipOf(page, s), `no chip on ${s}: no live workflow reaches it`).toHaveCount(0);

  await page.reload();
  await waitLoaded(page);
  await expect(layersButton(page)).toHaveText('Layers · 1 ▾');
  await expect.poll(() => chipSteps(page), { timeout: 30_000 }).toEqual(running);

  await setMetrics(page, false);
  await expect(layersButton(page)).toHaveText('Layers · 0 ▾');
  await expect(chips(page)).toHaveCount(0);
  evidence.m1 = { chipSteps: onChips, runningCards: running, unreached };
  writeEvidence();
});

/** Opens the board with Metrics on at 5 s and waits for the first poll's chips. */
async function metricsBoard(page: Page) {
  await freshBoard(page);
  await setMetrics(page, true, 5);
  await nextBoardPoll(page);
  await expect(chips(page).first()).toBeVisible();
}

test('30 · M2 each chip shows Prometheus\'s waiting and handled at the poll\'s moment', async ({ page }) => {
  await metricsBoard(page);
  const steps = await chipSteps(page);
  const pending = new Map(await Promise.all(steps.map(async (s) => [s, (await chipOf(page, s).getAttribute('data-processor'))!] as const)));
  const tries = new Map<string, unknown[]>();
  const matched: { step: string; processor: string; t: number; ui: ChipText; oracle: Oracle; polls: number }[] = [];
  for (let poll = 1; poll <= 3 && pending.size > 0; poll++) {
    const t = await nextBoardPoll(page);
    for (const [step, pid] of [...pending]) {
      const [ui, o] = await Promise.all([chipText(chipOf(page, step)), oracle(pid, t)]);
      const want = chipFor(o);
      const { raised: _r, ...got } = ui;
      tries.set(step, [...(tries.get(step) ?? []), { t, got, want }]);
      if (JSON.stringify(got) === JSON.stringify(want)) { matched.push({ step, processor: pid, t, ui, oracle: o, polls: poll }); pending.delete(step); }
    }
  }
  evidence.m2 = { matched, unmatched: Object.fromEntries([...pending.keys()].map((s) => [s, tries.get(s)])) };
  writeEvidence();
  expect([...pending.keys()], `chips that matched Prometheus on none of 3 polls: ${JSON.stringify(evidence.m2)}`).toEqual([]);

  expect(Math.max(...matched.map((m) => m.oracle.handled)), 'the feed drives a chip (npm run e2e:metrics)').toBeGreaterThan(0);
  // every number belongs to a processor (spec §4.2): chips of one processor say the same
  // read in one go, so a poll's re-render can't fall between two chips
  const faces = await chips(page).evaluateAll((cs) => cs.map((c) => [c.getAttribute('data-processor')!, c.textContent ?? ''] as const));
  const byProc = new Map<string, Set<string>>();
  for (const [pid, text] of faces) byProc.set(pid, (byProc.get(pid) ?? new Set()).add(text));
  for (const [pid, faces] of byProc) expect(faces.size, `the chips of processor ${pid} say the same`).toBe(1);
});

/** The chip step whose processor handles the most now (by the oracle), with its processor. */
async function busiestStep(page: Page): Promise<{ step: string; pid: string }> {
  const t = Date.now() / 1000;
  const rows = await Promise.all((await chipSteps(page)).map(async (step) => {
    const pid = (await chipOf(page, step).getAttribute('data-processor'))!;
    return { step, pid, handled: (await oracle(pid, t)).handled };
  }));
  rows.sort((a, b) => b.handled - a.handled);
  return rows[0]!;
}
const ROWS = ['keepingUp', 'busy', 'parked', 'failedSends', 'memory', 'restarts', 'gate'];

test('30 · M3 the Metrics tab: header, rows, raw numbers from Prometheus', async ({ page }) => {
  // Metrics off: Processor has no Metrics child
  await freshBoard(page);
  await setMetrics(page, true, 5);
  await nextBoardPoll(page);
  const { step, pid } = await busiestStep(page);
  await setMetrics(page, false);
  await pickStep(page, step);
  await tab(page, 'Processor').click();
  expect(await childLabels(page, 'Processor').allInnerTexts()).not.toContain('Metrics');

  await setMetrics(page, true, 5);
  await nextBoardPoll(page);
  await openMetricsTab(page, step);
  const mt = metricsTab(page);
  await expect(mt.locator('.mt-state')).toHaveText(/^METRICS · LIVE \d\d:\d\d:\d\d · EVERY 5S · LAST 15 MIN$/);
  const proc = await getJson<Row & { version: string }>(`/processors/${pid}`);
  await expect(mt.locator('.mt-name')).toHaveText(`${proc.name} ${proc.version}`);

  // raw numbers and the copies at one poll's moment, up to 3 polls
  const tries: unknown[] = [];
  let matched: { t: number; o: Oracle; raw: string[]; head: string } | null = null;
  for (let poll = 1; poll <= 3 && !matched; poll++) {
    const t = await nextBoardPoll(page);
    const [raw, head, o] = await Promise.all([
      mt.locator('.mt-raw-lines > div').allInnerTexts(), mt.locator('.mt-head > .mt-sub').innerText(), oracle(pid, t),
    ]);
    const arrow = o.waiting > 0 ? (o.trend > 0 && (o.rise === null || o.rise > 0) ? ' ↑' : o.trend < 0 ? ' ↓' : '') : '';
    const want = [
      `waiting ${exactNumber(o.waiting)}${arrow} · consumers ${exactNumber(o.consumers)}`,
      `in ${rate(o.handled, false)} · out ${rate(o.out, false)}`,
    ];
    const copies = `${o.copies} ${o.copies === 1 ? 'copy' : 'copies'} running`;
    tries.push({ t, raw, head, want, copies });
    if (raw[0] === want[0] && raw[1] === want[1] && head.startsWith(copies)) matched = { t, o, raw, head };
  }
  evidence.m3 = { step, processor: pid, tries };
  writeEvidence();
  expect(matched, `the tab's raw numbers and copies match Prometheus on one of 3 polls: ${JSON.stringify(tries)}`).not.toBeNull();
  expect(matched!.raw[2]).toMatch(/^queue wait p95 (\d+ms|\d+(\.\d)?s|\d+m|\d+h \d+m|\d+d|over 5m|–) · work p95 .+$/);

  // problem rows first; the seven rows once each
  const order = await mt.locator('.mt-row').evaluateAll((rs) => rs.map((r) => ({ id: r.getAttribute('data-row'), problem: !!r.querySelector('.mt-dot[aria-label="problem"]') })));
  expect(order.map((r) => r.id).sort()).toEqual([...ROWS].sort());
  const firstOk = order.findIndex((r) => !r.problem);
  expect(order.slice(firstOk === -1 ? order.length : firstOk).every((r) => !r.problem), `problem rows first: ${JSON.stringify(order)}`).toBe(true);
  // every real running workflow here runs several chip steps, so the step has a rank
  await expect(mt.locator('.mt-rank')).toHaveText(/^(Slowest|\d+(st|nd|rd|th) slowest) of \d+ steps in .+$/);
  // the sparklines: the 15-minute series read for the tab
  await expect(mt.locator('.mt-spark polyline')).toHaveCount(2, { timeout: 15_000 });
  // the tab is inside something that scrolls (spec §6.1)
  expect(await mt.evaluate((el) => {
    for (let p = el.parentElement; p; p = p.parentElement) if (/(auto|scroll)/.test(getComputedStyle(p).overflowY)) return true;
    return false;
  }), 'the Metrics tab scrolls when taller than the Inspector').toBe(true);
  evidence.m3 = { step, processor: pid, tries, rowOrder: order, rank: await mt.locator('.mt-rank').innerText() };
  writeEvidence();
});

const chipFaces = (page: Page) => chips(page).evaluateAll((cs) => cs.map((c) => ({
  step: c.getAttribute('data-step'), text: c.textContent ?? '',
  tones: [...c.querySelectorAll('[class*="tone-"]')].map((s) => /tone-(\w+)/.exec(s.className)?.[1]),
})));
/** Counts the conclusion's calls to the model from now on. */
function countModelCalls(page: Page) {
  const calls: number[] = [];
  page.on('request', (r) => { if (r.method() === 'POST' && new URL(r.url()).pathname === '/ai/chat/completions') calls.push(Date.now()); });
  return calls;
}
const EMPTY_VECTOR = { status: 'success', data: { resultType: 'vector', result: [] } };

// The only fakes in this spec: a failing and an empty Prometheus can't be made on a shared cluster, so the app's own /prom/
// requests are answered by page.route here. Everything else is the real thing.
test('30 · M4 stale, no data and no Prometheus', async ({ page }) => {
  // stale: a failed poll keeps the last values, grey; the tab says since when; no problem dots; Refresh disabled
  await metricsBoard(page);
  const { step } = await busiestStep(page);
  await openMetricsTab(page, step);
  await nextBoardPoll(page);
  const before = await chipFaces(page);
  await page.route('**/prom/api/v1/query?**', (r) => r.abort());
  const mt = metricsTab(page);
  await expect(mt.locator('.mt-state')).toHaveText(/^METRICS · STALE SINCE \d\d:\d\d:\d\d · EVERY 5S · LAST 15 MIN$/, { timeout: 15_000 });
  await expect.poll(async () => (await chipFaces(page)).every((c) => c.tones.every((t) => t === 'grey')), { timeout: 15_000 }).toBe(true);
  const stale = await chipFaces(page);
  expect(stale.map((c) => [c.step, c.text]), 'stale chips keep the last values').toEqual(before.map((c) => [c.step, c.text]));
  await expect(mt.locator('.mt-dot[aria-label="problem"]')).toHaveCount(0);
  await expect(mt.locator('.mt-concl .cb-btn')).toBeDisabled();
  await page.unroute('**/prom/api/v1/query?**');
  await expect(mt.locator('.mt-state')).toHaveText(/^METRICS · LIVE /, { timeout: 15_000 });
  await expect.poll(async () => (await chipFaces(page)).some((c) => c.tones.some((t) => t !== 'grey')), { timeout: 15_000 }).toBe(true);
  evidence.m4stale = { step, before, stale };

  // no data: an empty answer gives – / – everywhere and no model call
  await page.route('**/prom/api/v1/query?**', (r) => r.fulfill({ json: EMPTY_VECTOR }));
  await page.reload();
  await waitLoaded(page);
  const calls = countModelCalls(page);
  await nextBoardPoll(page);
  const empties = await chipFaces(page);
  expect(empties.length, 'the chips are there with no data, not gone').toBe(before.length);
  for (const c of empties) {
    expect(c.text, `no data on ${c.step}`).toBe('––');
    expect(c.tones).toEqual(['grey', 'grey']);
  }
  await openMetricsTab(page, step);
  await expect(mt.locator('.mt-big .mt-sub').first()).toHaveText('no reading for this processor');
  await expect(mt.locator('.mt-rank')).toHaveCount(0);
  await expect(mt.locator('.mt-concl')).toContainText('No conclusion: there are no readings to explain.');
  await nextBoardPoll(page);
  await nextBoardPoll(page);
  expect(calls.length, 'no model call without readings').toBe(0);
  await page.unroute('**/prom/api/v1/query?**');

  // no Prometheus: the tick is disabled and says why while Metrics is off; a stored "on" counts 0 and can still be cleared
  await page.route('**/prom/-/ready', (r) => r.fulfill({ status: 503, body: '' }));
  await page.evaluate(() => localStorage.setItem('acto.layers', JSON.stringify({ metrics: false, intervalS: 5 })));
  await page.reload();
  await waitLoaded(page);
  await openLayers(page);
  await expect(metricsTick(page)).toBeDisabled();
  await expect(layersPop(page).locator('label.show-it').first()).toHaveAttribute('title', 'No Prometheus: Metrics needs PROMETHEUS_URL');
  await closeLayers(page);
  await page.evaluate(() => localStorage.setItem('acto.layers', JSON.stringify({ metrics: true, intervalS: 5 })));
  await page.reload();
  await waitLoaded(page);
  await expect(layersButton(page)).toHaveText('Layers · 0 ▾');
  await page.waitForTimeout(6_000);
  await expect(chips(page)).toHaveCount(0);
  await openLayers(page);
  await expect(metricsTick(page)).toBeEnabled();
  await closeLayers(page);
  writeEvidence();
});

test('30 · M5 the conclusion: once on opening, again only on Refresh', async ({ page }) => {
  test.setTimeout(8 * 60_000);
  const configured = (await page.request.get('/ai/config')).status() === 200;
  evidence.m5 = { configured };
  await metricsBoard(page);
  const { step, pid } = await busiestStep(page);
  const calls = countModelCalls(page);
  const chat = page.locator('[data-panel="chat"]');
  const chatHidden = async () => ((await chat.count()) === 0 ? null : chat.evaluate((el) => el.hasAttribute('hidden')));
  const chatBefore = await chatHidden();
  await openMetricsTab(page, step);
  const concl = metricsTab(page).locator('.mt-concl');

  if (!configured) {
    await expect(concl.locator('.cb-error')).toContainText('The chat is not configured', { timeout: 30_000 });
    await expect(concl.getByRole('button', { name: 'Try again' })).toBeEnabled();
    expect(calls.length, 'no model: nothing reaches /ai/chat/completions').toBe(0);
    evidence.m5 = { configured, step, processor: pid, error: await concl.locator('.cb-error').innerText() };
    writeEvidence();
    return;
  }

  // written once on opening
  await expect(concl.locator('.cb-text')).not.toBeEmpty({ timeout: 90_000 });
  const first = await concl.locator('.cb-text').innerText();
  const when1 = await concl.locator('.cb-when').innerText();
  expect(when1).toMatch(/^updated \d\d:\d\d:\d\d · just now$/);
  for (let i = 0; i < 3; i++) await nextBoardPoll(page);
  expect(calls.length, 'polls write nothing').toBe(1);

  // Refresh writes again, and never opens the chat pane
  await concl.getByRole('button', { name: 'Refresh', exact: true }).click();
  // while the model writes: the toolbar's spinner on the button, "Refreshing…", disabled; gone once the text is back
  const busy = concl.getByRole('button', { name: /Refreshing…/ });
  await expect(busy).toBeDisabled();
  await expect(busy.locator('.spin')).toHaveText('◌');
  await expect.poll(() => calls.length).toBe(2);
  await expect(concl.locator('.cb-when')).not.toHaveText(when1, { timeout: 90_000 });
  await expect(concl.locator('.cb-btn .spin')).toHaveCount(0);
  await expect(concl.getByRole('button', { name: 'Refresh', exact: true })).toBeEnabled();
  await expect(concl.locator('.cb-text')).not.toBeEmpty();
  const second = await concl.locator('.cb-text').innerText();
  expect(await chatHidden(), 'Refresh leaves the chat pane as it was').toBe(chatBefore);

  // the hint once the readings move (the feed keeps them moving); it refreshes nothing
  await expect(concl.locator('.cb-hint')).toHaveText('readings have changed since this was written', { timeout: 150_000 });
  expect(calls.length, 'the hint writes nothing').toBe(2);

  // leaving the tab and coming back writes once more
  await tab(page, 'Step').click();
  await tab(page, 'Processor').click();
  await childTab(page, 'Processor', 'Metrics').click();
  await expect.poll(() => calls.length, { timeout: 30_000 }).toBe(3);
  evidence.m5 = { configured, step, processor: pid, calls: calls.length, texts: [first, second] };
  writeEvidence();
});
