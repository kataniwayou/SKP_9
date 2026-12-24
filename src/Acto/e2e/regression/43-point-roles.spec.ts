import type { Locator, Page } from '@playwright/test';
import { test, expect } from '../fixtures';
import { dragFromHandle, entryEdge, openAt, outLine, stNode, wireEdge } from '../helpers';
import { seed } from '../seed';

// Regression 43 (2026-12-24, the user's "make the designer simpler"; design 2026-12-24-acto-point-roles-design.md):
//  1. A step point a line enters is an input, one a line leaves an output: a chevron inside the card marks it, the circle
//     marks its entry-arrow points (out), a cache line marks neither end.
//  2. One role per point: a drag out of an input point is refused at once, a drop onto an output point is refused; each says why.
//  3. Lines have no arrowheads and cannot be bent: a drag along a wire moves nothing.
//  4. Loops are allowed: back up the chain, and a step to itself between two of its points.

const P = 'e2e-roles43';
const pt = (node: Locator, n: number) => node.locator(`.react-flow__handle[data-handleid="p${n}"]`);
const mark = (node: Locator, role: 'in' | 'out') => node.locator(`.pt-mark[data-role="${role}"]`);
async function centreOf(l: Locator) {
  const b = (await l.boundingBox())!;
  return { x: b.x + b.width / 2, y: b.y + b.height / 2 };
}
async function draw(page: Page, source: Locator, from: number, target: Locator, to: number) {
  await page.mouse.move(...Object.values(await centreOf(source)) as [number, number]);
  await page.waitForTimeout(150);
  await dragFromHandle(page, pt(source, from), await centreOf(pt(target, to)));
}

test.describe('43 · point roles, marks, no heads, no bending, loops', () => {
  test('marks, refusals, plain curves, loops', async ({ page }, info) => {
    const id = await seed({
      steps: [
        { key: 'a', name: `${P}-a`, at: { x: 420, y: 200 } },
        { key: 'b', name: `${P}-b`, at: { x: 820, y: 200 } },
        { key: 'c', name: `${P}-c`, at: { x: 420, y: 480 } },
      ],
      workflows: [{ key: 'W', name: `${P}-wf`, at: { x: 0, y: 200 }, entry: ['a'] }],
    });
    const [a, b, c, W] = [id.a!, id.b!, id.c!, id.W!];
    await openAt(page, { x: -60, y: -40 }, 0.7);
    const A = stNode(page, a), B = stNode(page, b), C = stNode(page, c);
    const circle = page.locator(`.react-flow__node[data-id="wf:${W}"]`);

    // 1. the seeded entry arrow: A's left point is an input, the circle's point 0 an output
    await expect(mark(A, 'in')).toHaveCount(1);
    await expect(A.locator('.pt-mark.s2.in')).toHaveCount(1);
    await expect(mark(circle, 'out')).toHaveCount(1);
    // A → B from A's right to B's left: A gets an output mark, B an input mark
    await draw(page, A, 0, B, 2);
    await expect(wireEdge(page, a, b)).toHaveCount(1);
    await expect(A.locator('.pt-mark.s0.out')).toHaveCount(1);
    await expect(B.locator('.pt-mark.s2.in')).toHaveCount(1);

    // 3. no heads on any line
    await expect(page.locator('.wire-head, .entry-head')).toHaveCount(0);
    await expect(entryEdge(page, W, a).locator('path')).not.toHaveCount(0);
    // a drag along the wire bends nothing
    const before = await wireEdge(page, a, b).locator('path.wire').getAttribute('d');
    const mid = await wireEdge(page, a, b).locator('path.wire').evaluate((el) => {
      const p = el as SVGPathElement, m = p.getScreenCTM()!, q = p.getPointAtLength(p.getTotalLength() / 2);
      return { x: q.x * m.a + q.y * m.c + m.e, y: q.x * m.b + q.y * m.d + m.f };
    });
    await page.mouse.move(mid.x, mid.y);
    await page.mouse.down();
    await page.mouse.move(mid.x + 40, mid.y + 120, { steps: 8 });
    await page.mouse.up();
    expect(await wireEdge(page, a, b).locator('path.wire').getAttribute('d'), 'a wire does not bend').toBe(before);
    await page.screenshot({ path: info.outputPath('1-marks.png') });

    // 2. out of an input point (A's left): refused at once, nothing drawn
    const edges = await page.locator('.react-flow__edge').count();
    await draw(page, A, 2, C, 3);
    await expect(outLine(page, `Step "${P}-a": its left point is an input; a line cannot leave from it.`)).toHaveCount(1);
    // into an output point (A's right): refused, with the reason
    await draw(page, C, 0, A, 0);
    await expect(outLine(page, `Step "${P}-a": its right point is an output; a line cannot come into it.`)).toHaveCount(1);
    expect(await page.locator('.react-flow__edge').count(), 'no line added').toBe(edges);

    // 4. loops: B → A back up the chain (B's bottom into A's top), and C to itself (right to top)
    await draw(page, B, 1, A, 3);
    await expect(wireEdge(page, b, a)).toHaveCount(1);
    await draw(page, C, 0, C, 3);
    await expect(wireEdge(page, c, c)).toHaveCount(1);
    await expect(C.locator('.pt-mark.s0.out')).toHaveCount(1);
    await expect(C.locator('.pt-mark.s3.in')).toHaveCount(1);
    await page.screenshot({ path: info.outputPath('2-loops.png') });
  });
});
