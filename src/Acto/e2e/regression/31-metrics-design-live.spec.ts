import { mkdirSync, writeFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { test, expect } from '../fixtures';
import {
  EXPANDER, allSteps, dragBy, drawWire, flowPos, openAt, outLine, pickStep, save, selectWorkflowAlone, showStep, stNode, toolbar, wireEdge,
} from '../helpers';
import { setMetrics } from '../layersMenu';
import { anyChip, hasMetricsChild, metricsTab, nextBoardPoll, openMetricsTab, rawFor } from '../metrics';
import { oracle } from '../prom';
import { seed } from '../seed';
import { getJson, stopAndWait, type Row } from '../stack';

// Regression 31 (user, 2026-12-14): the Metrics overlay blocks nothing (spec §2.1). No chip on the board [user, 2026-12-17]:
//   D1. every design action with Metrics on, on e2e- rows: pick, copy/paste a draft (no Metrics tab), move, wire, delete,
//       undo, redo, push; no chip ever drawn.
//   D2. an e2e- workflow: Start gives its step Processor › Metrics (numbers as Prometheus says), Stop takes it away
//       (spec §2.2).
// Evidence: test-results/regression-31-evidence.json. Live only (ACTO_E2E_LIVE=1); Start/Stop only of the e2e- workflow.
// Plan: docs/superpowers/plans/2026-12-14-acto-metrics-e2e.md (Task 7).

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

/** e2e-r31-wf → s1 (archive-expander, as spec 29), and s2 on the same processor in no workflow: an expander's output is
 *  not an expander's input, so the two are not wired (Start would refuse the edge). */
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
  await expect(anyChip(page), 'no chip on the board').toHaveCount(0);

  // copy and paste a draft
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
  await expect(anyChip(page)).toHaveCount(0);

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

  // push: the move is stored; still no chip
  await save(page);
  const s2 = (await getJson<Row[]>('/steps')).find((s) => s.id === id.s2)!;
  expect(s2.boardX as number).toBeGreaterThan((was.x as number) + 40);
  await nextBoardPoll(page);
  await expect(anyChip(page)).toHaveCount(0);
  evidence.d1 = { draftId };
  writeEvidence();
});

test('31 · D2 Start gives the step Processor › Metrics, Stop takes it away', async ({ page }) => {
  test.setTimeout(5 * 60_000);
  const id = await seedChain();
  await openAt(page);
  await setMetrics(page, true, 5);
  await nextBoardPoll(page);
  // archive-expander also runs in the real chain, so s1/s2 may show its tab already; the e2e- step's own presence is what
  // Start and Stop change only when the real chain does not run it
  const shared = await hasMetricsChild(page, id.s1!);

  // a failure after Start must not leave the e2e- workflow firing into the real archive-expander
  const tries: unknown[] = [];
  let match: unknown = null;
  try {
    await selectWorkflowAlone(page, id.wf!);
    await toolbar(page, 'workflow').getByRole('button', { name: '▶ Start' }).click();
    await expect(outLine(page, `${P}-wf: Start requested`)).toHaveCount(1);
    await expect.poll(() => hasMetricsChild(page, id.s1!), { timeout: 30_000 }).toBe(true);
    // the tab's numbers are the processor's: as Prometheus says at the poll
    await openMetricsTab(page, id.s1!);
    const pid = (await getJson<Row[]>('/steps')).find((r) => r.id === id.s1)!.processorId as string;
    for (let i = 0; i < 3 && !match; i++) {
      const t = await nextBoardPoll(page);
      const [raw, o] = await Promise.all([metricsTab(page).locator('.mt-raw-lines > div').allInnerTexts(), oracle(pid, t)]);
      const want = rawFor(o);
      tries.push({ t, raw: raw.slice(0, 2), want });
      if (raw[0] === want[0] && raw[1] === want[1]) match = { t, raw };
    }
    expect(match, `the e2e- step's tab matches Prometheus: ${JSON.stringify(tries)}`).not.toBeNull();
    await expect(anyChip(page), 'no chip on the board while it runs').toHaveCount(0);

    await selectWorkflowAlone(page, id.wf!);
    await toolbar(page, 'workflow').getByRole('button', { name: '■ Stop' }).click();
    await expect.poll(async () => (await getJson<string[]>('/orchestration/live')).includes(id.wf!), { timeout: 60_000 }).toBe(false);
    await expect.poll(() => hasMetricsChild(page, id.s1!), { timeout: 15_000, message: 'stopped: back to as it was' }).toBe(shared);
  } finally {
    if ((await getJson<string[]>('/orchestration/live')).includes(id.wf!)) await stopAndWait(id.wf!).catch(() => null);
  }
  evidence.d2 = { shared, tries, match };
  writeEvidence();
});
