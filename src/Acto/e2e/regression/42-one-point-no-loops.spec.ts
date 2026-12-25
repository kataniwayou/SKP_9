import type { Locator, Page } from '@playwright/test';
import { test, expect } from '../fixtures';
import { clickEmptyBoard, dragFromHandle, entryEdge, openAt, outLine, pickEdge, stNode, toolbar, wireEdge } from '../helpers';
import { seed } from '../seed';

// Regression 42 (2026-12-24, the user's review of the connection points):
//  1. Every line on a card side meets at the side's one point: no spread, no gap, also right after a line is drawn.
//  2. Loops are allowed [user, 2026-12-24 late: free style]: back up the chain, and a step to itself between two points.
//  3. Every toolbar shows the same buttons: an unsaved line has Delete · Remove, Remove greyed "Not saved yet".
//  4. At rest a card shows no unused point, like the circle; hovering it shows all four.

const P = 'e2e-pts42';
const pt = (node: Locator, n: number) => node.locator(`.react-flow__handle[data-handleid="p${n}"]`);
async function centreOf(l: Locator) {
  const b = (await l.boundingBox())!;
  return { x: b.x + b.width / 2, y: b.y + b.height / 2 };
}
async function draw(page: Page, source: Locator, from: number, target: Locator, to: number) {
  await page.mouse.move(...Object.values(await centreOf(source)) as [number, number]);
  await page.waitForTimeout(150);
  await dragFromHandle(page, pt(source, from), await centreOf(pt(target, to)));
}
/** The screen spot of a path's first or last point. */
const endOf = (path: Locator, last: boolean) => path.evaluate((el, last) => {
  const p = el as SVGPathElement, m = p.getScreenCTM()!, q = p.getPointAtLength(last ? p.getTotalLength() : 0);
  return { x: q.x * m.a + q.y * m.c + m.e, y: q.x * m.b + q.y * m.d + m.f };
}, last);
const opacity = (l: Locator) => l.evaluate((el) => Number(getComputedStyle(el).opacity));

test.describe('42 · one point per side, loops allowed, same toolbar, points on hover', () => {
  test('lines meet at one point; loops allowed; unsaved line has a greyed Remove; points hide at rest', async ({ page }, info) => {
    const id = await seed({
      steps: [
        { key: 'a', name: `${P}-a`, at: { x: 420, y: 20 } },
        { key: 'b', name: `${P}-b`, at: { x: 820, y: 200 } },
        { key: 'c', name: `${P}-c`, at: { x: 420, y: 380 } },
      ],
      workflows: [{ key: 'W', name: `${P}-wf`, at: { x: 0, y: 200 }, entry: ['b'] }],
    });
    const [a, b, c, W] = [id.a!, id.b!, id.c!, id.W!];
    await openAt(page, { x: -60, y: -40 }, 0.7);
    const A = stNode(page, a), B = stNode(page, b), C = stNode(page, c);
    await page.mouse.move(5, 5);
    await page.waitForTimeout(250);

    // 4. at rest: B's left point carries the seeded entry arrow (shown); its other three, and all of A's, are hidden
    expect(await opacity(pt(B, 2)), 'a used point shows').toBe(1);
    for (const n of [0, 1, 3]) expect(await opacity(pt(B, n)), `B p${n} hidden at rest`).toBe(0);
    for (const n of [0, 1, 2, 3]) expect(await opacity(pt(A, n)), `A p${n} hidden at rest`).toBe(0);
    await page.mouse.move(...Object.values(await centreOf(A)) as [number, number]);
    await page.waitForTimeout(250);
    for (const n of [0, 1, 2, 3]) expect(await opacity(pt(A, n)), `A p${n} shown on hover`).toBeGreaterThan(0.5);

    // 1. A → B and C → B into B's left side, beside the entry arrow: all three ends on B's one left point
    await draw(page, A, 0, B, 2);
    await draw(page, C, 0, B, 2);
    await expect(wireEdge(page, a, b)).toHaveCount(1);
    await expect(wireEdge(page, c, b)).toHaveCount(1);
    await page.mouse.move(5, 5);
    const left = await centreOf(pt(B, 2));
    for (const [what, path] of [['A → B', wireEdge(page, a, b).locator('path.wire')], ['C → B', wireEdge(page, c, b).locator('path.wire')], ['entry', entryEdge(page, W, b).locator('path.entry-line')]] as const) {
      const e = await endOf(path, true);
      // the head's 9 px stand-off along the side's normal, never along the side (no spread)
      expect(Math.abs(e.y - left.y), `${what}: no gap along the side`).toBeLessThan(1.5);
      expect(Math.abs(e.x - left.x), `${what}: at the point`).toBeLessThan(12);
    }
    // a line drawn from a point starts on that point, the moment it is drawn
    const s = await endOf(wireEdge(page, a, b).locator('path.wire'), false), p0 = await centreOf(pt(A, 0));
    // a step wire stops at its point's rim since 12-25 [user, 2026-12-25: only one circle], so it starts about a point radius off its centre
    expect(Math.hypot(s.x - p0.x, s.y - p0.y), 'A → B starts on A p0').toBeLessThan(4.5);
    await page.screenshot({ path: info.outputPath('1-one-point.png') });

    // 2. loops are allowed: B → A closes A → B → A, and A wires to itself from its bottom point to its top point
    await draw(page, B, 0, A, 2);
    await expect(wireEdge(page, b, a)).toHaveCount(1);
    await draw(page, A, 1, A, 3);
    await expect(wireEdge(page, a, a)).toHaveCount(1);
    await expect(outLine(page, /loop/)).toHaveCount(0);

    // 3. an unsaved wire: Delete · Remove, Remove greyed; the saved entry arrow: Remove enabled
    await clickEmptyBoard(page);
    await pickEdge(page, wireEdge(page, a, b));
    const tb = toolbar(page, 'wire');
    await expect(tb.getByRole('button')).toHaveText(['Delete', 'Remove']);
    await expect(tb.getByRole('button', { name: 'Remove' })).toBeDisabled();
    await expect(tb.getByRole('button', { name: 'Remove' })).toHaveAttribute('title', 'Not saved yet');
    await clickEmptyBoard(page);
    await pickEdge(page, entryEdge(page, W, b));
    await expect(toolbar(page, 'entry').getByRole('button')).toHaveText(['Delete', 'Remove']);
    await expect(toolbar(page, 'entry').getByRole('button', { name: 'Remove' })).toBeEnabled();
    await page.screenshot({ path: info.outputPath('2-toolbars.png') });
  });
});
