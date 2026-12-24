import type { Page } from '@playwright/test';
import { test, expect } from '../fixtures';
import {
  CRON, RECORDER, accepts, centreOf, expectEvidence, expectRouteFollowsConditions, expectToFail, lineOnPoints, maxGap, pt, routeFrom, type WireSpec,
} from '../complex';
import { clickEmptyBoard, flowPos, openAt, out, outLine, selectWorkflowAlone, stNode, toolbar, unsavedCount, wfNode, wireEdge } from '../helpers';
import { seed } from '../seed';
import { getJson, orchestrate, settledLogs, stopAndWait, type LogRecord } from '../stack';

// Regression 51 (plan docs/superpowers/plans/2026-12-25-acto-cleanup-and-regression-since-12-17.md, Task 4) [user, 2026-12-24:
// "need to tests false positive too"]. Two kinds: the UI must not claim what the backend refused (F1-F4, live), and every reader
// the regression trusts must be able to say no (N0-N4): a check that cannot fail proves nothing.

const rec = (fmt: string, attrs: Record<string, string>, service = 'orchestrator'): LogRecord =>
  ({ at: 0, attributes: { '{OriginalFormat}': fmt, ...attrs }, body: fmt, service, level: 'Information', raw: null });

test.describe('51 · readers that can say no (no stack needed)', () => {
  test('N0 · the condition oracle is the table of src/model/entryConditions.ts', () => {
    const R = ['Completed', 'Failed', 'Cancelled'] as const;
    const table = [1, 2, 3, 4, 5].map((c) => R.map((r) => accepts(c, r)));
    expect(table).toEqual([
      [true, false, false],   // Completed
      [false, true, false],   // Failed
      [false, false, true],   // Cancelled
      [true, true, true],     // Always
      [false, false, false],  // Never
    ]);
    expect(() => accepts(9, 'Completed')).toThrow();
  });

  test('N1 · the route check refuses a hand-off its condition forbids, and a missing one its condition demands', async () => {
    const recs = [
      rec('the entry step completed with {Result}', { StepId: 'x', Result: 'Completed' }),
      rec('handed off to {NextStepId} on {NextProcessorId} with {NextEntryId}', { StepId: 'x', NextStepId: 'xc', CorrelationId: 'c1' }),
    ];
    const ids = { X: 'x', XC: 'xc', XF: 'xf' };
    const route = routeFrom(recs);
    const right: WireSpec[] = [{ from: 'X', to: 'XC', fromPt: 0, toPt: 2, cond: 1 }, { from: 'X', to: 'XF', fromPt: 1, toPt: 3, cond: 2 }];
    expect(expectRouteFollowsConditions(route, right, ids)).toEqual({ 'X->XC': 'taken ×1', 'X->XF': 'refused ×0' });
    // the same records against a Never target: the hand-off happened, so the check must fail
    await expectToFail(() => expectRouteFollowsConditions(route, [{ ...right[0]!, cond: 5 }], ids), 'a hand-off into a Never step');
    // a Failed-only target that did get the hand-off it refuses, and an Always target that never got its hand-off
    await expectToFail(() => expectRouteFollowsConditions(route, [{ ...right[0]!, cond: 2 }], ids), 'a hand-off a Failed condition refuses');
    await expectToFail(() => expectRouteFollowsConditions(route, [{ ...right[1]!, cond: 4 }], ids), 'an Always step left without its hand-off');
  });

  test('N2 · an empty window is no evidence, never a pass', async () => {
    await expectToFail(() => expectEvidence([], 'dispatches in an empty window'), 'zero records');
    await expectToFail(() => expectEvidence([1], 'two dispatches', 2), 'one record where two are needed');
    expect(() => expectEvidence([1, 2], 'two dispatches', 2)).not.toThrow();
    // and expectToFail itself fails on a check that passes
    await expect(expectToFail(() => undefined, 'a passing check')).rejects.toThrow(/false positive/);
  });
});

// ── live: the UI claims nothing the backend refused, and the live readers can say no ────────────────────────────────────
const PERIOD_MS = 10_000;
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
const dispatches = async (wf: string, from: number, to: number) =>
  (await settledLogs({ 'attributes.WorkflowId': wf }, from, to, { settleOnEmpty: true })).filter((r) => r.attributes['{OriginalFormat}'] === 'dispatched an entry step');
/** A drag from `from` held over `to`'s middle: the cursor the board shows there, then released. */
async function dragAndRead(page: Page, from: import('@playwright/test').Locator, to: import('@playwright/test').Locator) {
  const a = await centreOf(from), b = await centreOf(to);
  await page.mouse.move(a.x, a.y); await page.waitForTimeout(150);
  await page.mouse.down();
  // out first, then onto the target: a drag back onto its own start point must leave it to start drawing
  await page.mouse.move(a.x + 60, a.y + 40, { steps: 6 });
  await page.mouse.move(b.x, b.y, { steps: 12 }); await page.waitForTimeout(150);
  const cursor = await to.evaluate((e) => getComputedStyle(e).cursor);
  await page.mouse.up();
  await clickEmptyBoard(page);
  return cursor;
}

test.describe('51 · live: nothing claimed that the backend refused', () => {
  test.skip(process.env.ACTO_E2E_LIVE !== '1', 'the live run: set ACTO_E2E_LIVE=1');
  test.use({ actionTimeout: 60_000 });

  test('F1 · a cycle is refused at Start and nothing runs (ES)', async ({ page }) => {
    test.setTimeout(4 * 60_000);
    const id = await seed({
      steps: [
        { key: 'A', name: 'e2e-r51-cyc-A', at: { x: 300, y: 40 }, processor: RECORDER, next: ['B'] },
        { key: 'B', name: 'e2e-r51-cyc-B', at: { x: 640, y: 40 }, processor: RECORDER, next: ['A'] },
      ],
      workflows: [{ key: 'W', name: 'e2e-r51-cyc-W', at: { x: 0, y: 40 }, entry: ['A'], entryCrons: { A: CRON } }],
    });
    await openAt(page);
    const t0 = Date.now();
    await selectWorkflowAlone(page, id.W!);
    await toolbar(page, 'workflow').getByRole('button', { name: '▶ Start' }).click();
    await expect(wfNode(page, id.W!).locator('.tri-problems'), 'the refusal sets the problem count').toBeVisible();
    await expect(outLine(page, /cycle/i).first()).toBeVisible();
    await expect(wfNode(page, id.W!).locator('.tri.running'), 'no running ring for a refused Start').toHaveCount(0);
    await sleep(2.5 * PERIOD_MS);
    expect(await getJson<string[]>('/orchestration/live')).not.toContain(id.W);
    expect(await dispatches(id.W!, t0, Date.now()), 'a refused workflow never dispatches').toHaveLength(0);
  });

  test('F2 + F3 · refused connections leave nothing; a press on an input point is no drag', async ({ page }) => {
    const id = await seed({
      steps: [
        { key: 'A', name: 'e2e-r51-con-A', at: { x: 300, y: 60 }, processor: RECORDER, next: ['B'] },
        { key: 'B', name: 'e2e-r51-con-B', at: { x: 680, y: 60 }, processor: RECORDER },
      ],
      workflows: [{ key: 'W', name: 'e2e-r51-con-W', at: { x: 0, y: 60 }, entry: ['A'] }],
    });
    await openAt(page);
    const A = stNode(page, id.A!), B = stNode(page, id.B!), W = wfNode(page, id.W!);
    const edges = () => page.locator('.react-flow__edge').count();
    const [e0, u0] = [await edges(), await unsavedCount(page)];
    // A's p0 is an output (A→B); B's p2 an input. Refused: onto an output point, onto the start point itself, a step onto the circle
    type L = import('@playwright/test').Locator;
    const tries: Array<[string, L, L, L]> = [
      ['B p0 onto A p0 (an output point)', B, pt(B, 0), pt(A, 0)],
      ['A p1 onto A p1 (its own start point)', A, pt(A, 1), pt(A, 1)],
      ['B p1 onto the workflow circle', B, pt(B, 1), pt(W, 0)],
    ];
    for (const [what, card, from, to] of tries) {
      await page.mouse.move(...Object.values(await centreOf(card.locator('.node'))) as [number, number]);
      const cursor = await dragAndRead(page, from, to);
      expect(cursor, `${what}: the drop says not-allowed`).toBe('not-allowed');
      expect(await edges(), `${what}: no line appears`).toBe(e0);
      expect(await unsavedCount(page), `${what}: nothing to push`).toBe(u0);
    }
    // F3: a click on B's input point moves nothing, connects nothing, and says why
    const was = await flowPos(B);
    await page.mouse.move(...Object.values(await centreOf(B.locator('.node'))) as [number, number]);
    const c = await centreOf(pt(B, 2));
    await page.mouse.click(c.x, c.y);
    expect(await flowPos(B)).toEqual(was);
    expect(await edges()).toBe(e0);
    await expect(out(page)).toContainText(/input/i);
  });

  test('F4 · a workflow never started never looks live', async ({ page }) => {
    test.setTimeout(3 * 60_000);
    const id = await seed({
      steps: [{ key: 'A', name: 'e2e-r51-idle-A', at: { x: 300, y: 40 }, processor: RECORDER }],
      workflows: [{ key: 'W', name: 'e2e-r51-idle-W', at: { x: 0, y: 40 }, entry: ['A'], entryCrons: { A: CRON } }],
    });
    await openAt(page);
    const t0 = Date.now();
    for (let i = 0; i < 3; i++) {
      await expect(wfNode(page, id.W!).locator('.tri.running')).toHaveCount(0);
      await expect(stNode(page, id.A!).locator('.node.running')).toHaveCount(0);
      await sleep(5_000);
    }
    expect(await dispatches(id.W!, t0, Date.now()), 'never started: no dispatch').toHaveLength(0);
  });

  test('N3 · the geometry check fails when a point is 2 px off its line', async ({ page }) => {
    const id = await seed({
      steps: [
        { key: 'A', name: 'e2e-r51-geo-A', at: { x: 300, y: 60 }, processor: RECORDER, next: ['B'] },
        { key: 'B', name: 'e2e-r51-geo-B', at: { x: 680, y: 60 }, processor: RECORDER },
      ],
    });
    await openAt(page);
    const A = stNode(page, id.A!), B = stNode(page, id.B!), edge = wireEdge(page, id.A!, id.B!);
    await lineOnPoints(edge, A, 0, B, 2);
    const tag = await page.addStyleTag({ content: '.react-flow__handle.port { margin-top: 2px !important; }' });
    await expectToFail(() => lineOnPoints(edge, A, 0, B, 2), 'a point 2 px off its line');
    await tag.evaluate((t) => (t as Element).remove());
    await lineOnPoints(edge, A, 0, B, 2);
  });

  test('N4 · the undisturbed check catches a workflow stopped mid-window', async () => {
    test.setTimeout(4 * 60_000);
    const id = await seed({
      steps: [{ key: 'A', name: 'e2e-r51-gap-A', at: { x: 300, y: 40 }, processor: RECORDER }],
      workflows: [{ key: 'W', name: 'e2e-r51-gap-W', at: { x: 0, y: 40 }, entry: ['A'], entryCrons: { A: CRON } }],
    });
    const t0 = Date.now();
    expect((await orchestrate('start', id.W!)).ok).toBe(true);
    try { await sleep(3.2 * PERIOD_MS); } finally { await stopAndWait(id.W!); }
    const tStop = Date.now();
    await sleep(3 * PERIOD_MS);
    const d = (await dispatches(id.W!, t0, Date.now())).map((r) => r.at);
    expectEvidence(d, 'dispatches before the stop', 2);
    // while it ran, the check passes; over a window running 3 periods past the stop, it must fail
    expect(maxGap(d, tStop), 'running: no silence over 2 periods').toBeLessThanOrEqual(2 * PERIOD_MS + 2_000);
    await expectToFail(() => expect(maxGap(d, Date.now())).toBeLessThanOrEqual(2 * PERIOD_MS + 2_000), 'a workflow silent since its stop');
  });
});
