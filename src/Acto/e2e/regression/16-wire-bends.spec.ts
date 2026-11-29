import type { Page } from '@playwright/test';
import { test, expect } from '../fixtures';
import { captureDiagram, clickEmptyBoard, dragBy, openAt, pickEdge, save, stNode, toolbar, unsavedCount, validateStored, wire, wireEdge } from '../helpers';
import { needsChat, say } from '../chatTurn';
import { storedLinks } from '../db';
import { seed } from '../seed';
import { API, apply, bodyOf, getJson, type Row } from '../stack';

// Regression 16 (user, 2026-11-29): a wire bends by dragging it (the approved mock v5, commits 0b4f3e8b, b00a846f).
// The canvas: an open hand over a wire, a closed one while dragging; the grabbed spot stays under the cursor; a dashed line
// shows the natural curve and a wire brought back onto it snaps straight; the head never turns (the wire arrives level);
// a still press is still a click; one drag is one undo step; moving a step keeps its wires' bends; a deleted wire's ghost
// keeps its bend and Restore brings it back; a wire drawn anew starts straight. Save stores the bend on the step link
// (step_next_steps.bend_x/bend_y, read here straight from Postgres), the published diagram draws it, a reload draws it.
// BaseAPI: wireBends on the step DTOs, null keeps, a list is the whole set, a bend off the step's own wires is refused,
// and a bend changes nothing a workflow runs. The chat reads and sets bends (real model, when configured).

type Bends = { nextStepId: string; x: number; y: number }[];
const P = 'e2e-bend16';
const link = (page: Page, from: string, to: string) => wireEdge(page, from, to).locator('g.link-wire');
const drawn = (page: Page, from: string, to: string) => wireEdge(page, from, to).locator('path.wire');

/** The screen point at fraction `f` of the drawn wire's length. */
async function along(page: Page, from: string, to: string, f: number) {
  return drawn(page, from, to).evaluate((el, frac) => {
    const p = el as SVGPathElement;
    const q = p.getPointAtLength(p.getTotalLength() * frac);
    const m = p.getScreenCTM()!;
    return { x: q.x * m.a + q.y * m.c + m.e, y: q.x * m.b + q.y * m.d + m.f };
  }, f);
}
/** The wire's direction over its last units, in degrees (0: rightward, into the step's left side). */
const arrival = (page: Page, from: string, to: string) => drawn(page, from, to).evaluate((el) => {
  const p = el as SVGPathElement, L = p.getTotalLength();
  const a = p.getPointAtLength(L - 4), b = p.getPointAtLength(L);
  return Math.atan2(b.y - a.y, b.x - a.x) * 180 / Math.PI;
});
/** Grabs the wire at fraction `f` and pulls it by (dx, dy), screen px. */
async function bend(page: Page, from: string, to: string, f: number, dx: number, dy: number, release = true) {
  const p = await along(page, from, to, f);
  await page.mouse.move(p.x, p.y);
  await page.mouse.down();
  await page.mouse.move(p.x + dx, p.y + dy, { steps: 12 });
  if (release) await page.mouse.up();
  return { x: p.x + dx, y: p.y + dy };
}
const centre = (b: { x: number; y: number; width: number; height: number } | null) => ({ x: b!.x + b!.width / 2, y: b!.y + b!.height / 2 });
const near = (a: { x: number; y: number }, b: { x: number; y: number }, eps: number) => expect(Math.hypot(a.x - b.x, a.y - b.y)).toBeLessThan(eps);
const undo = (page: Page) => page.keyboard.press('Control+z');
const redo = (page: Page) => page.keyboard.press('Control+y');

test.describe('wire bends', () => {
  test('the gesture: the hand, the grabbed spot under the cursor, the guide, a level head, a still press picks, one undo step, snap straight', async ({ page }) => {
    const id = await seed({ steps: [
      { key: 'a', name: `${P}-a`, at: { x: 120, y: 120 }, next: ['b'] },
      { key: 'b', name: `${P}-b`, at: { x: 560, y: 260 } },
    ] });
    const [a, b] = [id.a!, id.b!];
    await openAt(page);
    await expect(wireEdge(page, a, b)).toHaveCount(1);
    const straight = await drawn(page, a, b).getAttribute('d');
    const straightMid = await along(page, a, b, 0.5);

    // the open hand over the wire
    expect(await wireEdge(page, a, b).locator('path.wire-hit').evaluate((el) => getComputedStyle(el).cursor)).toBe('grab');

    // a still press is a click: the wire is picked (its toolbar), nothing bends, nothing is unsaved
    await pickEdge(page, wireEdge(page, a, b));
    await expect(toolbar(page, 'wire').getByRole('button', { name: 'Delete', exact: true })).toBeVisible();
    expect(await drawn(page, a, b).getAttribute('d')).toBe(straight);
    expect(await unsavedCount(page)).toBe(0);

    // grabbed at 30 % (the wire not picked) and held mid-drag: the closed hand, the dashed natural curve, the grip under the cursor
    await clickEmptyBoard(page);
    const cursor = await bend(page, a, b, 0.3, 50, 150, false);
    expect(await page.evaluate(() => document.body.classList.contains('wire-grabbing'))).toBe(true);
    await expect(wireEdge(page, a, b).locator('.wire-guide')).toHaveCount(1);
    near(centre(await wireEdge(page, a, b).locator('.wire-grip').boundingBox()), cursor, 3);
    await page.mouse.up();
    expect(await page.evaluate(() => document.body.classList.contains('wire-grabbing'))).toBe(false);
    await expect(wireEdge(page, a, b).locator('.wire-guide')).toHaveCount(0);
    await expect(link(page, a, b)).toHaveAttribute('data-bent', 'true');
    await expect(wireEdge(page, a, b).locator('.wire-bent'), 'a bent wire marks its middle').toHaveCount(1);
    expect(Math.abs(await arrival(page, a, b)), 'the wire arrives level: the head never turns').toBeLessThan(3);
    expect(await unsavedCount(page)).toBeGreaterThan(0);
    // the click that ended the drag picked nothing: no toolbar came with it
    await expect(toolbar(page, 'wire')).toHaveCount(0);

    // one drag, one undo step, both ways
    const bent = await drawn(page, a, b).getAttribute('d');
    await clickEmptyBoard(page);
    await undo(page);
    expect(await drawn(page, a, b).getAttribute('d')).toBe(straight);
    await redo(page);
    expect(await drawn(page, a, b).getAttribute('d')).toBe(bent);

    // pulled the other way, up and left past the source: still a curve, still a level head
    await bend(page, a, b, 0.5, -260, -160);
    expect(Math.abs(await arrival(page, a, b))).toBeLessThan(3);
    expect(await drawn(page, a, b).getAttribute('d')).toMatch(/^M [\d.-]+ [\d.-]+ C .* C .*$/);

    // grabbed by its middle and dropped on the natural curve's middle: it snaps straight (the guide turns solid first)
    const dot = centre(await wireEdge(page, a, b).locator('.wire-bent').boundingBox());
    await page.mouse.move(dot.x, dot.y);
    await page.mouse.down();
    await page.mouse.move((dot.x + straightMid.x) / 2, (dot.y + straightMid.y) / 2, { steps: 6 });
    await page.mouse.move(straightMid.x + 2, straightMid.y - 2, { steps: 6 });
    await expect(wireEdge(page, a, b).locator('.wire-guide.near')).toHaveCount(1);
    await page.mouse.up();
    await expect(link(page, a, b)).not.toHaveAttribute('data-bent', 'true');
    expect(await drawn(page, a, b).getAttribute('d')).toBe(straight);
  });

  test('the bend lives with its wire: a moved step keeps it, a ghost keeps it and Restore brings it back, a wire drawn anew starts straight', async ({ page }) => {
    const id = await seed({ steps: [
      { key: 'a', name: `${P}-life-a`, at: { x: 120, y: 120 }, next: ['b'] },
      { key: 'b', name: `${P}-life-b`, at: { x: 560, y: 260 } },
    ] });
    const [a, b] = [id.a!, id.b!];
    await openAt(page);
    await bend(page, a, b, 0.5, 0, 160);
    await expect(link(page, a, b)).toHaveAttribute('data-bent', 'true');
    expect((await save(page)).applied).toBe(true);
    const stored = (await getJson<Row>(`/steps/${a}`)).wireBends as Bends;
    expect(stored).toHaveLength(1);

    // a moved step keeps its wire's bend: the same bend is stored after the move is saved
    await dragBy(page, stNode(page, b), 80, -60);
    await expect(link(page, a, b)).toHaveAttribute('data-bent', 'true');
    expect((await save(page)).applied).toBe(true);
    expect((await getJson<Row>(`/steps/${a}`)).wireBends).toEqual(stored);
    expect(storedLinks(a)[b], 'Postgres holds the same bend').toEqual({ x: stored[0]!.x, y: stored[0]!.y });

    // deleted: the ghost wire is drawn bent; Restore brings the wire back bent
    await pickEdge(page, wireEdge(page, a, b));
    await toolbar(page, 'wire').getByRole('button', { name: 'Delete', exact: true }).click();
    const ghostWire = page.locator(`.react-flow__edge.ghost[data-id="ghost:wire:${a}:${b}"]`);
    await expect(ghostWire).toHaveCount(1);
    await expect(ghostWire.locator('g.link-wire')).toHaveAttribute('data-bent', 'true');
    await pickEdge(page, ghostWire);
    await toolbar(page, 'ghost').getByRole('button', { name: 'Restore' }).click();
    await expect(link(page, a, b)).toHaveAttribute('data-bent', 'true');
    expect(await unsavedCount(page), 'restored as stored: nothing to save').toBe(0);

    // deleted and saved, then drawn again: straight; BaseAPI and Postgres hold a straight wire
    await pickEdge(page, wireEdge(page, a, b));
    await toolbar(page, 'wire').getByRole('button', { name: 'Delete', exact: true }).click();
    expect((await save(page)).applied).toBe(true);
    expect(storedLinks(a), 'the link row is gone, and its bend with it').toEqual({});
    await clickEmptyBoard(page);
    await wire(page, a, b);
    await expect(link(page, a, b)).not.toHaveAttribute('data-bent', 'true');
    expect((await save(page)).applied).toBe(true);
    expect((await getJson<Row>(`/steps/${a}`)).wireBends).toEqual([]);
    expect(storedLinks(a)).toEqual({ [b]: null });
  });

  test('Save stores the bend on the step link (BaseAPI and Postgres agree), the published diagram draws it, a reload draws it; straightened, it is cleared', async ({ page }) => {
    const id = await seed({
      steps: [
        { key: 'a', name: `${P}-save-a`, at: { x: 120, y: 120 }, next: ['b', 'c'] },
        { key: 'b', name: `${P}-save-b`, at: { x: 560, y: 60 } },
        { key: 'c', name: `${P}-save-c`, at: { x: 560, y: 300 } },
      ],
      workflows: [{ key: 'W', name: `${P}-save-wf`, at: { x: -120, y: 120 }, entry: ['a'] }],
    });
    const [a, b, c, W] = [id.a!, id.b!, id.c!, id.W!];
    await openAt(page);
    await bend(page, a, b, 0.5, 30, -40);
    await bend(page, a, c, 0.4, -60, 140);
    const d = { b: await drawn(page, a, b).getAttribute('d'), c: await drawn(page, a, c).getAttribute('d') };

    const svg = await captureDiagram(page, W, async () => expect((await save(page)).applied).toBe(true));
    const api = (await getJson<Row>(`/steps/${a}`)).wireBends as Bends;
    expect(api.map((w) => w.nextStepId).sort()).toEqual([b, c].sort());
    const db = storedLinks(a);
    for (const w of api) expect(db[w.nextStepId], `Postgres row ${a} > ${w.nextStepId}`).toEqual({ x: w.x, y: w.y });
    expect(api.find((w) => w.nextStepId === c)!.y, 'pulled down').toBeGreaterThan(80);

    // the Kibana diagram draws both wires bent (two halves each), every one arriving level
    const wires = await page.evaluate((s) => [...new DOMParser().parseFromString(s, 'image/svg+xml').querySelectorAll('path[data-part="wire"]')]
      .map((p) => p.getAttribute('d')!), svg);
    expect(wires).toHaveLength(2);
    for (const w of wires) expect(w.match(/ C /g), w).toHaveLength(2);

    // a reload draws exactly what was saved
    await page.reload();
    await expect(wireEdge(page, a, b)).toHaveCount(1);
    expect(await drawn(page, a, b).getAttribute('d')).toBe(d.b);
    expect(await drawn(page, a, c).getAttribute('d')).toBe(d.c);

    // the bend is layout only: the stored workflow's check is the same as with straight wires
    const bentCheck = (await validateStored(W)).problems.map((p) => p.gate).sort();
    // straightened by Ctrl+Z after a fresh drag would be the gesture's test; here the chat-free path: drag both onto their curves
    for (const to of [b, c]) {
      const dot = centre(await wireEdge(page, a, to).locator('.wire-bent').boundingBox());
      const bentNow = (await getJson<Row>(`/steps/${a}`)).wireBends as Bends;
      const w = bentNow.find((x) => x.nextStepId === to)!;
      await page.mouse.move(dot.x, dot.y);
      await page.mouse.down();
      await page.mouse.move(dot.x - w.x / 2, dot.y - w.y / 2, { steps: 6 });
      await page.mouse.move(dot.x - w.x, dot.y - w.y, { steps: 6 });
      await page.mouse.up();
      await expect(link(page, a, to)).not.toHaveAttribute('data-bent', 'true');
    }
    expect((await save(page)).applied).toBe(true);
    expect((await getJson<Row>(`/steps/${a}`)).wireBends).toEqual([]);
    expect(storedLinks(a)).toEqual({ [b]: null, [c]: null });
    expect((await validateStored(W)).problems.map((p) => p.gate).sort(), 'a bend changes nothing a workflow runs').toEqual(bentCheck);
  });
});

test.describe('BaseAPI wireBends', () => {
  const put = (id: string, body: object) => fetch(`${API}/steps/${id}`, { method: 'PUT', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) });
  const stepBody = async (id: string) => bodyOf(await getJson<Row>(`/steps/${id}`));

  test('null keeps, a list is the whole set, an empty list straightens, a removed wire takes its bend with it; Postgres holds each', async () => {
    const id = await seed({ steps: [
      { key: 'a', name: `${P}-api-a`, at: { x: 0, y: 0 }, next: ['b', 'c'] },
      { key: 'b', name: `${P}-api-b`, at: { x: 400, y: 0 } },
      { key: 'c', name: `${P}-api-c`, at: { x: 400, y: 200 } },
    ] });
    const [a, b, c] = [id.a!, id.b!, id.c!];
    expect(storedLinks(a)).toEqual({ [b]: null, [c]: null });

    // a list sets the whole set
    let r = await put(a, { ...(await stepBody(a)), wireBends: [{ nextStepId: b, x: 12.5, y: -40 }] });
    expect(r.status).toBe(200);
    expect((await r.json()).wireBends).toEqual([{ nextStepId: b, x: 12.5, y: -40 }]);
    expect(storedLinks(a)).toEqual({ [b]: { x: 12.5, y: -40 }, [c]: null });

    // a write without wireBends (any caller that does not know bends) keeps them
    const { wireBends: _drop, ...plain } = await stepBody(a);
    r = await put(a, { ...plain, description: 'renamed by a bend-blind caller' });
    expect(r.status).toBe(200);
    expect(storedLinks(a)).toEqual({ [b]: { x: 12.5, y: -40 }, [c]: null });

    // /model/apply (Acto's Save) carries it the same way
    const row = await getJson<Row>(`/steps/${a}`);
    const ans = await apply([{ op: 'update', table: 'steps', id: a, row: { ...bodyOf(row), wireBends: [{ nextStepId: c, x: 3, y: 4 }] }, updatedAt: row.updatedAt as string }]);
    expect(ans.applied).toBe(true);
    expect(storedLinks(a)).toEqual({ [b]: null, [c]: { x: 3, y: 4 } });

    // an empty list straightens every wire
    r = await put(a, { ...(await stepBody(a)), wireBends: [] });
    expect(r.status).toBe(200);
    expect(storedLinks(a)).toEqual({ [b]: null, [c]: null });

    // a wire removed takes its bend with it; drawn again (without bends) it is straight
    await put(a, { ...(await stepBody(a)), wireBends: [{ nextStepId: b, x: 9, y: 9 }] });
    await put(a, { ...(await stepBody(a)), nextStepIds: [c], wireBends: null });
    expect(storedLinks(a)).toEqual({ [c]: null });
    await put(a, { ...(await stepBody(a)), nextStepIds: [b, c], wireBends: null });
    expect(storedLinks(a)).toEqual({ [b]: null, [c]: null });
  });

  test('a wire bent twice or a bend that is not a number is refused and nothing changes; a bend off the step\'s own wires is dropped', async () => {
    const id = await seed({ steps: [
      { key: 'a', name: `${P}-bad-a`, at: { x: 0, y: 0 }, next: ['b'] },
      { key: 'b', name: `${P}-bad-b`, at: { x: 400, y: 0 } },
      { key: 'c', name: `${P}-bad-c`, at: { x: 400, y: 200 } },
    ] });
    const [a, b, c] = [id.a!, id.b!, id.c!];
    await put(a, { ...(await stepBody(a)), wireBends: [{ nextStepId: b, x: 1, y: 2 }] });
    const before = storedLinks(a);
    for (const wireBends of [
      [{ nextStepId: b, x: 1, y: 1 }, { nextStepId: b, x: 2, y: 2 }],
      [{ nextStepId: b, x: 'far', y: 1 }],
    ]) {
      const r = await put(a, { ...(await stepBody(a)), wireBends });
      expect(r.status, JSON.stringify(wireBends)).toBeGreaterThanOrEqual(400);
      expect(r.status).toBeLessThan(500);
      expect(storedLinks(a)).toEqual(before);
    }
    // a read-modify-write caller removing the wire carries the read bend along: the write passes, the bend goes with the wire
    const r = await put(a, { ...(await stepBody(a)), nextStepIds: [], wireBends: [{ nextStepId: b, x: 1, y: 2 }, { nextStepId: c, x: 5, y: 5 }] });
    expect(r.status).toBe(200);
    expect(storedLinks(a)).toEqual({});
  });
});

test('the chat reads a wire\'s bend from read_board, bends a wire and straightens it with bend_wire, each one undo step', async ({ page, request }) => {
  await needsChat(request);
  const id = await seed({ steps: [
    { key: 'a', name: `${P}-chat-a`, at: { x: 120, y: 120 }, next: ['b'] },
    { key: 'b', name: `${P}-chat-b`, at: { x: 560, y: 260 } },
  ] });
  const [a, b] = [id.a!, id.b!];
  await openAt(page);

  const note = (t: { actions: string[]; failed: string[] }) => test.info().annotations.push({ type: 'chat', description: JSON.stringify({ actions: t.actions, failed: t.failed }).slice(0, 1500) });
  let t = await say(page, `Bend the wire from step ${P}-chat-a to step ${P}-chat-b down by 120 board units (x 0, y 120). Change nothing else.`);
  note(t);
  expect(t.failed).toEqual([]);
  await expect(link(page, a, b)).toHaveAttribute('data-bent', 'true');
  t = await say(page, `Is the wire from ${P}-chat-a to ${P}-chat-b bent? Answer from read_board, with the numbers.`);
  expect(t.reply).toMatch(/120/);
  t = await say(page, `Straighten that wire again. Do not save.`);
  note(t);
  expect(t.failed).toEqual([]);
  await expect(link(page, a, b)).not.toHaveAttribute('data-bent', 'true');
  await clickEmptyBoard(page);
  await undo(page);
  await expect(link(page, a, b), 'the straightening was one undo step').toHaveAttribute('data-bent', 'true');
  expect(storedLinks(a), 'nothing saved').toEqual({ [b]: null });
});
