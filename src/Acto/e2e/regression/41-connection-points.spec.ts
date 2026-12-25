import type { Locator, Page } from '@playwright/test';
import { test, expect } from '../fixtures';
import { cacheEdge, caNode, clickEmptyBoard, dragFromHandle, entryEdge, openAt, pickEdge, save, stNode, toolbar, unsavedCount, wfNode, wireEdge } from '../helpers';
import { query } from '../db';
import { seed } from '../seed';

// Regression 41 (2026-12-24, connection points): a step or cache card has one point per side (p0 right, p1 bottom, p2 left,
// p3 top); the workflow is a circle with twelve points (p0 at 3 o'clock, clockwise). A line runs from the point it was drawn
// from to the point it was dropped on; Push stores both on its row (from_point/to_point on step_next_steps,
// workflow_entry_steps, workflow_caches) and a reload draws each end on its point. Every kind of line, ghosts too, has the
// one hover glow and the one selected look (.sel, own colour, 3.6, neutral halo). A step cannot draw onto the circle. Rotate is gone (39 removed).

const P = 'e2e-pts41';
const pt = (node: Locator, n: number) => node.locator(`.react-flow__handle[data-handleid="p${n}"]`);

async function centreOf(l: Locator) {
  const b = (await l.boundingBox())!;
  return { x: b.x + b.width / 2, y: b.y + b.height / 2 };
}
/** Draw from point `from` of one node to point `to` of another: hover the source first (its points show), grab, drop on the target point. */
async function draw(page: Page, source: Locator, from: number, target: Locator, to: number) {
  await page.mouse.move(...Object.values(await centreOf(source)) as [number, number]);
  await page.waitForTimeout(150);
  await dragFromHandle(page, pt(source, from), await centreOf(pt(target, to)));
}
/** The two ends of a drawn path, on screen. */
const ends = (path: Locator) => path.evaluate((el) => {
  const p = el as SVGPathElement, m = p.getScreenCTM()!, L = p.getTotalLength();
  return [0, L].map((l) => { const q = p.getPointAtLength(l); return { x: q.x * m.a + q.y * m.c + m.e, y: q.x * m.b + q.y * m.d + m.f }; });
});
async function nearestPoint(node: Locator, at: { x: number; y: number }) {
  const hs = node.locator('.react-flow__handle[data-handleid^="p"]');
  let best = { id: '', d: Infinity };
  for (let i = 0; i < (await hs.count()); i++) {
    const c = await centreOf(hs.nth(i));
    const d = Math.hypot(c.x - at.x, c.y - at.y);
    if (d < best.d) best = { id: (await hs.nth(i).getAttribute('data-handleid'))!, d };
  }
  return best;
}
/** Each end of the line sits on its expected point (the nearest point of its node, within a head's length). */
async function expectEndsOn(path: Locator, a: Locator, ap: number, b: Locator, bp: number, what: string) {
  const [s, e] = await ends(path);
  const fwd = [await nearestPoint(a, s!), await nearestPoint(b, e!)];
  const rev = [await nearestPoint(a, e!), await nearestPoint(b, s!)];
  const ok = (r: { id: string; d: number }[]) => r[0]!.id === `p${ap}` && r[1]!.id === `p${bp}` && r[0]!.d < 20 && r[1]!.d < 20;
  expect(ok(fwd) || ok(rev), `${what}: ends on p${ap} → p${bp} (fwd ${JSON.stringify(fwd)}, rev ${JSON.stringify(rev)})`).toBe(true);
}
async function midpoint(path: Locator) {
  return path.evaluate((el) => {
    const p = el as SVGPathElement, q = p.getPointAtLength(p.getTotalLength() / 2), m = p.getScreenCTM()!;
    return { x: q.x * m.a + q.y * m.c + m.e, y: q.x * m.b + q.y * m.d + m.f };
  });
}
const accentRgb = (page: Page) => page.evaluate(() => {
  const d = document.createElement('div');
  d.style.color = 'var(--accent)';
  document.body.appendChild(d);
  const c = getComputedStyle(d).color;
  d.remove();
  return c;
});
const strokeOf = (el: Locator) => el.evaluate((e) => getComputedStyle(e).stroke);
async function expectGlowOnHover(page: Page, drawn: Locator, what: string) {
  await page.mouse.move(5, 5);
  await page.waitForTimeout(260);
  expect(await drawn.evaluate((el) => getComputedStyle(el).filter), `${what}: no glow before hover`).toBe('none');
  const m = await midpoint(drawn);
  await page.mouse.move(m.x, m.y);
  await page.waitForTimeout(260);
  expect(await drawn.evaluate((el) => getComputedStyle(el).filter), `${what}: hover glow`).toMatch(/drop-shadow/);
}
async function expectSelectedLook(page: Page, edge: Locator, g: Locator, drawn: Locator, what: string) {
  await clickEmptyBoard(page);
  await page.mouse.move(5, 5);
  await page.waitForTimeout(260);
  const rest = await strokeOf(drawn);
  const restW = parseFloat(await drawn.evaluate((el) => getComputedStyle(el).strokeWidth));
  const halos = g.locator('.line-halo');
  await expect(halos, `${what}: two halo bands`).toHaveCount(2);
  for (const h of await halos.all()) expect(await strokeOf(h), `${what}: no halo at rest`).toBe('rgba(0, 0, 0, 0)');
  await pickEdge(page, edge);
  await expect(g, `${what}: .sel`).toHaveClass(/\bsel\b/);
  await page.mouse.move(5, 5); // off the line: the selected look, not the hover
  await page.waitForTimeout(260);
  const s = await drawn.evaluate((el) => { const c = getComputedStyle(el); return { stroke: c.stroke, width: c.strokeWidth }; });
  // [user, 2026-12-24] a picked line keeps its own colour (never the accent, which read as an entry condition), with a neutral halo
  expect(s.stroke, `${what}: keeps its own stroke`).toBe(rest);
  expect(s.stroke, `${what}: not the accent`).not.toBe(await accentRgb(page));
  // picked lines are thinner since 12-25 [user, 2026-12-25]: an entry or cache line 2.8 px, a step wire its own width + .3 px
  if (what.startsWith('wire')) expect(Math.abs(parseFloat(s.width) - (restW + 0.3)), `${what}: its width + .3 px`).toBeLessThan(0.05);
  else expect(s.width, `${what}: 2.8 wide`).toBe('2.8px');
  for (const h of await halos.all()) expect(await strokeOf(h), `${what}: halo shown`).toMatch(/^rgba\(\d+, \d+, \d+, 0\.\d+\)$/);
}

test.describe('41 · connection points', () => {
  test('lines run point to point, Push stores the points, a reload draws them; hover and selected look on lines and ghosts; no step onto the circle', async ({ page }, info) => {
    const id = await seed({
      caches: [{ key: 'k', name: `${P}-cache`, at: { x: -380, y: 220 } }],
      steps: [
        { key: 'a', name: `${P}-a`, at: { x: 420, y: 20 } },
        { key: 'b', name: `${P}-b`, at: { x: 420, y: 380 } },
      ],
      // a workflow needs an entry to be stored: B's arrow is seeded, A's is drawn
      workflows: [{ key: 'W', name: `${P}-wf`, at: { x: 0, y: 200 }, entry: ['b'] }],
    });
    const [a, b, k, W] = [id.a!, id.b!, id.k!, id.W!];
    await openAt(page, { x: -460, y: -20 }, 0.7);
    const A = stNode(page, a), B = stNode(page, b), K = caNode(page, k), C = wfNode(page, W);

    // draw: wire A bottom → B top; entry circle 9 (12 o'clock) → A left; cache line circle 6 (9 o'clock) → cache right
    await draw(page, A, 1, B, 3);
    await expect(wireEdge(page, a, b)).toHaveCount(1);
    await draw(page, C, 9, A, 2);
    await expect(entryEdge(page, W, a)).toHaveCount(1);
    await draw(page, C, 6, K, 0);
    await expect(cacheEdge(page, W, k)).toHaveCount(1);
    await page.screenshot({ path: info.outputPath('1-drawn.png') });

    // Push: Postgres holds each line's two points
    expect((await save(page)).applied).toBe(true);
    const one = (sql: string) => query(sql).map((r) => r.join(','));
    expect(one(`select from_point, to_point from step_next_steps where step_id = '${a}' and next_step_id = '${b}'`), 'wire').toEqual(['1,3']);
    expect(one(`select from_point, to_point from workflow_entry_steps where workflow_id = '${W}' and step_id = '${a}'`), 'entry').toEqual(['9,2']);
    expect(one(`select from_point, to_point from workflow_caches where workflow_id = '${W}' and cache_id = '${k}'`), 'cache line').toEqual(['6,0']);

    // reload: nothing to push, each line's ends on its points
    await page.reload();
    await expect(wireEdge(page, a, b)).toHaveCount(1);
    expect(await unsavedCount(page)).toBe(0);
    const kinds = [
      { what: 'wire', edge: wireEdge(page, a, b), g: 'g.link-wire', drawn: 'path.wire', tb: 'wire' as const, from: [A, 1], to: [B, 3], ghost: `ghost:wire:${a}:${b}` },
      { what: 'entry arrow', edge: entryEdge(page, W, a), g: 'g.entry-edge', drawn: 'path.entry-line', tb: 'entry' as const, from: [C, 9], to: [A, 2], ghost: `ghost:entry:${W}:${a}` },
      { what: 'cache line', edge: cacheEdge(page, W, k), g: 'g.cache-edge', drawn: 'path.cache-line', tb: 'cacheLink' as const, from: [C, 6], to: [K, 0], ghost: `ghost:cacheLink:${W}:${k}` },
    ] as const;
    for (const x of kinds) await expectEndsOn(x.edge.locator(x.drawn), x.from[0], x.from[1], x.to[0], x.to[1], x.what);
    await page.screenshot({ path: info.outputPath('2-reloaded.png') });

    // hover glow and selected look on each kind; then delete it and the ghost has the same
    for (const x of kinds) {
      await clickEmptyBoard(page);
      await expectGlowOnHover(page, x.edge.locator(x.drawn), x.what);
      await expectSelectedLook(page, x.edge, x.edge.locator(x.g), x.edge.locator(x.drawn), x.what);
      await toolbar(page, x.tb).getByRole('button', { name: 'Delete', exact: true }).click();
      const gh = page.locator(`.react-flow__edge.ghost[data-id="${x.ghost}"]`);
      await expect(gh, `${x.what}: ghost`).toHaveCount(1);
      await clickEmptyBoard(page);
      await expectGlowOnHover(page, gh.locator(x.drawn), `${x.what} ghost`);
      await expectSelectedLook(page, gh, gh.locator(x.g), gh.locator(x.drawn), `${x.what} ghost`);
    }
    await page.screenshot({ path: info.outputPath('3-ghosts.png') });

    // a step's point dropped on the circle adds nothing
    await clickEmptyBoard(page);
    const edges = await page.locator('.react-flow__edge').count();
    const unsaved = await unsavedCount(page);
    await draw(page, B, 2, C, 0);
    await page.waitForTimeout(300);
    expect(await page.locator('.react-flow__edge').count(), 'no line added').toBe(edges);
    expect(await unsavedCount(page), 'nothing to push added').toBe(unsaved);
  });
});
