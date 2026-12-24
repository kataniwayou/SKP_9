import type { Locator } from '@playwright/test';
import { test, expect } from '../fixtures';
import { EXPANDER, cacheTool, caNode, clickEmptyBoard, dropTool, newStep, newWorkflow, openAt, regionPoint, stNode, wfNode } from '../helpers';

// Regression 48 [user, 2026-12-24: "on rest the contact point is in the middle of the wire but when hovering the cord strangely it
// moved. confirm for all components"]. A card's or cache's point grew with `scale: 1.3`, which also stretched React Flow's ±50%
// centring translate and pushed it 0.75 px off its line's end on hover. Every point of a step, a cache and a workflow circle must
// grow on hover and keep its centre.
const c = async (l: Locator) => { const b = (await l.boundingBox())!; return { x: b.x + b.width / 2, y: b.y + b.height / 2, w: b.width }; };

test.describe('48 · a point stays where it is on hover', () => {
  test('step, cache and circle points grow in place', async ({ page }) => {
    await openAt(page);
    const w = await newWorkflow(page, { x: 40, y: 60 }, 'e2e-hover48-w');
    const s = await newStep(page, EXPANDER, { x: 360, y: 80 }, 'e2e-hover48-s');
    await clickEmptyBoard(page);
    const k = await dropTool(page, cacheTool(page), 'cache', await regionPoint(page, { x: 360, y: 400 }));
    await clickEmptyBoard(page);
    const parts = [
      ['step', stNode(page, s), '.node', [0, 1, 2, 3]],
      ['cache', caNode(page, k), '.cache-chip', [0, 1, 2, 3]],
      ['circle', wfNode(page, w), 'svg.tri-shape', [0, 3, 6, 9]],
    ] as const;
    for (const [name, node, inner, pts] of parts) {
      for (const n of pts) {
        const h = node.locator(`.react-flow__handle[data-handleid="p${n}"]`);
        await page.mouse.move(5, 5);
        await page.waitForTimeout(300);
        const rest = await c(h);
        const ib = (await node.locator(inner).first().boundingBox())!;
        await page.mouse.move(ib.x + ib.width / 2, ib.y + ib.height / 2);
        await page.waitForTimeout(300);
        const hov = await c(h);
        expect(hov.w, `${name} p${n}: the point grows on hover`).toBeGreaterThan(rest.w + 1);
        expect(Math.hypot(hov.x - rest.x, hov.y - rest.y), `${name} p${n}: the point keeps its centre on hover (was 0.75 px off)`).toBeLessThan(0.2);
      }
    }
  });
});
