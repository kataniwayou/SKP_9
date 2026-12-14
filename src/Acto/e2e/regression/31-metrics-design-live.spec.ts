import { mkdirSync, writeFileSync } from 'node:fs';
import { resolve } from 'node:path';
import type { Page } from '@playwright/test';
import { test, expect } from '../fixtures';
import {
  EXPANDER, allSteps, childTab, clickEmptyBoard, dragBy, drawWire, flowPos, inspector, openAt, openFitted, outLine, pickStep, save, selectWorkflowAlone, showStep, stNode, tab, toolbar,
  waitLoaded, wireEdge,
} from '../helpers';
import { setMetrics } from '../layersMenu';
import { chipFor, chipOf, chips, chipText, metricsTab, nextBoardPoll } from '../metrics';
import { oracle } from '../prom';
import { seed } from '../seed';
import { getJson, stopAndWait, type Row } from '../stack';

// Regression 31 (user, 2026-12-14): the Metrics overlay blocks nothing (spec §2.1) and sits where it should on real cards.
//   D1. every design action with Metrics on, on e2e- rows: pick, toolbar under the chips, copy/paste a draft (no chip),
//       move, wire, delete, undo, redo, push; the real chips stay as they were.
//   D2. an e2e- workflow: Start makes its steps' chips, Stop takes them away (spec §2.2, §5.1).
//   D3. read only, the real chain at zoom 1: each chip's right edge 6 px before the entrance handle, at its height; a
//       raised chip's leader from the chip down to the wire (spec §5.2). A screenshot for the eye.
// Evidence: test-results/regression-31-evidence.json, test-results/regression-31-chips.png. Live only (ACTO_E2E_LIVE=1);
// Start/Stop only of the e2e- workflow. Plan: docs/superpowers/plans/2026-12-14-acto-metrics-e2e.md (Task 7).

test.skip(process.env.ACTO_E2E_LIVE !== '1', 'the live run: set ACTO_E2E_LIVE=1');
test.use({ actionTimeout: 60_000 });
test.describe.configure({ mode: 'serial' });

const P = 'e2e-r31';
const CRON = '*/10 * * * * *';
const evidence: Record<string, unknown> = {};
const writeEvidence = () => {
  const dir = resolve(process.cwd(), 'test-results');
  mkdirSync(dir, { recursive: true });
  writeFileSync(resolve(dir, 'regression-31-evidence.json'), JSON.stringify(evidence, null, 2));
};
/** step → processor of every chip, read in one go. */
const chipMap = (page: Page) => chips(page).evaluateAll((cs) => cs.map((c) => `${c.getAttribute('data-step')}→${c.getAttribute('data-processor')}`).sort());

/** e2e-r31-wf → s1 (archive-expander, as spec 29), and s2 on the same processor in no workflow: an expander's output is
 *  not an expander's input, so the two are not wired (Start would refuse the edge). s1 stands 40 px after the triangle (120
 *  wide), under the 60 px that raises a chip (spec §5.2), so a running s1's chip sits over the gap beside its toolbar. */
async function seedChain() {
  return seed({
    steps: [
      { key: 's1', name: `${P}-s1`, at: { x: 200, y: 60 }, processor: EXPANDER },
      { key: 's2', name: `${P}-s2`, at: { x: 600, y: 60 }, processor: EXPANDER },
    ],
    payloads: [{ key: 'p1', step: 's1', payload: '{"maxDepth": 2}' }],
    workflows: [{ key: 'wf', name: `${P}-wf`, at: { x: 40, y: 60 }, entry: ['s1'], payloads: ['p1'], entryCrons: { s1: CRON } }],
  });
}

test('31 · D1 every design action works with Metrics on', async ({ page }) => {
  const id = await seedChain();
  await openAt(page);
  await setMetrics(page, true, 5);
  await nextBoardPoll(page);
  const realChips = await chipMap(page);
  expect(realChips.length, 'the real workflows have chips').toBeGreaterThan(0);
  await expect(chipOf(page, id.s1!), 'a stopped workflow has no chip').toHaveCount(0);
  await expect(chipOf(page, id.s2!)).toHaveCount(0);

  // copy and paste a draft (the toolbar under a chip is checked in D2, on a running step whose chip is raised)
  await pickStep(page, id.s1!);
  const copy = toolbar(page, 'step').getByRole('button', { name: 'Copy' });
  await copy.click();
  await expect(outLine(page, 'Copied 1 step')).toHaveCount(1);
  const before = await allSteps(page).count();
  await page.keyboard.press('Control+v');
  await expect(allSteps(page)).toHaveCount(before + 1);
  const draft = page.locator('.react-flow__node-step').filter({ hasText: `${P}-s1-2` });
  await expect(draft).toHaveCount(1);
  const draftId = (await draft.getAttribute('data-id'))!.replace(/^st:/, '');
  await nextBoardPoll(page);
  await expect(chipOf(page, draftId), 'a draft step has no chip').toHaveCount(0);

  // move, wire, delete, undo, redo
  const was = await flowPos(stNode(page, id.s2!));
  await dragBy(page, stNode(page, id.s2!), 80, 0);
  await expect.poll(async () => (await flowPos(stNode(page, id.s2!))).x).toBeGreaterThan(was.x + 40);
  await drawWire(page, stNode(page, id.s2!), draft);
  await expect(wireEdge(page, id.s2!, draftId)).toHaveCount(1);
  await showStep(page, draftId);
  await toolbar(page, 'step').getByRole('button', { name: 'Delete', exact: true }).click();
  await expect(stNode(page, draftId)).toHaveCount(0);
  await page.keyboard.press('Control+z');
  await expect(stNode(page, draftId)).toHaveCount(1);
  await page.keyboard.press('Control+y');
  await expect(stNode(page, draftId)).toHaveCount(0);

  // push: the move is stored; the real chips are as they were
  await save(page);
  const s2 = (await getJson<Row[]>('/steps')).find((s) => s.id === id.s2)!;
  expect(s2.boardX as number).toBeGreaterThan((was.x as number) + 40);
  await nextBoardPoll(page);
  await nextBoardPoll(page);
  expect(await chipMap(page), 'the real chips after the push').toEqual(realChips);
  evidence.d1 = { realChips, draftId };
  writeEvidence();
});

test('31 · D2 Start makes a chip, Stop takes it away', async ({ page }) => {
  test.setTimeout(5 * 60_000);
  const id = await seedChain();
  await openAt(page);
  await setMetrics(page, true, 5);
  await nextBoardPoll(page);
  const realChips = await chipMap(page);

  // a failure after Start must not leave the e2e- workflow firing into the real archive-expander
  const tries: unknown[] = [];
  const hits: { name: string; meets: boolean }[] = [];
  let match: unknown = null, chipBox: unknown = null;
  try {
    await selectWorkflowAlone(page, id.wf!);
    await toolbar(page, 'workflow').getByRole('button', { name: '▶ Start' }).click();
    await expect(outLine(page, `${P}-wf: Start requested`)).toHaveCount(1);
    await expect(chipOf(page, id.s1!)).toHaveCount(1, { timeout: 30_000 });
    await expect(chipOf(page, id.s2!), 's2 is in no workflow: no chip').toHaveCount(0);
    // its numbers are the processor's (shared with the real chain's expander): as Prometheus says at the poll
    for (let i = 0; i < 3 && !match; i++) {
      const t = await nextBoardPoll(page);
      const pid = (await chipOf(page, id.s1!).getAttribute('data-processor'))!;
      const [ui, o] = await Promise.all([chipText(chipOf(page, id.s1!)), oracle(pid, t)]);
      const { raised: _r, ...got } = ui;
      tries.push({ t, got, want: chipFor(o) });
      if (JSON.stringify(got) === JSON.stringify(chipFor(o))) match = { t, got };
    }
    expect(match, `the e2e- step's chip matches Prometheus: ${JSON.stringify(tries)}`).not.toBeNull();

    // the chip blocks nothing (spec §2.1): no leader takes the pointer, and a chip takes it only as a link (burst-trend design:
    // a click opens Processor › Metrics); and s1's raised chip, over the gap beside the triangle, stays clear of the picked
    // step's toolbar (spec §5.2): no button's box meets the chip's
    await expect(chipOf(page, id.s1!), 's1 is 40 px after the triangle: its chip is raised').toHaveAttribute('data-raised', 'true');
    const catching = await page.locator('[data-testid="entrance-chip"]:not(.link), .chip-leader')
      .evaluateAll((els) => els.filter((e) => getComputedStyle(e).pointerEvents !== 'none').map((e) => e.getAttribute('data-step')));
    expect(catching, 'leaders, and chips that are not links, that take the pointer').toEqual([]);
    await clickEmptyBoard(page);
    await pickStep(page, id.s1!);
    const buttons = toolbar(page, 'step').getByRole('button');
    await expect(buttons.first()).toBeVisible();
    const c = (await chipOf(page, id.s1!).boundingBox())!;
    chipBox = c;
    for (const btn of await buttons.all()) {
      const name = (await btn.innerText()).trim();
      const b = (await btn.boundingBox())!;
      const meets = b.x < c.x + c.width && c.x < b.x + b.width && b.y < c.y + c.height && c.y < b.y + b.height;
      hits.push({ name, meets });
      expect(meets, `the toolbar's ${name} is clear of the raised chip`).toBe(false);
    }

    await selectWorkflowAlone(page, id.wf!);
    await toolbar(page, 'workflow').getByRole('button', { name: '■ Stop' }).click();
    await expect.poll(async () => (await getJson<string[]>('/orchestration/live')).includes(id.wf!), { timeout: 60_000 }).toBe(false);
    await expect(chipOf(page, id.s1!), 'stopped: no chip').toHaveCount(0, { timeout: 15_000 });
    await expect(chipOf(page, id.s2!)).toHaveCount(0);
    expect(await chipMap(page), 'the real chips are as they were').toEqual(realChips);
  } finally {
    if ((await getJson<string[]>('/orchestration/live')).includes(id.wf!)) await stopAndWait(id.wf!).catch(() => null);
  }
  evidence.d2 = { tries, match, toolbar: hits, chipBox };
  writeEvidence();
});

test('31 · D4 a click on a chip picks its step and opens Processor › Metrics, without panning the board', async ({ page }) => {
  await openFitted(page);
  await setMetrics(page, true, 5);
  await nextBoardPoll(page);
  await clickEmptyBoard(page);
  const all = await chips(page).evaluateAll((els) => els.map((e) => e.getAttribute('data-step')!));
  expect(all.length, 'the real chain has chips').toBeGreaterThan(1);
  const view = () => page.locator('.react-flow__viewport').getAttribute('style');
  for (const step of [all[0]!, all[all.length - 1]!]) {
    const before = await view();
    await chipOf(page, step).click();
    await expect(stNode(page, step).locator('.node.sel'), `${step} is picked`).toHaveCount(1);
    await expect(tab(page, 'Processor')).toHaveAttribute('aria-selected', 'true');
    await expect(childTab(page, 'Processor', 'Metrics')).toHaveAttribute('aria-selected', 'true');
    await expect(metricsTab(page)).toBeVisible();
    await expect(metricsTab(page).locator('.mt-state')).toHaveText(/^METRICS · LIVE /);
    expect(await view(), 'the board did not pan or zoom').toBe(before);
    expect(await page.locator('.react-flow__node-step .node.sel').count(), 'only that step is picked').toBe(1);
  }
});

test('31 · D5 a drag that starts on a chip bends the wire under it; one undo takes it back', async ({ page }) => {
  await openFitted(page);
  await setMetrics(page, true, 5);
  await nextBoardPoll(page);
  const first = (await chips(page).first().getAttribute('data-step'))!;
  const at = await flowPos(stNode(page, first));
  await page.evaluate((v) => localStorage.setItem('acto.view', JSON.stringify(v)), { x: 500 - at.x, y: 300 - at.y, zoom: 1, selection: null });
  await page.reload();
  await waitLoaded(page);
  await nextBoardPoll(page);
  await clickEmptyBoard(page);

  // an on-screen chip beside its card (not raised), with a straight link wire into its step
  const vp = page.viewportSize()!;
  let pick: { step: string; wire: string } | null = null;
  for (const step of await chips(page).evaluateAll((cs) => cs.filter((c) => c.getAttribute('data-raised') !== 'true').map((c) => c.getAttribute('data-step')!))) {
    const c = await chipOf(page, step).boundingBox();
    if (!c || c.x < 0 || c.x + c.width > vp.width || c.y < 0 || c.y + c.height > vp.height) continue;
    const ids = await page.locator(`.react-flow__edge[data-id^="wire:"][data-id$=":${step}"]`).evaluateAll((es) =>
      es.filter((e) => e.querySelector('g.link-wire:not([data-bent="true"])')).map((e) => e.getAttribute('data-id')!));
    if (ids.length > 0) { pick = { step, wire: ids[0]! }; break; }
  }
  test.skip(pick === null, 'no unraised on-screen chip with a straight wire into its step');
  const wire = page.locator(`.react-flow__edge[data-id="${pick!.wire}"] g.link-wire`);
  const view = () => page.locator('.react-flow__viewport').getAttribute('style');
  const before = await view();

  await dragBy(page, chipOf(page, pick!.step), 0, 50);
  await expect(wire, 'the wire under the chip is bent').toHaveAttribute('data-bent', 'true');
  expect(await view(), 'the board did not pan').toBe(before);
  await expect(childTab(page, 'Processor', 'Metrics'), 'the drag did not open Metrics').toHaveCount(0);

  await inspector(page).getByRole('button', { name: 'Undo', exact: true }).click();
  await expect(wire, 'one undo straightens it').not.toHaveAttribute('data-bent', 'true');
  evidence.d5 = pick;
  writeEvidence();
});

test('31 · D3 the chip sits 6px before a real entrance handle', async ({ page }) => {
  await openFitted(page);
  await setMetrics(page, true, 5);
  await nextBoardPoll(page);
  const first = (await chips(page).first().getAttribute('data-step'))!;
  // zoom 1 on that step through the remembered view (nothing moves)
  const at = await flowPos(stNode(page, first));
  await page.evaluate((v) => localStorage.setItem('acto.view', JSON.stringify(v)), { x: 500 - at.x, y: 300 - at.y, zoom: 1, selection: null });
  await page.reload();
  await waitLoaded(page);
  await nextBoardPoll(page);

  const rows: unknown[] = [];
  const steps = await chips(page).evaluateAll((cs) => cs.map((c) => c.getAttribute('data-step')!));
  for (const step of steps) {
    const chip = chipOf(page, step);
    const handle = stNode(page, step).locator('.react-flow__handle.target').first();
    if (!(await chip.isVisible()) || !(await handle.isVisible())) continue;
    const c = (await chip.boundingBox())!, h = (await handle.boundingBox())!;
    if (c.x < 0 || c.x + c.width > page.viewportSize()!.width || c.y < 0 || c.y > page.viewportSize()!.height) continue;
    const raised = (await chip.getAttribute('data-raised')) === 'true';
    const hy = h.y + h.height / 2;
    expect(Math.abs(c.width - 50), `${step}: 50 px wide`).toBeLessThanOrEqual(0.5);
    if (!raised) {
      const gap = h.x - (c.x + c.width), dy = c.y + c.height / 2 - hy;
      rows.push({ step, raised, gap, dy });
      expect(Math.abs(gap - 6), `${step}: 6 px before its entrance handle (gap ${gap})`).toBeLessThanOrEqual(1);
      expect(Math.abs(dy), `${step}: at the handle's height (off ${dy})`).toBeLessThanOrEqual(1);
    } else {
      const l = (await page.locator(`.chip-leader[data-step="${step}"]`).boundingBox())!;
      rows.push({ step, raised, leaderTopOff: l.y - (c.y + c.height), leaderBottomOff: l.y + l.height - hy });
      expect(Math.abs(l.y - (c.y + c.height)), `${step}: the leader starts at the chip`).toBeLessThanOrEqual(1);
      expect(Math.abs(l.y + l.height - hy), `${step}: the leader ends on the wire`).toBeLessThanOrEqual(1);
    }
  }
  evidence.d3 = rows;
  writeEvidence();
  expect(rows.length, 'at least one chip measured on screen').toBeGreaterThan(0);
  const c = (await chipOf(page, first).boundingBox())!;
  const shot = { x: Math.max(0, c.x - 260), y: Math.max(0, c.y - 160), width: 760, height: 380 };

  await page.screenshot({ path: resolve(process.cwd(), 'test-results', 'regression-31-chips.png'), clip: shot });
});
