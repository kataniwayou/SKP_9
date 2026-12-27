import { test, expect } from '../fixtures';
import { cacheEdge, entryEdge, openAt, wireEdge } from '../helpers';
import { seed } from '../seed';

// Regression 62 (2026-12-27): a dash pattern drawn at every zoom level made Chrome's GPU process grow (0.2 to 1 GB in 5 minutes of
// zooming, only partly given back). While the zoom changes, running lines and cache lines are solid; dashes and dots are back a
// quarter second after it stops, and the dashes' own animation never restarts. Panning changes nothing. The live read is a stub.

test('62 · running lines and cache lines are solid while the board zooms, dashed and dotted again after', async ({ page }) => {
  const id = await seed({
    steps: [{ key: 'A', name: 'e2e-u62-a', at: { x: 420, y: 80 }, next: ['B'] }, { key: 'B', name: 'e2e-u62-b', at: { x: 760, y: 80 } }],
    caches: [{ key: 'K', name: 'e2e-u62-k', root: 'e2e-u62-k', at: { x: 420, y: 400 } }],
    workflows: [{ key: 'W', name: 'e2e-u62-wf', at: { x: 100, y: 60 }, entry: ['A'], entryCrons: { A: '0 * * * * *' }, caches: ['K'] }],
  });
  await page.routeWebSocket('**/api/hubs/liveness', (ws) => { ws.close(); });
  await page.route('**/api/v1/orchestration/live', async (route) => {
    if (route.request().method() !== 'GET') return route.fallback();
    const answer = await route.fetch();
    return route.fulfill({ response: answer, json: [...((await answer.json()) as string[]), id.W!] });
  });
  await openAt(page, { x: 0, y: 0 }, 1);
  const wire = wireEdge(page, id.A!, id.B!).locator('.wire'), entry = entryEdge(page, id.W!, id.A!).locator('.entry-line');
  const dots = cacheEdge(page, id.W!, id.K!).locator('path.cache-line');
  await expect(wire).toHaveClass(/\brunning\b/, { timeout: 25_000 });
  const look = async () => Promise.all([wire, entry, dots].map((l) => l.evaluate((e) => getComputedStyle(e).strokeDasharray)));
  expect(await look()).toEqual(['7px, 4px', '7px, 4px', '0px, 5px']);
  const started = await wire.evaluate((e) => { const a = e.getAnimations()[0]!; (window as unknown as { __a: Animation }).__a = a; return a.playState; });
  expect(started).toBe('running');

  // every frame with a changed zoom is recorded in the page: a read from here could come after the quarter second
  await page.evaluate(() => {
    const w = window as unknown as { __seen: string[] }; w.__seen = [];
    const v = document.querySelector<HTMLElement>('.react-flow__viewport')!, lines = [...document.querySelectorAll('.wire.running, .entry-line.running, path.cache-line')];
    const scale = () => /scale\(([^)]+)/.exec(v.style.transform)?.[1];
    let last = scale();
    const tick = () => { const s = scale(); if (s !== last) { last = s; w.__seen.push(...lines.map((l) => getComputedStyle(l).strokeDasharray)); } requestAnimationFrame(tick); };
    requestAnimationFrame(tick);
  });
  await page.mouse.move(600, 600);
  for (let i = 0; i < 6; i++) { await page.mouse.wheel(0, 60); await page.waitForTimeout(80); }
  const seen = await page.evaluate(() => (window as unknown as { __seen: string[] }).__seen);
  expect(seen.length, 'the board zoomed').toBeGreaterThan(5);
  expect([...new Set(seen)], 'solid while zooming').toEqual(['none']);

  await expect(page.locator('.board.zooming')).toHaveCount(0);
  const after = await look();
  expect(after.slice(0, 2)).toEqual(['7px, 4px', '7px, 4px']);
  expect(after[2]).toMatch(/^0px, /);
  expect(await wire.evaluate((e) => e.getAnimations()[0] === (window as unknown as { __a: Animation }).__a), 'the same animation runs on').toBe(true);
});
