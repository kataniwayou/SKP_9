import type { Locator, Page } from '@playwright/test';
import { test, expect } from '../fixtures';
import {
  cacheEdge, caNode, clickEmptyBoard, dragFromHandle, entryEdge, newCache, newStep, newWorkflow, openAt, PROC_A, PROC_B, rowsNamed,
  save, stNode, unsavedCount, wfNode, wireEdge,
} from '../helpers';
import { query } from '../db';

// Regression 44 (user, 2026-12-24: "make a regression test with fresh workflows in headed UI, verify by playwright"). Nothing is
// seeded: two workflows, three steps and a cache are dropped from the toolbox and joined by real mouse drags, point to point.
// On the way it checks the 2026-12-24 fixes:
//  - a grab on a card's header, at its middle just under the top edge, moves the card (the top point's catch zone no longer
//    reaches there: the point grew twice on hover);
//  - a click on one point and then on another draws nothing (React Flow's click-to-connect is off: Rule 1);
//  - roles: each step point a line enters is marked in, one it leaves out; the circle marks its entry points out; caches none.
// Then Push: Postgres holds every row and each line's two points; a reload draws the same board with nothing to push.

const P = 'e2e-fresh44';
const pt = (node: Locator, n: number) => node.locator(`.react-flow__handle[data-handleid="p${n}"]`);
async function centreOf(l: Locator) {
  const b = (await l.boundingBox())!;
  return { x: b.x + b.width / 2, y: b.y + b.height / 2 };
}
/** From point `from` of one node onto point `to` of another: hover the source first so its points show. */
async function draw(page: Page, source: Locator, from: number, target: Locator, to: number) {
  const c = await centreOf(source);
  await page.mouse.move(c.x, c.y);
  await page.waitForTimeout(150);
  await dragFromHandle(page, pt(source, from), await centreOf(pt(target, to)));
}
const one = (sql: string) => query(sql).map((r) => r.join(','));

test.describe('44 · fresh workflows, built in the UI, pushed and reloaded', () => {
  test('toolbox → lines → Push → Postgres → reload', async ({ page }, info) => {
    test.setTimeout(test.info().timeout * 2);
    await openAt(page);

    // 1. build: two circles, three steps, a cache, each renamed in the Inspector
    const w1 = await newWorkflow(page, { x: 40, y: 80 }, `${P}-w1`);
    const w2 = await newWorkflow(page, { x: 40, y: 420 }, `${P}-w2`);
    const s1 = await newStep(page, PROC_A, { x: 360, y: 60 }, `${P}-s1`);
    const s2 = await newStep(page, PROC_B, { x: 760, y: 60 }, `${P}-s2`);
    const s3 = await newStep(page, PROC_B, { x: 360, y: 400 }, `${P}-s3`);
    const k = await newCache(page, { x: 40, y: 260 }, `${P}-cache`);
    const [W1, W2, S1, S2, S3, K] = [wfNode(page, w1), wfNode(page, w2), stNode(page, s1), stNode(page, s2), stNode(page, s3), caNode(page, k)];
    await clickEmptyBoard(page);

    // 2. a header grab at the card's middle, 14 px under its top edge, moves the card and draws nothing
    const edges0 = await page.locator('.react-flow__edge').count();
    const b3 = (await S3.boundingBox())!;
    const grab = { x: b3.x + b3.width / 2, y: b3.y + 14 };
    await page.mouse.move(grab.x, grab.y);
    await page.mouse.down();
    await page.mouse.move(grab.x + 40, grab.y + 60, { steps: 10 });
    await page.mouse.up();
    const a3 = (await S3.boundingBox())!;
    expect(Math.round(a3.x - b3.x), 'the header grab moved the card right').toBeGreaterThan(30);
    expect(Math.round(a3.y - b3.y), 'and down').toBeGreaterThan(50);
    expect(await page.locator('.react-flow__edge').count(), 'and drew no line').toBe(edges0);

    // 3. lines, point to point
    await draw(page, W1, 0, S1, 2);                 // entry: W1 3 o'clock → s1 left
    await expect(entryEdge(page, w1, s1)).toHaveCount(1);
    await draw(page, S1, 0, S2, 2);                 // wire: s1 right → s2 left
    await expect(wireEdge(page, s1, s2)).toHaveCount(1);
    await draw(page, W2, 0, S3, 2);                 // entry: W2 3 o'clock → s3 left
    await expect(entryEdge(page, w2, s3)).toHaveCount(1);
    await draw(page, S3, 0, S2, 1);                 // wire: s3 right → s2 bottom (a second input of s2)
    await expect(wireEdge(page, s3, s2)).toHaveCount(1);
    await draw(page, W1, 6, K, 0);                  // cache line: W1 9 o'clock → cache right
    await expect(cacheEdge(page, w1, k)).toHaveCount(1);

    // 4. roles: in/out marks on steps, out on the circles' entry points, nothing on the cache
    await expect(S1.locator('.pt-mark.s2.in')).toHaveCount(1);
    await expect(S1.locator('.pt-mark.s0.out')).toHaveCount(1);
    await expect(S2.locator('.pt-mark.s2.in')).toHaveCount(1);
    await expect(S2.locator('.pt-mark.s1.in')).toHaveCount(1);
    await expect(S2.locator('.pt-mark[data-role="out"]')).toHaveCount(0);
    await expect(S3.locator('.pt-mark.s0.out')).toHaveCount(1);
    await expect(W1.locator('.pt-mark[data-role="out"]')).toHaveCount(1);
    await expect(W2.locator('.pt-mark[data-role="out"]')).toHaveCount(1);
    await expect(K.locator('.pt-mark')).toHaveCount(0);
    await expect(page.locator('.wire-head, .entry-head'), 'no arrowheads').toHaveCount(0);

    // 5. a click on a circle point, then on a step's free point: nothing is connected (click-to-connect is off)
    const edges1 = await page.locator('.react-flow__edge').count();
    await page.mouse.move(...Object.values(await centreOf(W2)) as [number, number]);
    await pt(W2, 6).click();
    await page.mouse.move(...Object.values(await centreOf(S1)) as [number, number]);
    await pt(S1, 1).click();
    await page.waitForTimeout(300);
    expect(await page.locator('.react-flow__edge').count(), 'two clicks drew nothing').toBe(edges1);
    await expect(entryEdge(page, w2, s1)).toHaveCount(0);
    await page.screenshot({ path: info.outputPath('1-built.png') });

    // 6. Push: every row and every line's points are in Postgres
    const answer = await save(page);
    expect(answer.applied).toBe(true);
    const id = (x: string) => answer.made?.[x] ?? x;
    const [r1, r2, t1, t2, t3, rk] = [id(w1), id(w2), id(s1), id(s2), id(s3), id(k)];
    expect((await rowsNamed('workflows', P)).map((r) => r.name).sort()).toEqual([`${P}-w1`, `${P}-w2`]);
    expect((await rowsNamed('steps', P)).map((r) => r.name).sort()).toEqual([`${P}-s1`, `${P}-s2`, `${P}-s3`]);
    expect((await rowsNamed('caches', P)).map((r) => r.name)).toEqual([`${P}-cache`]);
    expect(one(`select from_point, to_point from workflow_entry_steps where workflow_id = '${r1}' and step_id = '${t1}'`), 'entry w1').toEqual(['0,2']);
    expect(one(`select from_point, to_point from workflow_entry_steps where workflow_id = '${r2}' and step_id = '${t3}'`), 'entry w2').toEqual(['0,2']);
    expect(one(`select from_point, to_point from step_next_steps where step_id = '${t1}' and next_step_id = '${t2}'`), 'wire s1 → s2').toEqual(['0,2']);
    expect(one(`select from_point, to_point from step_next_steps where step_id = '${t3}' and next_step_id = '${t2}'`), 'wire s3 → s2').toEqual(['0,1']);
    expect(one(`select from_point, to_point from workflow_caches where workflow_id = '${r1}' and cache_id = '${rk}'`), 'cache line').toEqual(['6,0']);
    expect(one(`select count(*) from workflow_entry_steps where workflow_id = '${r2}'`), 'w2 has only its one entry').toEqual(['1']);

    // 7. reload: the same board, nothing to push, the same marks
    await page.reload();
    await expect(wireEdge(page, t1, t2)).toHaveCount(1);
    expect(await unsavedCount(page)).toBe(0);
    await expect(wireEdge(page, t3, t2)).toHaveCount(1);
    await expect(entryEdge(page, r1, t1)).toHaveCount(1);
    await expect(entryEdge(page, r2, t3)).toHaveCount(1);
    await expect(cacheEdge(page, r1, rk)).toHaveCount(1);
    await expect(stNode(page, t2).locator('.pt-mark[data-role="in"]')).toHaveCount(2);
    await expect(stNode(page, t1).locator('.pt-mark.s0.out')).toHaveCount(1);
    await expect(caNode(page, rk).locator('.pt-mark')).toHaveCount(0);
    await page.screenshot({ path: info.outputPath('2-reloaded.png') });
  });
});
