import type { Page } from '@playwright/test';
import { test, expect } from '../fixtures';
import { cacheEdge, captureDiagram, caNode, clickEmptyBoard, dragBy, entryEdge, field, link, openAt, pickEdge, save, tab, toolbar, unsavedCount, validateStored } from '../helpers';
import { needsChat, say } from '../chatTurn';
import { storedCacheLinks } from '../db';
import { seed } from '../seed';
import { API, apply, bodyOf, getJson, type Row } from '../stack';

// Regression 17 (user, 2026-11-30): "the bending wire behavior should be applied on cache wire as well", and "remove the cron
// labels on canvas".
// The canvas: a workflow's dashed line to a cache bends as a wire does: the open hand, the closed one while dragging, the grabbed
// spot under the cursor, the dashed natural curve, a line brought back onto it snaps straight, a still press still picks, one drag
// one undo step. It always leaves the triangle's back leftward and enters the cache from above, and stays dashed. A moved cache
// keeps the bend, a deleted line's ghost keeps it and Restore brings it back, a line linked anew starts straight. Save stores it on
// the workflow-cache link (workflow_caches.bend_x/bend_y, read here from Postgres), the published diagram draws it, a reload draws
// it. BaseAPI: cacheBends on the workflow DTOs, the step wire's rules. The chat reads and sets it (real model, when configured).
// The entry arrows: an arrow that fires shows no cron; one that never fires still says why.

type Bends = { cacheId: string; x: number; y: number }[];
const P = 'e2e-cbend17';
const group = (page: Page, wf: string, c: string) => cacheEdge(page, wf, c).locator('g.cache-edge');
const drawn = (page: Page, wf: string, c: string) => cacheEdge(page, wf, c).locator('path.cache-line');

/** A workflow entering one step, linked to one cache down-left of it (the usual place). */
const SEED = (tag: string) => ({
  steps: [{ key: 'a', name: `${P}-${tag}-a`, at: { x: 820, y: 160 } }],
  caches: [{ key: 'c', name: `${P}-${tag}-c`, root: `${P}-${tag}-c`, at: { x: 180, y: 420 } }],
  workflows: [{ key: 'W', name: `${P}-${tag}-wf`, at: { x: 480, y: 160 }, entry: ['a'], caches: ['c'] }],
});

async function along(page: Page, wf: string, c: string, f: number) {
  return drawn(page, wf, c).evaluate((el, frac) => {
    const p = el as SVGPathElement;
    const q = p.getPointAtLength(p.getTotalLength() * frac);
    const m = p.getScreenCTM()!;
    return { x: q.x * m.a + q.y * m.c + m.e, y: q.x * m.b + q.y * m.d + m.f };
  }, f);
}
/** The line's direction (degrees, 0 rightward, 90 downward) over its first units and over its last. */
const ends = (page: Page, wf: string, c: string) => drawn(page, wf, c).evaluate((el) => {
  const p = el as SVGPathElement, L = p.getTotalLength();
  const deg = (a: DOMPoint, b: DOMPoint) => Math.atan2(b.y - a.y, b.x - a.x) * 180 / Math.PI;
  return { leave: deg(p.getPointAtLength(0), p.getPointAtLength(3)), enter: deg(p.getPointAtLength(L - 3), p.getPointAtLength(L)) };
});
async function bend(page: Page, wf: string, c: string, f: number, dx: number, dy: number, release = true) {
  const p = await along(page, wf, c, f);
  await page.mouse.move(p.x, p.y);
  await page.mouse.down();
  await page.mouse.move(p.x + dx, p.y + dy, { steps: 12 });
  if (release) await page.mouse.up();
  return { x: p.x + dx, y: p.y + dy };
}
/** The screen point of the line's middle: where its first half ends in the path (the bent dot's place, where a bend is measured). */
const middle = (page: Page, wf: string, c: string) => drawn(page, wf, c).evaluate((el) => {
  const n = (el.getAttribute('d')!.match(/-?\d+(\.\d+)?/g) ?? []).map(Number);
  const [x, y] = [n[6]!, n[7]!];
  const m = (el as SVGPathElement).getScreenCTM()!;
  return { x: x * m.a + y * m.c + m.e, y: x * m.b + y * m.d + m.f };
});
const centre = (b: { x: number; y: number; width: number; height: number } | null) => ({ x: b!.x + b!.width / 2, y: b!.y + b!.height / 2 });
const near = (a: { x: number; y: number }, b: { x: number; y: number }, eps: number) => expect(Math.hypot(a.x - b.x, a.y - b.y)).toBeLessThan(eps);
const undo = (page: Page) => page.keyboard.press('Control+z');
const redo = (page: Page) => page.keyboard.press('Control+y');
/** Leaves leftward (within 3 degrees of 180) and enters downward (within 3 of 90). */
async function heldEnds(page: Page, wf: string, c: string) {
  const e = await ends(page, wf, c);
  expect(Math.abs(Math.abs(e.leave) - 180), `leaves the triangle's back leftward (${e.leave.toFixed(1)})`).toBeLessThan(3);
  expect(Math.abs(e.enter - 90), `enters the cache from above (${e.enter.toFixed(1)})`).toBeLessThan(3);
}

test.describe('cache-line bends', () => {
  test('the gesture: the hand, the grabbed spot under the cursor, the guide, the ends held, still dashed, a still press picks, one undo step, snap straight', async ({ page }) => {
    const id = await seed(SEED('gesture'));
    const [W, c] = [id.W!, id.c!];
    await openAt(page);
    await expect(cacheEdge(page, W, c)).toHaveCount(1);
    const straight = await drawn(page, W, c).getAttribute('d');
    const straightMid = await middle(page, W, c);
    await heldEnds(page, W, c);

    expect(await cacheEdge(page, W, c).locator('path.edge-hit').evaluate((el) => getComputedStyle(el).cursor)).toBe('grab');

    // a still press is a click: the line is picked (its toolbar), nothing bends, nothing is unsaved
    await pickEdge(page, cacheEdge(page, W, c));
    await expect(toolbar(page, 'cacheLink').getByRole('button', { name: 'Delete', exact: true })).toBeVisible();
    expect(await drawn(page, W, c).getAttribute('d')).toBe(straight);
    expect(await unsavedCount(page)).toBe(0);

    // grabbed at 30 % and held mid-drag: the closed hand, the dashed natural curve, the grip under the cursor
    await clickEmptyBoard(page);
    // up and left, into open paper (a bend that put the middle over the cache block would hide its dot under the block)
    const cursor = await bend(page, W, c, 0.3, -70, -120, false);
    expect(await page.evaluate(() => document.body.classList.contains('wire-grabbing'))).toBe(true);
    await expect(cacheEdge(page, W, c).locator('.wire-guide')).toHaveCount(1);
    near(centre(await cacheEdge(page, W, c).locator('.wire-grip').boundingBox()), cursor, 3);
    await page.mouse.up();
    expect(await page.evaluate(() => document.body.classList.contains('wire-grabbing'))).toBe(false);
    await expect(cacheEdge(page, W, c).locator('.wire-guide')).toHaveCount(0);
    await expect(group(page, W, c)).toHaveAttribute('data-bent', 'true');
    await expect(cacheEdge(page, W, c).locator('.wire-bent'), 'a bent line marks its middle').toHaveCount(1);
    await heldEnds(page, W, c);
    expect(await drawn(page, W, c).evaluate((el) => getComputedStyle(el).strokeDasharray), 'still a dashed line').not.toBe('none');
    expect(await unsavedCount(page)).toBeGreaterThan(0);
    await expect(toolbar(page, 'cacheLink'), 'the click that ended the drag picked nothing').toHaveCount(0);

    // one drag, one undo step, both ways
    const bent = await drawn(page, W, c).getAttribute('d');
    await clickEmptyBoard(page);
    await undo(page);
    expect(await drawn(page, W, c).getAttribute('d')).toBe(straight);
    await redo(page);
    expect(await drawn(page, W, c).getAttribute('d')).toBe(bent);

    // grabbed by its middle and dropped on the natural curve's middle: it snaps straight (the guide turns solid first)
    const dot = centre(await cacheEdge(page, W, c).locator('.wire-bent').boundingBox());
    await page.mouse.move(dot.x, dot.y);
    await page.mouse.down();
    await page.mouse.move((dot.x + straightMid.x) / 2, (dot.y + straightMid.y) / 2, { steps: 6 });
    await page.mouse.move(straightMid.x + 2, straightMid.y - 2, { steps: 6 });
    await expect(cacheEdge(page, W, c).locator('.wire-guide.near')).toHaveCount(1);
    await page.mouse.up();
    await expect(group(page, W, c)).not.toHaveAttribute('data-bent', 'true');
    expect(await drawn(page, W, c).getAttribute('d')).toBe(straight);

    // pulled the other way, up and right past the triangle: still a curve, the ends still held
    await bend(page, W, c, 0.5, 260, -160);
    await expect(group(page, W, c)).toHaveAttribute('data-bent', 'true');
    await heldEnds(page, W, c);
  });

  test('the bend lives with its line: a moved cache keeps it, a ghost keeps it and Restore brings it back, a line linked anew starts straight', async ({ page }) => {
    const id = await seed(SEED('life'));
    const [W, c] = [id.W!, id.c!];
    await openAt(page);
    await bend(page, W, c, 0.5, -120, 60);
    await expect(group(page, W, c)).toHaveAttribute('data-bent', 'true');
    expect((await save(page)).applied).toBe(true);
    const stored = (await getJson<Row>(`/workflows/${W}`)).cacheBends as Bends;
    expect(stored).toHaveLength(1);
    expect(storedCacheLinks(W)[c], 'Postgres holds the bend').toEqual({ x: stored[0]!.x, y: stored[0]!.y });

    // a moved cache keeps its line's bend
    await dragBy(page, caNode(page, c), -60, 40);
    await expect(group(page, W, c)).toHaveAttribute('data-bent', 'true');
    await heldEnds(page, W, c);
    expect((await save(page)).applied).toBe(true);
    expect((await getJson<Row>(`/workflows/${W}`)).cacheBends).toEqual(stored);

    // deleted: the ghost line is drawn bent; Restore brings the line back bent, as stored
    await pickEdge(page, cacheEdge(page, W, c));
    await toolbar(page, 'cacheLink').getByRole('button', { name: 'Delete', exact: true }).click();
    const ghost = page.locator(`.react-flow__edge.ghost[data-id="ghost:cacheLink:${W}:${c}"]`);
    await expect(ghost).toHaveCount(1);
    await expect(ghost.locator('g.cache-edge')).toHaveAttribute('data-bent', 'true');
    await pickEdge(page, ghost);
    await toolbar(page, 'ghost').getByRole('button', { name: 'Restore' }).click();
    await expect(group(page, W, c)).toHaveAttribute('data-bent', 'true');
    expect(await unsavedCount(page), 'restored as stored: nothing to save').toBe(0);

    // deleted and saved, then linked again: straight; BaseAPI and Postgres hold a straight line
    await pickEdge(page, cacheEdge(page, W, c));
    await toolbar(page, 'cacheLink').getByRole('button', { name: 'Delete', exact: true }).click();
    expect((await save(page)).applied).toBe(true);
    expect(storedCacheLinks(W), 'the link row is gone, and its bend with it').toEqual({});
    await clickEmptyBoard(page);
    await link(page, W, c);
    await expect(group(page, W, c)).not.toHaveAttribute('data-bent', 'true');
    expect((await save(page)).applied).toBe(true);
    expect((await getJson<Row>(`/workflows/${W}`)).cacheBends).toEqual([]);
    expect(storedCacheLinks(W)).toEqual({ [c]: null });
  });

  test('Save stores the bend on the workflow-cache link (BaseAPI and Postgres agree), the published diagram draws it, a reload draws it; straightened, it is cleared', async ({ page }) => {
    const id = await seed(SEED('save'));
    const [W, c] = [id.W!, id.c!];
    await openAt(page);
    const checkBefore = (await validateStored(W)).problems.map((p) => p.gate).sort();
    await bend(page, W, c, 0.4, -140, 90);
    const d = await drawn(page, W, c).getAttribute('d');

    const svg = await captureDiagram(page, W, async () => expect((await save(page)).applied).toBe(true));
    const api = (await getJson<Row>(`/workflows/${W}`)).cacheBends as Bends;
    expect(api.map((x) => x.cacheId)).toEqual([c]);
    expect(storedCacheLinks(W)).toEqual({ [c]: { x: api[0]!.x, y: api[0]!.y } });
    expect(api[0]!.x, 'pulled left').toBeLessThan(-60);

    // the Kibana diagram draws the cache line bent (two halves), still dashed
    const lines = await page.evaluate((s) => [...new DOMParser().parseFromString(s, 'image/svg+xml').querySelectorAll('path[data-part="cache"]')]
      .map((p) => ({ d: p.getAttribute('d')!, dash: p.getAttribute('stroke-dasharray') })), svg);
    expect(lines).toHaveLength(1);
    expect(lines[0]!.d.match(/ C /g)).toHaveLength(2);
    expect(lines[0]!.dash).toBe('6 5');

    // a reload draws exactly what was saved
    await page.reload();
    await expect(cacheEdge(page, W, c)).toHaveCount(1);
    expect(await drawn(page, W, c).getAttribute('d')).toBe(d);

    // a bend is layout only: the stored workflow's check is what it was with a straight line
    expect((await validateStored(W)).problems.map((p) => p.gate).sort(), 'a bend changes nothing a workflow runs').toEqual(checkBefore);

    // dragged back onto its natural curve and saved: cleared
    const dot = centre(await cacheEdge(page, W, c).locator('.wire-bent').boundingBox());
    await page.mouse.move(dot.x, dot.y);
    await page.mouse.down();
    await page.mouse.move(dot.x - api[0]!.x / 2, dot.y - api[0]!.y / 2, { steps: 6 });
    await page.mouse.move(dot.x - api[0]!.x, dot.y - api[0]!.y, { steps: 6 });
    await page.mouse.up();
    await expect(group(page, W, c)).not.toHaveAttribute('data-bent', 'true');
    expect((await save(page)).applied).toBe(true);
    expect((await getJson<Row>(`/workflows/${W}`)).cacheBends).toEqual([]);
    expect(storedCacheLinks(W)).toEqual({ [c]: null });
  });
});

test.describe('BaseAPI cacheBends', () => {
  const put = (id: string, body: object) => fetch(`${API}/workflows/${id}`, { method: 'PUT', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) });
  const wfBody = async (id: string) => bodyOf(await getJson<Row>(`/workflows/${id}`));
  const TWO = (tag: string) => ({
    steps: [{ key: 'a', name: `${P}-${tag}-a`, at: { x: 400, y: 0 } }],
    caches: [{ key: 'x', name: `${P}-${tag}-x`, root: `${P}-${tag}-x`, at: { x: 0, y: 300 } }, { key: 'y', name: `${P}-${tag}-y`, root: `${P}-${tag}-y`, at: { x: 300, y: 300 } }],
    workflows: [{ key: 'W', name: `${P}-${tag}-wf`, at: { x: 100, y: 0 }, entry: ['a'], caches: ['x', 'y'] }],
  });

  test('null keeps, a list is the whole set, an empty list straightens, a removed cache takes its bend with it; Postgres holds each', async () => {
    const id = await seed(TWO('api'));
    const [W, x, y] = [id.W!, id.x!, id.y!];
    expect(storedCacheLinks(W)).toEqual({ [x]: null, [y]: null });

    let r = await put(W, { ...(await wfBody(W)), cacheBends: [{ cacheId: x, x: 12.5, y: -40 }] });
    expect(r.status).toBe(200);
    expect((await r.json()).cacheBends).toEqual([{ cacheId: x, x: 12.5, y: -40 }]);
    expect(storedCacheLinks(W)).toEqual({ [x]: { x: 12.5, y: -40 }, [y]: null });

    // a write without cacheBends (any caller that does not know bends) keeps them, and the crons with them
    const { cacheBends: _drop, ...plain } = await wfBody(W);
    r = await put(W, { ...plain, description: 'renamed by a bend-blind caller' });
    expect(r.status).toBe(200);
    expect(storedCacheLinks(W)).toEqual({ [x]: { x: 12.5, y: -40 }, [y]: null });

    // /model/apply (Acto's Save) carries it the same way
    const row = await getJson<Row>(`/workflows/${W}`);
    const ans = await apply([{ op: 'update', table: 'workflows', id: W, row: { ...bodyOf(row), cacheBends: [{ cacheId: y, x: 3, y: 4 }] }, updatedAt: row.updatedAt as string }]);
    expect(ans.applied).toBe(true);
    expect(storedCacheLinks(W)).toEqual({ [x]: null, [y]: { x: 3, y: 4 } });

    r = await put(W, { ...(await wfBody(W)), cacheBends: [] });
    expect(r.status).toBe(200);
    expect(storedCacheLinks(W)).toEqual({ [x]: null, [y]: null });

    // a cache removed takes its bend with it; linked again (without bends) it is straight
    await put(W, { ...(await wfBody(W)), cacheBends: [{ cacheId: x, x: 9, y: 9 }] });
    await put(W, { ...(await wfBody(W)), cacheIds: [y], cacheBends: null });
    expect(storedCacheLinks(W)).toEqual({ [y]: null });
    await put(W, { ...(await wfBody(W)), cacheIds: [x, y], cacheBends: null });
    expect(storedCacheLinks(W)).toEqual({ [x]: null, [y]: null });
  });

  test("a cache bent twice or a bend that is not a number is refused and nothing changes; a bend off the workflow's caches is dropped", async () => {
    const id = await seed(TWO('bad'));
    const [W, x, y] = [id.W!, id.x!, id.y!];
    await put(W, { ...(await wfBody(W)), cacheBends: [{ cacheId: x, x: 1, y: 2 }] });
    const before = storedCacheLinks(W);
    for (const cacheBends of [
      [{ cacheId: x, x: 1, y: 1 }, { cacheId: x, x: 2, y: 2 }],
      [{ cacheId: x, x: 'far', y: 1 }],
    ]) {
      const r = await put(W, { ...(await wfBody(W)), cacheBends });
      expect(r.status, JSON.stringify(cacheBends)).toBeGreaterThanOrEqual(400);
      expect(r.status).toBeLessThan(500);
      expect(storedCacheLinks(W)).toEqual(before);
    }
    const r = await put(W, { ...(await wfBody(W)), cacheIds: [y], cacheBends: [{ cacheId: x, x: 1, y: 2 }, { cacheId: y, x: 5, y: 5 }] });
    expect(r.status).toBe(200);
    expect(storedCacheLinks(W)).toEqual({ [y]: { x: 5, y: 5 } });
  });
});

test('the entry arrows show no cron on the board; one that never fires still says why; the Link tab still shows the cron', async ({ page }) => {
  const id = await seed({
    steps: [
      { key: 'a', name: `${P}-cron-a`, at: { x: 420, y: 40 } },
      { key: 'u', name: `${P}-cron-u`, at: { x: 420, y: 200 } },
      { key: 'f', name: `${P}-cron-f`, at: { x: 420, y: 360 }, condition: 5 },
    ],
    workflows: [{ key: 'W', name: `${P}-cron-wf`, at: { x: 0, y: 200 }, entry: ['a', 'u', 'f'], entryCrons: { a: '*/10 * * * * *', f: '0 0 * * * *' } }],
  });
  const [W, a, u, f] = [id.W!, id.a!, id.u!, id.f!];
  await openAt(page);
  for (const s of [a, u, f]) await expect(entryEdge(page, W, s)).toHaveCount(1);

  // scheduled and firing: no label at all, and no cron anywhere on the board
  await expect(entryEdge(page, W, a).locator('.entry-cron')).toHaveCount(0);
  await expect(page.locator('.react-flow')).not.toContainText('*/10 * * * * *');
  await expect(page.locator('.react-flow')).not.toContainText('0 0 * * * *');
  // never fires: the reason stays
  await expect(entryEdge(page, W, u).locator('.entry-cron')).toHaveText('⏱ not scheduled');
  await expect(entryEdge(page, W, f).locator('.entry-cron')).toHaveText('frozen');

  // the cron is where it is edited
  await pickEdge(page, entryEdge(page, W, a));
  await tab(page, 'Link').click();
  await expect(field(page, 'Cron')).toHaveValue('*/10 * * * * *');
  // edited: still nothing on the arrow
  await field(page, 'Cron').fill('*/20 * * * * *');
  await expect(entryEdge(page, W, a).locator('.entry-cron')).toHaveCount(0);
  await expect(page.locator('.react-flow')).not.toContainText('*/20 * * * * *');
  // cleared: the arrow now says it never fires
  await field(page, 'Cron').fill('');
  await expect(entryEdge(page, W, a).locator('.entry-cron')).toHaveText('⏱ not scheduled');
});

test("the chat reads a cache line's bend from read_board, bends it and straightens it with bend_cache_line, each one undo step", async ({ page, request }) => {
  await needsChat(request);
  const id = await seed(SEED('chat'));
  const [W, c] = [id.W!, id.c!];
  await openAt(page);

  const note = (t: { actions: string[]; failed: string[] }) => test.info().annotations.push({ type: 'chat', description: JSON.stringify({ actions: t.actions, failed: t.failed }).slice(0, 1500) });
  let t = await say(page, `Bend the dashed line from workflow ${P}-chat-wf to cache ${P}-chat-c by x -100, y 60 board units. Change nothing else.`);
  note(t);
  expect(t.failed).toEqual([]);
  await expect(group(page, W, c)).toHaveAttribute('data-bent', 'true');
  t = await say(page, `Is the line from workflow ${P}-chat-wf to cache ${P}-chat-c bent? Answer from read_board, with the numbers.`);
  expect(t.reply).toMatch(/100/);
  t = await say(page, 'Straighten that cache line again. Do not save.');
  note(t);
  expect(t.failed).toEqual([]);
  await expect(group(page, W, c)).not.toHaveAttribute('data-bent', 'true');
  await clickEmptyBoard(page);
  await undo(page);
  await expect(group(page, W, c), 'the straightening was one undo step').toHaveAttribute('data-bent', 'true');
  expect(storedCacheLinks(W), 'nothing saved').toEqual({ [c]: null });
});
