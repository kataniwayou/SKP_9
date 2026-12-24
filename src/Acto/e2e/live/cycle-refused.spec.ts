import type { Locator, Page } from '@playwright/test';
import { test, expect } from '../fixtures';
import {
  NORMALIZER, VALID_PAYLOAD, clickEmptyBoard, dragFromHandle, newStep, newWorkflow, openAt, outLine, save, selectWorkflowAlone, stNode,
  toolbar, typePayload, validateStored, wfNode, wireEdge,
} from '../helpers';

// Live: circular steps are refused at Start by the real suite (user, 2026-12-24: "e2e test with real suite to test the circular
// steps disallow"). The board draws loops (free style) and Push stores them as drawn; Start is where BaseAPI refuses a cycle.
// Built with the real mouse, point to point: a step looped to itself (right -> top), and two steps looping back to each other.
// Every payload is valid and every schema edge fits (sk-normalizer in and out is archive-document), so the cycle is the one thing
// Start must refuse. Start is pressed against the real BaseAPI, nothing mocked: refused, named, nothing runs.
// Run with ACTO_E2E_LIVE=1 (the guard then lets Start through for workflows this run made, never a real one).
test.skip(process.env.ACTO_E2E_LIVE !== '1', 'the live run: set ACTO_E2E_LIVE=1');

const pt = (node: Locator, n: number) => node.locator(`.react-flow__handle[data-handleid="p${n}"]`);
async function centreOf(l: Locator) {
  const b = (await l.boundingBox())!;
  return { x: b.x + b.width / 2, y: b.y + b.height / 2 };
}
async function draw(page: Page, source: Locator, from: number, target: Locator, to: number) {
  const c = await centreOf(source);
  await page.mouse.move(c.x, c.y);
  await page.waitForTimeout(150);
  await dragFromHandle(page, pt(source, from), await centreOf(pt(target, to)));
  await clickEmptyBoard(page);
}

test.describe('live · circular steps refused at Start', () => {
  test('the real suite refuses circular steps at Start: a step looped to itself, and two steps looping back', async ({ page }, info) => {
    test.setTimeout(test.info().timeout * 3);
    const P = 'e2e-cycle45';
    await openAt(page);
    // a: one normalizer looped to itself (right → top); b: two normalizers, each into the other. Every payload valid and every
    // schema edge fits (sk-normalizer in and out is archive-document), so the cycle is the one thing Start must refuse.
    const wa = await newWorkflow(page, { x: 40, y: 140 }, `${P}-self`);
    const a1 = await newStep(page, NORMALIZER, { x: 360, y: 140 }, `${P}-self-1`);
    const wb = await newWorkflow(page, { x: 40, y: 330 }, `${P}-back`);
    const b1 = await newStep(page, NORMALIZER, { x: 360, y: 330 }, `${P}-back-1`);
    const b2 = await newStep(page, NORMALIZER, { x: 720, y: 330 }, `${P}-back-2`);
    const [WA, A1, WB, B1, B2] = [wfNode(page, wa), stNode(page, a1), wfNode(page, wb), stNode(page, b1), stNode(page, b2)];
    await clickEmptyBoard(page);
    await draw(page, WA, 0, A1, 2);
    await draw(page, A1, 0, A1, 3);                 // the step into itself
    await draw(page, WB, 0, B1, 2);
    await draw(page, B1, 0, B2, 2);                 // b1 → b2
    await draw(page, B2, 1, B1, 1);                 // and back: b2 bottom → b1 bottom
    await expect(wireEdge(page, a1, a1)).toHaveCount(1);
    await expect(wireEdge(page, b1, b2)).toHaveCount(1);
    await expect(wireEdge(page, b2, b1)).toHaveCount(1);
    await typePayload(page, wa, `${P}-self`, a1, VALID_PAYLOAD[NORMALIZER]!);
    for (const s of [b1, b2]) await typePayload(page, wb, `${P}-back`, s, VALID_PAYLOAD[NORMALIZER]!);
    await clickEmptyBoard(page);
    await page.screenshot({ path: info.outputPath('1-cycles.png') });

    // Push stores them as drawn: the board's free style; cycles are Start's rule
    const answer = await save(page);
    expect(answer.applied).toBe(true);
    const id = (x: string) => answer.made?.[x] ?? x;

    for (const [w, name] of [[id(wa), `${P}-self`], [id(wb), `${P}-back`]] as const) {
      // BaseAPI's own check first: a cycle, and nothing else Start would refuse (liveness aside). If the cycle were not seen,
      // Start would really start a workflow on dev: stop here instead.
      const problems = (await validateStored(w)).problems.filter((p) => p.gate !== 'processorLiveness');
      expect(problems.map((p) => p.gate), `${name}: BaseAPI names the cycle`).toEqual(['cycle']);

      // Start against the real BaseAPI: refused, named, nothing runs
      await selectWorkflowAlone(page, w);
      await toolbar(page, 'workflow').getByRole('button', { name: '▶ Start' }).click();
      await expect(wfNode(page, w).locator('.tri-problems'), `${name}: the refused Start sets the problem count`).toBeVisible();
      await expect(outLine(page, new RegExp(`Start refused.*${name}|${name}.*Start refused`)).first()).toBeVisible();
      await expect(outLine(page, /cycle/i).first()).toBeVisible();
      await expect(wfNode(page, w).locator('.tri-st[data-status="stopped"]'), `${name}: still stopped`).toBeVisible();
      await expect(toolbar(page, 'workflow').getByRole('button', { name: '▶ Start' })).toBeVisible();
      await clickEmptyBoard(page);
    }
    // nothing was queued: BaseAPI still has both stopped
    await page.waitForTimeout(1500);
    for (const w of [id(wa), id(wb)]) await expect(wfNode(page, w).locator('.tri-st[data-status="stopped"]')).toBeVisible();
    await page.screenshot({ path: info.outputPath('2-refused.png') });
  });
});
