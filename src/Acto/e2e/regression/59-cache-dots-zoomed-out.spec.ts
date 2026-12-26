import { test, expect } from '../fixtures';
import { cacheEdge, openAt, selectWorkflowAlone } from '../helpers';
import { seed } from '../seed';

// Regression 59 (user, 2026-12-26): cache lines are round dots, told apart from the dashes of running lines at any zoom. Zoomed out
// to a whole workflow the dots used to run together into a solid line: on screen the spacing is at least 4 px, with a real gap.

for (const zoom of [1, 0.5, 0.3, 0.15]) {
  test(`59 · a cache line's dots stay apart on screen at zoom ${zoom}, at rest and with its workflow selected`, async ({ page }, info) => {
    const id = await seed({
      steps: [{ key: 'S', name: 'e2e-u59-s', at: { x: 420, y: 60 } }],
      caches: [{ key: 'K', name: 'e2e-u59-k', root: 'e2e-u59-k', at: { x: 420, y: 460 } }],
      workflows: [{ key: 'W', name: 'e2e-u59-wf', at: { x: 100, y: 60 }, entry: ['S'], caches: ['K'] }],
    });
    await openAt(page, { x: 0, y: 0 }, zoom);
    const line = cacheEdge(page, id.W!, id.K!).locator('path.cache-line');
    const onScreen = async (what: string) => {
      await page.mouse.move(5, 5);
      await page.waitForTimeout(300); // the width eases
      const s = await line.evaluate((e) => {
        const cs = getComputedStyle(e), [dash, step] = cs.strokeDasharray.split(/[ ,]+/).map(parseFloat);
        return { dash, step: step!, dot: parseFloat(cs.strokeWidth), cap: cs.strokeLinecap };
      });
      expect(s.dash, `${what}: dots, not dashes`).toBe(0);
      expect(s.cap).toBe('round');
      expect(s.step * zoom, `${what}: spacing`).toBeGreaterThanOrEqual(3.99);
      expect((s.step - s.dot) * zoom, `${what}: the gap between two dots`).toBeGreaterThanOrEqual(2);
      expect(s.dot * zoom, `${what}: a dot`).toBeGreaterThanOrEqual(1.29);
      return s.dot;
    };
    const rest = await onScreen('at rest');
    await page.screenshot({ path: info.outputPath('rest.png') });
    await selectWorkflowAlone(page, id.W!);
    expect(await onScreen('its workflow selected'), 'wider than at rest').toBeGreaterThan(rest);
    await page.screenshot({ path: info.outputPath('selected.png') });
  });
}
