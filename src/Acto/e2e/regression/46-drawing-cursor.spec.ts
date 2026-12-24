import type { Locator, Page } from '@playwright/test';
import { test, expect } from '../fixtures';
import { openAt, stNode, wireEdge } from '../helpers';
import { seed } from '../seed';

// Regression 46 (2026-12-24, user: "when I stretch a wire to a legitimate contact point the cursor shows me a 'no entrance'
// icon"). At rest an input point says not-allowed (no line can start there). While a line is drawn the cursor says whether the
// drop is taken: an input point, or a free one, shows the crosshair; an output point (refused: one role per point) says
// not-allowed. The drop on the input point then makes the wire.

const P = 'e2e-cur46';
const pt = (node: Locator, n: number) => node.locator(`.react-flow__handle[data-handleid="p${n}"]`);

async function centreOf(l: Locator) {
  const b = (await l.boundingBox())!;
  return { x: b.x + b.width / 2, y: b.y + b.height / 2 };
}
/** The cursor of whatever is under the pointer at `at` (the point itself, the line being drawn takes no pointer events). */
const cursorAt = (page: Page, at: { x: number; y: number }) =>
  page.evaluate(({ x, y }) => { const el = document.elementFromPoint(x, y); return el ? getComputedStyle(el).cursor : 'none'; }, at);

test.describe('46 · the cursor while drawing a line', () => {
  test('an input point is a crosshair while a wire comes to it, an output point says not-allowed; at rest an input says not-allowed', async ({ page }) => {
    const id = await seed({
      steps: [
        { key: 'a', name: `${P}-a`, at: { x: 0, y: 0 }, next: ['b'] },
        { key: 'b', name: `${P}-b`, at: { x: 420, y: 0 } },
        { key: 'c', name: `${P}-c`, at: { x: 0, y: 320 } },
      ],
    });
    await openAt(page, { x: -120, y: -160 }, 0.9);
    const [a, b, c] = [stNode(page, id.a!), stNode(page, id.b!), stNode(page, id.c!)];
    await expect(wireEdge(page, id.a!, id.b!)).toHaveCount(1);
    // the seeded wire a → b leaves a's right point (an output) and enters b's left point (an input)
    await expect(pt(b, 2)).toHaveClass(/\binput\b/);
    await expect(pt(a, 0)).not.toHaveClass(/\binput\b/);

    // at rest: hovering b's input point says not-allowed
    await page.mouse.move(...(Object.values(await centreOf(b)) as [number, number]));
    await page.waitForTimeout(200);
    const bIn = await centreOf(pt(b, 2));
    await page.mouse.move(bIn.x, bIn.y);
    await page.waitForTimeout(150);
    expect(await cursorAt(page, bIn), 'at rest, an input point').toBe('not-allowed');

    // draw from c's right point (free)
    await page.mouse.move(...(Object.values(await centreOf(c)) as [number, number]));
    await page.waitForTimeout(200);
    const start = await centreOf(pt(c, 0));
    await page.mouse.move(start.x, start.y);
    await page.mouse.down();
    await page.mouse.move(start.x + 60, start.y - 40, { steps: 6 });
    await expect(page.locator('.board.drawing')).toHaveCount(1);

    // over b's input point: the drop is taken, so the crosshair
    const bInNow = await centreOf(pt(b, 2));
    await page.mouse.move(bInNow.x, bInNow.y, { steps: 10 });
    await page.waitForTimeout(150);
    await expect(pt(b, 2)).toHaveClass(/\bvalid\b/);
    expect(await cursorAt(page, bInNow), 'drawing, over an input point').toBe('crosshair');

    // over a's output point: the drop is refused, so not-allowed
    const aOut = await centreOf(pt(a, 0));
    await page.mouse.move(aOut.x, aOut.y, { steps: 10 });
    await page.waitForTimeout(150);
    await expect(pt(a, 0)).toHaveClass(/\bconnectingto\b/);
    await expect(pt(a, 0)).not.toHaveClass(/\bvalid\b/);
    expect(await cursorAt(page, aOut), 'drawing, over an output point').toBe('not-allowed');

    // back onto b's input point and let go: the wire c → b is made
    await page.mouse.move(bInNow.x, bInNow.y, { steps: 10 });
    await page.waitForTimeout(150);
    expect(await cursorAt(page, bInNow), 'drawing, back over the input point').toBe('crosshair');
    await page.mouse.up();
    await expect(wireEdge(page, id.c!, id.b!)).toHaveCount(1);
    await expect(page.locator('.board.drawing')).toHaveCount(0);
  });
});
