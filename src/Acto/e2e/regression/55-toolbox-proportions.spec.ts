import type { Locator } from '@playwright/test';
import { test, expect } from '../fixtures';
import { cacheTool, openAt, workflowTool } from '../helpers';

// Regression 55 (user, 2026-12-26): "on toolbox the workflow size not proportional"; "do all three". The toolbox's workflow
// circle, cache and steps are the board's items at one scale, at any panel width, and wear the board's thin borders.
const BOARD = { circle: 120, step: 210, cacheW: 160, cacheH: 56 }; // src/board/geometry.ts
const size = async (l: Locator) => { const b = (await l.boundingBox())!; return b; };
const css = (l: Locator, p: string) => l.evaluate((e, k) => getComputedStyle(e).getPropertyValue(k), p);

for (const theme of ['light', 'dark'] as const) {
  test(`55 · toolbox items are at the board's proportions, with its borders (${theme})`, async ({ page }, info) => {
    await page.addInitScript((t) => localStorage.setItem('acto.theme', t), theme);
    await openAt(page);
    const tools = page.locator('[data-panel="toolbox"]');
    const circle = workflowTool(page).locator('.wf-circle');
    const cache = cacheTool(page);
    const step = page.getByTestId('toolbox-step').first();
    // the hint is in the section's title, on one line, not on the items [user, 2026-12-26]
    const title = tools.getByRole('heading', { name: 'Create - drop on the board' });
    expect((await size(title)).height, 'the title is one line').toBeLessThan(20);
    await expect(tools.getByText('drop on the board')).toHaveCount(1);
    const check = async (at: string) => {
      const [c, k, s] = [await size(circle), await size(cache), await size(step)];
      const scale = s.width / BOARD.step;
      expect(Math.abs(c.width - BOARD.circle * scale), `${at}: circle ${c.width} at scale ${scale}`).toBeLessThan(1);
      expect(Math.abs(c.height - c.width), `${at}: the circle is round`).toBeLessThan(0.5);
      expect(Math.abs(k.width - BOARD.cacheW * scale), `${at}: cache width ${k.width}`).toBeLessThan(1);
      expect(Math.abs(k.height - BOARD.cacheH * scale), `${at}: cache height ${k.height}`).toBeLessThan(1);
      // the names fit
      const nm = await size(workflowTool(page).locator('.wf-nm'));
      expect(nm.y + nm.height).toBeLessThan(c.y + c.height);
      expect(await cache.evaluate((e) => e.scrollWidth <= e.clientWidth), `${at}: the cache's name fits`).toBe(true);
      await tools.screenshot({ path: info.outputPath(`toolbox-${at}.png`) });
      return s.width;
    };
    const w0 = await check('default');
    // a narrower column, as a resized panel gives (the items follow their column, not the window)
    await page.locator('.tools-body').evaluate((e) => { (e as HTMLElement).style.paddingRight = '32px'; });
    expect(await check('narrower')).toBeLessThan(w0);

    // the workflow's name reads on its circle, which is light in both themes
    const lum = (c: string) => { const [r, g, b] = c.match(/[\d.]+/g)!.map(Number); return 0.2126 * r! + 0.7152 * g! + 0.0722 * b!; };
    const ink = lum(await css(workflowTool(page).locator('.wf-nm'), 'color')), fill = lum(await css(circle.locator('.tri-body'), 'fill'));
    expect(Math.abs(fill - ink), 'the name stands out from the circle').toBeGreaterThan(120);

    // the board's borders: a real step card and cache beside the toolbox's
    for (const [tool, card] of [[step, '.react-flow__node-step .node'], [cache, '.react-flow__node-cache .cache-chip']] as const) {
      const real = page.locator(card).first();
      for (const p of ['border-top-width', 'border-top-color', 'border-top-left-radius', 'background-color', 'background-image']) {
        expect(await css(tool, p), `${card} ${p}`).toBe(await css(real, p));
      }
    }
  });
}
