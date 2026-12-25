import type { Locator, Page } from '@playwright/test';
import { test, expect } from '../fixtures';
import {
  COLLAPSER, EXPANDER, NORMALIZER, clickEmptyBoard, dragFromHandle, entryEdge, newStep, newWorkflow, openAt, rowsNamed, save,
  selectWorkflowAlone, stNode, unsavedCount, wfNode, wireEdge,
} from '../helpers';
import { query } from '../db';

// Regression 45 (user, 2026-12-24: "regression ui tests for multiple workflows on the same graph with the new modifications. also
// e2e test with real suite to test the circular steps disallow"). Nothing is seeded; everything is built with the real mouse.
//  1. Three workflows on one shared graph of three steps, joined point to point: a loop on one step between neighbouring sides,
//     a loop back across the board. Lines are drawn above the cards [user, 2026-12-24: "apply the left column named now as mock
//     shows"]: a loop shows whole, a press on a point that a line already leaves from still draws a new line (the line's pick
//     band stops short of its ends), a workflow's selection lights only its own entry arrow. Push, Postgres, reload.
// The real Start refusal of circular steps is in the live suite (Start needs ACTO_E2E_LIVE=1): e2e/live/cycle-refused.spec.ts.

const pt = (node: Locator, n: number) => node.locator(`.react-flow__handle[data-handleid="p${n}"]`);
async function centreOf(l: Locator) {
  const b = (await l.boundingBox())!;
  return { x: b.x + b.width / 2, y: b.y + b.height / 2 };
}
/** From point `from` of one node onto point `to` of another (or the same): hover the source first so its points show. */
async function draw(page: Page, source: Locator, from: number, target: Locator, to: number) {
  const c = await centreOf(source);
  await page.mouse.move(c.x, c.y);
  await page.waitForTimeout(150);
  await dragFromHandle(page, pt(source, from), await centreOf(pt(target, to)));
  await clickEmptyBoard(page);
}
const one = (sql: string) => query(sql).map((r) => r.join(','));
/** The z-index React Flow gave the layer an edge is drawn in. */
const layerZ = (edge: Locator) => edge.evaluate((el) => (el.closest('svg') as SVGSVGElement).style.zIndex);
/**
 * Points along the line's visible path that lie inside `card`'s box, more than 30 px from either end; for each, whether the
 * card takes the press there: the line is drawn on top, but its pick band is cut over cards, so the card keeps hover and press.
 */
async function cardTakesPressInside(edge: Locator, card: Locator): Promise<boolean[]> {
  const box = (await card.boundingBox())!;
  return edge.evaluate((el, b) => {
    const vis = el.querySelector('path.wire, path.entry-line') as SVGPathElement;
    const m = vis.getScreenCTM()!, total = vis.getTotalLength(), out: boolean[] = [];
    for (let s = 30; s < total - 30; s += 4) {
      const q = vis.getPointAtLength(s), x = q.x * m.a + q.y * m.c + m.e, y = q.x * m.b + q.y * m.d + m.f;
      if (x < b.x + 4 || x > b.x + b.width - 4 || y < b.y + 4 || y > b.y + b.height - 4) continue;
      const top = document.elementFromPoint(x, y);
      // a spot the board doesn't show (under the panels round it, or the minimap: a headed window can restore the view with the
      // card partly under them) asks nothing of the line
      if (!top || !top.closest('.react-flow') || top.closest('.react-flow__panel')) continue;
      out.push(!el.contains(top) && !!top.closest('.react-flow__node'));
    }
    return out;
  }, box);
}

test.describe('45 · one graph, three workflows, lines above the cards', () => {
  test('three workflows share three steps; a loop shows whole; Push, Postgres, reload', async ({ page }, info) => {
    test.setTimeout(test.info().timeout * 2);
    const P = 'e2e-shared45';
    await openAt(page);
    const view0 = await page.evaluate(() => localStorage.getItem('acto.view'));
    const w1 = await newWorkflow(page, { x: 40, y: 60 }, `${P}-w1`);
    const w2 = await newWorkflow(page, { x: 40, y: 300 }, `${P}-w2`);
    const w3 = await newWorkflow(page, { x: 40, y: 510 }, `${P}-w3`); // the 120 px circle [2026-12-25]: its right point stays out of the board's bottom auto-pan band
    const s1 = await newStep(page, EXPANDER, { x: 360, y: 80 }, `${P}-s1`);
    const s2 = await newStep(page, NORMALIZER, { x: 720, y: 300 }, `${P}-s2`);
    const s3 = await newStep(page, COLLAPSER, { x: 360, y: 520 }, `${P}-s3`);
    const [W1, W2, W3, S1, S2, S3] = [wfNode(page, w1), wfNode(page, w2), wfNode(page, w3), stNode(page, s1), stNode(page, s2), stNode(page, s3)];
    await clickEmptyBoard(page);

    // each workflow enters the shared graph at its own step
    await draw(page, W1, 0, S1, 2);
    await draw(page, W2, 0, S2, 2);
    await draw(page, W3, 0, S3, 2);
    for (const [w, s] of [[w1, s1], [w2, s2], [w3, s3]] as const) await expect(entryEdge(page, w, s)).toHaveCount(1);
    await draw(page, S1, 0, S2, 3);                 // s1 right → s2 top
    await draw(page, S2, 0, S2, 3);                 // a loop on s2: right → top (neighbouring sides)
    await expect(wireEdge(page, s1, s2)).toHaveCount(1);
    await expect(wireEdge(page, s2, s2)).toHaveCount(1);
    // s2's right point already has the loop leaving it, drawn above the card: a press there still starts a new line
    await draw(page, S2, 0, S3, 0);                 // s2 right → s3 right
    await expect(wireEdge(page, s2, s3), 'a line leaving a point another line leaves from').toHaveCount(1);
    await draw(page, S3, 3, S1, 1);                 // loop back: s3 top → s1 bottom
    await expect(wireEdge(page, s3, s1)).toHaveCount(1);

    // lines are drawn above the cards: every line's layer, and the loop where it runs inside s2's box
    for (const e of [wireEdge(page, s1, s2), wireEdge(page, s2, s2), wireEdge(page, s2, s3), wireEdge(page, s3, s1), entryEdge(page, w1, s1), entryEdge(page, w2, s2), entryEdge(page, w3, s3)]) {
      expect(await layerZ(e), 'the line layer sits above the cards').toBe('4000');
    }
    const inside = await cardTakesPressInside(wireEdge(page, s2, s2), S2);
    expect(inside.length, 'the loop runs inside s2’s box somewhere').toBeGreaterThan(0);
    expect(inside.every(Boolean), 'drawn on top, yet the card keeps the press there').toBe(true);

    // the roles: s2's top is entered by s1 and by its own loop, its right leaves to the loop and to s3
    await expect(S2.locator('.pt-mark.s3.in')).toHaveCount(1);
    await expect(S2.locator('.pt-mark.s0.out')).toHaveCount(1);
    await expect(S1.locator('.pt-mark.s1.in')).toHaveCount(1);
    await expect(S3.locator('.pt-mark.s3.out')).toHaveCount(1);

    // always on top [user, 2026-12-24: "the wire always be on top and not under"]: over a card while it is dragged, and the
    // line being drawn too
    const grab = (await S2.boundingBox())!;
    await page.mouse.move(grab.x + grab.width / 3, grab.y + 50);
    await page.mouse.down();
    await page.mouse.move(grab.x + grab.width / 3 + 20, grab.y + 70, { steps: 5 });
    const dragZ = await page.locator(`.react-flow__node[data-id="st:${s2}"]`).evaluate((el) => Number(getComputedStyle(el).zIndex));
    expect(Number(await layerZ(wireEdge(page, s2, s2))), 'a line stays above the card being dragged').toBeGreaterThan(dragZ);
    await page.mouse.move(grab.x + grab.width / 3, grab.y + 50, { steps: 5 });
    await page.mouse.up();
    await clickEmptyBoard(page);
    const c1 = await centreOf(S1);
    await page.mouse.move(c1.x, c1.y);
    await page.waitForTimeout(150);
    const from = await centreOf(pt(S1, 3));
    await page.mouse.move(from.x, from.y);
    await page.mouse.down();
    await page.mouse.move(from.x + 30, from.y - 60, { steps: 6 });
    await expect(page.locator('.react-flow__connectionline')).toHaveCSS('z-index', '4000');
    await page.keyboard.press('Escape');
    await page.mouse.up();
    await clickEmptyBoard(page);

    // one graph, three workflows: selecting one lights its own entry arrow only
    await selectWorkflowAlone(page, w2);
    await expect(entryEdge(page, w2, s2).locator('g.entry-edge.on')).toHaveCount(1);
    await expect(entryEdge(page, w1, s1).locator('g.entry-edge.on')).toHaveCount(0);
    await expect(entryEdge(page, w3, s3).locator('g.entry-edge.on')).toHaveCount(0);
    await clickEmptyBoard(page);
    await page.screenshot({ path: info.outputPath('1-built.png') });

    // Push: three workflows, three shared steps, every line's points
    const answer = await save(page);
    expect(answer.applied).toBe(true);
    const id = (x: string) => answer.made?.[x] ?? x;
    const [r1, r2, r3, t1, t2, t3] = [id(w1), id(w2), id(w3), id(s1), id(s2), id(s3)];
    expect((await rowsNamed('workflows', P)).map((r) => r.name).sort()).toEqual([`${P}-w1`, `${P}-w2`, `${P}-w3`]);
    expect((await rowsNamed('steps', P)).map((r) => r.name).sort()).toEqual([`${P}-s1`, `${P}-s2`, `${P}-s3`]);
    for (const [r, t] of [[r1, t1], [r2, t2], [r3, t3]] as const) {
      expect(one(`select from_point, to_point from workflow_entry_steps where workflow_id = '${r}' and step_id = '${t}'`)).toEqual(['0,2']);
      expect(one(`select count(*) from workflow_entry_steps where workflow_id = '${r}'`), 'one entry each').toEqual(['1']);
    }
    const wirePts = (a: string, b: string) => one(`select from_point, to_point from step_next_steps where step_id = '${a}' and next_step_id = '${b}'`);
    expect(wirePts(t1, t2), 's1 → s2').toEqual(['0,3']);
    expect(wirePts(t2, t2), 'the loop on s2').toEqual(['0,3']);
    expect(wirePts(t2, t3), 's2 → s3').toEqual(['0,0']);
    expect(wirePts(t3, t1), 'the loop back').toEqual(['3,1']);

    // reload: the same graph, nothing to push, lines still above the cards
    // the view the graph was built in, so s2 is on screen after the reload (a slowed headed run can leave it panned under the
    // panels round the board)
    await page.addInitScript((v) => {
      try { if (v && sessionStorage.getItem('e2e.view45') === '1') { localStorage.setItem('acto.view', v); sessionStorage.removeItem('e2e.view45'); } } catch { /* no storage */ }
    }, view0);
    await page.evaluate(() => sessionStorage.setItem('e2e.view45', '1'));
    await page.reload();
    await expect(wireEdge(page, t2, t2)).toHaveCount(1);
    expect(await unsavedCount(page)).toBe(0);
    for (const e of [wireEdge(page, t1, t2), wireEdge(page, t2, t3), wireEdge(page, t3, t1), entryEdge(page, r1, t1), entryEdge(page, r2, t2), entryEdge(page, r3, t3)]) {
      await expect(e).toHaveCount(1);
      expect(await layerZ(e)).toBe('4000');
    }
    const again = await cardTakesPressInside(wireEdge(page, t2, t2), stNode(page, t2));
    expect(again.length, 'the loop still runs inside s2’s box where the board shows it').toBeGreaterThan(0);
    expect(again.every(Boolean)).toBe(true);
    await page.screenshot({ path: info.outputPath('2-reloaded.png') });
  });
});
