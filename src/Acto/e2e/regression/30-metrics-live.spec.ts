import { mkdirSync, writeFileSync } from 'node:fs';
import { resolve } from 'node:path';
import type { Page } from '@playwright/test';
import { test, expect } from '../fixtures';
import { openFitted, waitLoaded } from '../helpers';
import { closeLayers, intervalSelect, layersButton, metricsTick, openLayers, setMetrics, storedLayers } from '../layersMenu';
import { chipOf, chips, expectedChipSteps, nextBoardPoll } from '../metrics';
import { promAt } from '../prom';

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
