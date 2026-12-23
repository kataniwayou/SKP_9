import type { Locator, Page } from '@playwright/test';
import { test, expect } from '../fixtures';
import { caNode, cacheEdge, captureDiagram, clickEmptyBoard, entryEdge, openAt, pickCache, pickStep, pickWorkflow, save, selbar, stNode, toolbar, unsavedCount, wfNode, wireEdge } from '../helpers';
import { query, storedCacheLinks, storedLinks } from '../db';
import { seed } from '../seed';

// Regression 39 (user, 2026-12-23, mock option A, "90° only"): Rotate on a step's, a triangle's and a cache's toolbar turns it
// a quarter turn clockwise (one undoable edit); the selection bar's Rotate turns each picked one. What turns is where lines
// attach: a step's in and out, a triangle's tip and back, a cache's entry; the words stay upright. Turning clears the bends
// of the lines on the item. The turn is pushed with the board (BaseAPI rotation column), drawn in the Kibana picture and
// kept across a reload. Four presses come back to the row as loaded.

const P = 'e2e-rot39';

const rot = (node: Locator) => node.evaluate((el) => el.querySelector('[data-rotation]')?.getAttribute('data-rotation') ?? '0');
const handleSide = (node: Locator, id: string) => node.locator(`.react-flow__handle[data-handleid="${id}"]`).getAttribute('data-handlepos');
const rotate = (page: Page, kind: 'step' | 'workflow' | 'cache') => toolbar(page, kind).getByRole('button', { name: 'Rotate', exact: true }).click();
const undo = (page: Page) => page.keyboard.press('Control+z');
const redo = (page: Page) => page.keyboard.press('Control+y');

/** A drawn path's two ends and its heading over its last and first few units (degrees, 0 = rightward, 90 = downward). */
const ends = (path: Locator) => path.evaluate((el) => {
  const p = el as SVGPathElement, L = p.getTotalLength(), m = p.getScreenCTM()!;
  const S = (q: DOMPoint) => ({ x: q.x * m.a + q.y * m.c + m.e, y: q.x * m.b + q.y * m.d + m.f });
  const deg = (a: DOMPoint, b: DOMPoint) => Math.round(Math.atan2(b.y - a.y, b.x - a.x) * 180 / Math.PI);
  return { start: S(p.getPointAtLength(0)), end: S(p.getPointAtLength(L)), leave: deg(p.getPointAtLength(0), p.getPointAtLength(4)), arrive: deg(p.getPointAtLength(L - 4), p.getPointAtLength(L)) };
});
const centreOf = async (l: Locator) => { const b = (await l.boundingBox())!; return { x: b.x + b.width / 2, y: b.y + b.height / 2 }; };
async function pull(page: Page, path: Locator, dx: number, dy: number) {
  const p = await path.evaluate((el) => {
    const q = el as SVGPathElement, pt = q.getPointAtLength(q.getTotalLength() / 2), m = q.getScreenCTM()!;
    return { x: pt.x * m.a + pt.y * m.c + m.e, y: pt.x * m.b + pt.y * m.d + m.f };
  });
  await page.mouse.move(p.x, p.y);
  await page.mouse.down();
  await page.mouse.move(p.x + dx, p.y + dy, { steps: 12 });
  await page.mouse.up();
}
const stored = (table: 'steps' | 'workflows' | 'caches', id: string) => query(`select coalesce(rotation::text, '') from ${table} where id = '${id}'`)[0]?.[0];

test.describe('39 · rotate', () => {
  test('toolbar Rotate turns a step, a triangle and a cache; bends clear; undo; selection bar; push stores it; Kibana draws it; reload keeps it', async ({ page }, info) => {
    const id = await seed({
      caches: [{ key: 'k', name: `${P}-cache`, at: { x: 0, y: 520 } }],
      steps: [
        { key: 'a', name: `${P}-a`, at: { x: 320, y: 80 }, next: ['b'] },
        { key: 'b', name: `${P}-b`, at: { x: 760, y: 320 } },
      ],
      workflows: [{ key: 'W', name: `${P}-wf`, at: { x: 0, y: 160 }, entry: ['a'], caches: ['k'] }],
    });
    const [a, b, W, k] = [id.a!, id.b!, id.W!, id.k!];
    await openAt(page, { x: -60, y: 0 }, 0.8);
    const A = stNode(page, a), B = stNode(page, b), T = wfNode(page, W), K = caNode(page, k);
    const wireAB = wireEdge(page, a, b), lineWK = cacheEdge(page, W, k), arrowWA = entryEdge(page, W, a);

    // bend the wire into b and the cache line, so turning b and W must clear them
    await pull(page, wireAB.locator('path.wire'), 0, 90);
    await expect(wireAB.locator('g.link-wire')).toHaveAttribute('data-bent', 'true');
    await pull(page, lineWK.locator('path.cache-line'), -60, 0);
    await expect(lineWK.locator('g.cache-edge')).toHaveAttribute('data-bent', 'true');
    expect(await handleSide(B, 'in')).toBe('left');

    // the step: in on top, out on the bottom; its wire comes in from above, straight down, and is no longer bent
    await pickStep(page, b);
    await expect(toolbar(page, 'step').getByRole('button')).toHaveText(['Copy', 'Rotate', 'Delete', 'Remove']);
    await rotate(page, 'step');
    expect(await rot(B)).toBe('90');
    expect([await handleSide(B, 'in'), await handleSide(B, 'out')]).toEqual(['top', 'bottom']);
    await expect(wireAB.locator('g.link-wire')).not.toHaveAttribute('data-bent', 'true');
    const w = await ends(wireAB.locator('path.wire'));
    expect(Math.abs(w.arrive - 90), `arrives downward (${w.arrive}°)`).toBeLessThanOrEqual(3);
    const inTop = await centreOf(B.locator('.react-flow__handle[data-handleid="in"]'));
    expect(Math.abs(w.end.x - inTop.x), 'ends over the top handle').toBeLessThan(4);
    expect(w.end.y).toBeLessThan(inTop.y + 2);
    await page.screenshot({ path: info.outputPath('1-step-turned.png') });

    // one undo puts the turn and the bend back; redo turns it again
    await undo(page);
    expect(await rot(B)).toBe('0');
    await expect(wireAB.locator('g.link-wire')).toHaveAttribute('data-bent', 'true');
    await redo(page);
    expect(await rot(B)).toBe('90');

    // the triangle: tip down, back up; its entry arrow leaves straight down; its cache line's bend is cleared
    await clickEmptyBoard(page);
    await pickWorkflow(page, W);
    await expect(toolbar(page, 'workflow').getByRole('button', { name: 'Rotate', exact: true })).toBeVisible();
    await rotate(page, 'workflow');
    expect(await rot(T)).toBe('90');
    expect([await handleSide(T, 'tip'), await handleSide(T, 'back')]).toEqual(['bottom', 'top']);
    await expect(T.locator('.tri.upright')).toHaveCount(1);
    await expect(lineWK.locator('g.cache-edge')).not.toHaveAttribute('data-bent', 'true');
    const e = await ends(arrowWA.locator('path.entry-line'));
    expect(Math.abs(e.leave - 90), `entry leaves downward (${e.leave}°)`).toBeLessThanOrEqual(3);

    // the cache: twice, its entry on the bottom
    await clickEmptyBoard(page);
    await pickCache(page, k);
    await rotate(page, 'cache');
    await rotate(page, 'cache');
    expect(await rot(K)).toBe('180');
    expect(await handleSide(K, 'in')).toBe('bottom');
    await page.screenshot({ path: info.outputPath('2-all-turned.png') });

    // the selection bar turns each picked one: a 0 → 90, k 180 → 270
    await clickEmptyBoard(page);
    await pickStep(page, a);
    await pickCache(page, k, true);
    await selbar(page).getByRole('button', { name: 'Rotate', exact: true }).click();
    expect([await rot(A), await rot(K)]).toEqual(['90', '270']);
    expect(await handleSide(K, 'in')).toBe('left');
    await clickEmptyBoard(page);

    // push: BaseAPI and Postgres hold the turns, the bends are gone, and the Kibana picture draws the triangle turned
    const svg = await captureDiagram(page, W, async () => expect((await save(page)).applied).toBe(true));
    expect([stored('steps', a), stored('steps', b), stored('workflows', W), stored('caches', k)]).toEqual(['90', '90', '90', '270']);
    expect(storedLinks(a)[b], 'the wire bend is cleared in Postgres').toBeNull();
    expect(storedCacheLinks(W)[k], 'the cache line bend is cleared in Postgres').toBeNull();
    const pic = await page.evaluate((s) => {
      const d = new DOMParser().parseFromString(s, 'image/svg+xml');
      const ys = d.querySelector('polygon')!.getAttribute('points')!.split(' ').map((p) => Number(p.split(',')[1]));
      const entry = d.querySelector('path[data-part="entry"]')!.getAttribute('d')!;
      return { bottom: Math.max(...ys), entryStartY: Number(entry.split(' ')[2]), error: !!d.querySelector('parsererror') };
    }, svg);
    expect(pic.error).toBe(false);
    expect(Math.abs(pic.entryStartY - pic.bottom), 'the picture\'s entry arrow leaves the turned tip at the bottom').toBeLessThan(1);

    // a reload draws the turns as pushed, with nothing left to push
    await page.reload();
    await expect(B).toBeVisible();
    expect([await rot(A), await rot(B), await rot(T), await rot(K)]).toEqual(['90', '90', '90', '270']);
    expect(await handleSide(B, 'in')).toBe('top');
    expect(await unsavedCount(page)).toBe(0);

    // four presses come back to where it started: b 90 → 180 → 270 → 0 → 90 is the row as pushed, nothing to push
    await clickEmptyBoard(page);
    await pickStep(page, b);
    for (const want of ['180', '270', '0', '90']) { await rotate(page, 'step'); expect(await rot(B)).toBe(want); }
    expect(await unsavedCount(page), 'a full circle is no change').toBe(0);
    await page.screenshot({ path: info.outputPath('3-reloaded.png') });
  });
});
