import type { Locator, Page } from '@playwright/test';
import { test, expect } from '../fixtures';
import { caNode, cacheEdge, entryEdge, openAt, out, outLine, stNode, toolbar, wfNode, wireEdge } from '../helpers';
import { seed } from '../seed';

// Regression 60 (2026-12-26, user: detach a selected wire from the point where it goes and move it to another legitimate point;
// "cache can detached both sides"; 2026-12-30: every line at both ends, "symmetric for both side, same as cache"; mock https://claude.ai/artifact/EV9r2D1N5wDjvAW5z5a4Ga). Nothing here is pushed.

const P = 'e2e-mv60';
/** Each test has its own rows, on its own stretch of the board. */
let n = 0;
let N = P;
const pt = (node: Locator, n: number) => node.locator(`.react-flow__handle[data-handleid="p${n}"]`);
const centre = async (l: Locator) => { const b = (await l.boundingBox())!; return { x: b.x + b.width / 2, y: b.y + b.height / 2 }; };
const knobs = (page: Page) => page.locator('.react-flow__edge .line-knob');
/** The dot where the picked line starts, and where it arrives. */
const startKnob = (page: Page) => knobs(page).nth(0);
const endKnob = (page: Page) => knobs(page).nth(1);

/** Picks a line by a press on its pick band. */
async function pick(page: Page, edge: Locator) {
  const at = await edge.locator('.wire-hit, .edge-hit').evaluate((el) => {
    const p = el as SVGPathElement, m = p.getScreenCTM()!;
    for (const f of [0.5, 0.4, 0.6, 0.3, 0.7]) {
      const q = p.getPointAtLength(p.getTotalLength() * f).matrixTransform(m);
      if (document.elementFromPoint(q.x, q.y) === p) return { x: q.x, y: q.y };
    }
    throw new Error('no free spot on the line');
  });
  await page.mouse.click(at.x, at.y);
}
async function grab(page: Page, from: { x: number; y: number }, to: { x: number; y: number }) {
  await page.mouse.move(from.x, from.y);
  await page.mouse.down();
  await page.mouse.move(from.x + 15, from.y + 15, { steps: 3 });
  await page.mouse.move(to.x, to.y, { steps: 10 });
  await page.waitForTimeout(100);
}
const cursorAt = (page: Page, at: { x: number; y: number }) => page.evaluate(({ x, y }) => getComputedStyle(document.elementFromPoint(x, y)!).cursor, at);

async function open(page: Page) {
  const y = n++ * 900;
  N = `${P}-${n}-${Date.now() % 100000}`;
  const id = await seed({
    steps: [
      { key: 'a', name: `${N}-a`, at: { x: 260, y }, next: ['b', 'd'] },
      { key: 'b', name: `${N}-b`, at: { x: 640, y }, next: ['d'] },
      { key: 'c', name: `${N}-c`, at: { x: 640, y: y + 280 }, condition: 2 },
      { key: 'd', name: `${N}-d`, at: { x: 1000, y: y + 200 } },
      { key: 'e', name: `${N}-e`, at: { x: 260, y: y + 640 } },
    ],
    caches: [{ key: 'k', name: `${N}-k`, root: `${N}-k`, at: { x: 0, y: y + 240 } }, { key: 'k2', name: `${N}-k2`, root: `${N}-k2`, at: { x: 260, y: y + 240 } }],
    workflows: [
      { key: 'w', name: `${N}-w`, at: { x: 0, y }, entry: ['a'], caches: ['k'], entryCrons: { a: '0 0 5 1 1 *' } },
      { key: 'w2', name: `${N}-w2`, at: { x: 0, y: y + 400 }, entry: ['e'] },
    ],
  });
  await openAt(page, { x: 0, y }, 0.75);
  await expect(wireEdge(page, id.a!, id.b!)).toHaveCount(1);
  return id as Record<'a' | 'b' | 'c' | 'd' | 'k' | 'k2' | 'w' | 'w2', string>;
}

test.describe('60 · move a line\'s end', () => {
  test('a wire: refused on an output, back on empty board and Esc, moved to a step in its colour, one undo, no ghost', async ({ page }) => {
    const id = await open(page);
    const [b, c] = [stNode(page, id.b), stNode(page, id.c)];
    const edge = wireEdge(page, id.a, id.b);
    await expect(knobs(page)).toHaveCount(0);
    await pick(page, edge);
    await expect(knobs(page)).toHaveCount(2);
    const end = await centre(endKnob(page));
    const at = await centre(pt(b, 2));
    expect(Math.hypot(end.x - at.x, end.y - at.y), 'the dot sits on the point').toBeLessThan(1);
    await page.mouse.move(end.x, end.y);
    expect(await cursorAt(page, end)).toBe('grab');

    // a click on the dot does nothing: still picked
    await page.mouse.click(end.x, end.y);
    await expect(toolbar(page, 'wire')).toHaveCount(1);

    // b's right point is an output (b -> d): refused, with the reason
    const bOut = await centre(pt(b, 0));
    await grab(page, end, bOut);
    await expect(page.locator('.board.moving')).toHaveCount(1);
    await expect(pt(c, 3)).toHaveClass(/\bcan\b/);
    await expect(pt(b, 0)).not.toHaveClass(/\bcan\b/);
    await expect(pt(stNode(page, id.d), 3), 'a already leads to d').not.toHaveClass(/\bcan\b/);
    await expect(pt(caNode(page, id.k), 3)).not.toHaveClass(/\bcan\b/);
    expect(await cursorAt(page, bOut)).toBe('not-allowed');
    await page.mouse.up();
    await expect(out(page)).toContainText('its right point is an output');
    await expect(edge).toHaveCount(1);
    await expect(toolbar(page, 'wire')).toHaveCount(1);

    // empty board: back, still picked
    const empty = { x: end.x - 40, y: end.y + 130 };
    await grab(page, end, empty);
    await page.mouse.up();
    await expect(edge).toHaveCount(1);
    await expect(toolbar(page, 'wire')).toHaveCount(1);

    // Esc over a point that would take it: back, still picked
    const cTop = await centre(pt(c, 3));
    await grab(page, end, cTop);
    await page.keyboard.press('Escape');
    await expect(page.locator('.board.moving')).toHaveCount(0);
    await page.mouse.up();
    await expect(edge).toHaveCount(1);
    await expect(wireEdge(page, id.a, id.c)).toHaveCount(0);
    await expect(toolbar(page, 'wire')).toHaveCount(1);

    // onto c's top point
    await grab(page, end, cTop);
    expect(await cursorAt(page, cTop)).toBe('grabbing');
    await page.mouse.up();
    const moved = wireEdge(page, id.a, id.c);
    await expect(moved).toHaveCount(1);
    await expect(moved.locator('.link-wire')).toHaveAttribute('data-condition', 'Failed');
    await expect(edge).toHaveCount(0);
    await expect(page.locator('.react-flow__edge.ghost')).toHaveCount(0);
    await expect(outLine(page, `Moved: ${N}-a → ${N}-b is now ${N}-a → ${N}-c`)).toHaveCount(1);
    await expect(toolbar(page, 'wire')).toHaveCount(1);
    await page.keyboard.press('Control+z');
    await expect(edge).toHaveCount(1);
    await expect(moved).toHaveCount(0);
    await expect(page.locator('.react-flow__edge.ghost')).toHaveCount(0);
  });

  test('an entry line let go on a card\'s body takes its nearest point', async ({ page }) => {
    const id = await open(page);
    await pick(page, entryEdge(page, id.w, id.a));
    await expect(knobs(page)).toHaveCount(2);
    const box = (await stNode(page, id.c).boundingBox())!;
    await grab(page, await centre(endKnob(page)), { x: box.x + box.width / 2 - 5, y: box.y + box.height * 0.32 });
    await page.mouse.up();
    await expect(entryEdge(page, id.w, id.c)).toHaveCount(1);
    await expect(entryEdge(page, id.w, id.c).locator('.entry-edge')).not.toHaveAttribute('data-idle', /.*/); // its cron came along
    await expect(entryEdge(page, id.w, id.a)).toHaveCount(0);
    await expect(pt(stNode(page, id.c), 3)).toHaveClass(/\binput\b/);
  });

  test("a wire's start: refused on an input, back on Esc, moved to another step the same way round, one undo, no ghost", async ({ page }) => {
    const id = await open(page);
    const [a, b, c] = [stNode(page, id.a), stNode(page, id.b), stNode(page, id.c)];
    const edge = wireEdge(page, id.a, id.b);
    await pick(page, edge);
    await expect(knobs(page)).toHaveCount(2);
    const start = await centre(startKnob(page));
    const at = await centre(pt(a, 0));
    expect(Math.hypot(start.x - at.x, start.y - at.y), 'the dot sits on the point').toBeLessThan(1);
    expect(await cursorAt(page, start)).toBe('grab');

    await page.screenshot({ path: test.info().outputPath('picked.png') });
    // a's left point takes the entry line: an input, so nothing leaves from it
    const aIn = await centre(pt(a, 2));
    await grab(page, start, aIn);
    await expect(pt(c, 0)).toHaveClass(/\bcan\b/);
    await expect(pt(a, 2)).not.toHaveClass(/\bcan\b/);
    await expect(pt(b, 2), 'its own end').not.toHaveClass(/\bcan\b/);
    await expect(pt(wfNode(page, id.w2), 0), 'a wire starts at a step').not.toHaveClass(/\bcan\b/);
    expect(await cursorAt(page, aIn)).toBe('not-allowed');
    await page.mouse.up();
    await expect(out(page)).toContainText('its left point is an input');
    await expect(edge).toHaveCount(1);

    // Esc over a point that would take it. The colour is the step's it leads into, not the one it is over
    const cRight = await centre(pt(c, 0));
    const colour = await edge.locator('.link-wire').evaluate((el) => getComputedStyle(el).color);
    await grab(page, start, cRight);
    expect(await page.locator('.moving-line').evaluate((el) => getComputedStyle(el).color)).toBe(colour);
    await page.screenshot({ path: test.info().outputPath('start-moving.png') });
    await page.keyboard.press('Escape');
    await page.mouse.up();
    await expect(edge).toHaveCount(1);
    await expect(toolbar(page, 'wire')).toHaveCount(1);

    // onto c's right point: c leads to b now, a still leads to d
    await grab(page, start, cRight);
    await page.mouse.up();
    const moved = wireEdge(page, id.c, id.b);
    await expect(moved).toHaveCount(1);
    await expect(edge).toHaveCount(0);
    await expect(wireEdge(page, id.b, id.c), 'never the other way round').toHaveCount(0);
    await expect(wireEdge(page, id.a, id.d)).toHaveCount(1);
    await expect(page.locator('.react-flow__edge.ghost')).toHaveCount(0);
    await expect(outLine(page, `Moved: ${N}-a → ${N}-b is now ${N}-c → ${N}-b`)).toHaveCount(1);
    await expect(toolbar(page, 'wire')).toHaveCount(1);
    await page.keyboard.press('Control+z');
    await expect(edge).toHaveCount(1);
    await expect(moved).toHaveCount(0);
  });

  test("a wire's start let go on a card's body keeps its direction", async ({ page }) => {
    const id = await open(page);
    await pick(page, wireEdge(page, id.a, id.b));
    const box = (await stNode(page, id.c).boundingBox())!;
    await grab(page, await centre(startKnob(page)), { x: box.x + box.width / 2 - 5, y: box.y + box.height * 0.32 });
    await page.mouse.up();
    await expect(wireEdge(page, id.c, id.b)).toHaveCount(1);
    await expect(wireEdge(page, id.b, id.c)).toHaveCount(0);
    await expect(wireEdge(page, id.a, id.b)).toHaveCount(0);
  });

  test("an entry line's start: refused on a step, moved round its circle, then to another workflow with its cron", async ({ page }) => {
    const id = await open(page);
    await pick(page, entryEdge(page, id.w, id.a));
    await expect(knobs(page)).toHaveCount(2);
    await grab(page, await centre(startKnob(page)), await centre(pt(stNode(page, id.c), 0)));
    await expect(pt(stNode(page, id.c), 0)).not.toHaveClass(/\bcan\b/);
    await expect(pt(wfNode(page, id.w2), 0)).toHaveClass(/\bcan\b/);
    await page.mouse.up();
    await expect(out(page)).toContainText('An entry line starts at a workflow.');
    await expect(entryEdge(page, id.w, id.a)).toHaveCount(1);

    await grab(page, await centre(startKnob(page)), await centre(pt(wfNode(page, id.w), 11)));
    await page.mouse.up();
    await expect(outLine(page, `Moved: ${N}-w → ${N}-a now uses another point`)).toHaveCount(1);
    const [dot, point] = [await centre(startKnob(page)), await centre(pt(wfNode(page, id.w), 11))];
    expect(Math.hypot(dot.x - point.x, dot.y - point.y)).toBeLessThan(1);

    await grab(page, dot, await centre(pt(wfNode(page, id.w2), 11)));
    await page.mouse.up();
    const moved = entryEdge(page, id.w2, id.a);
    await expect(moved).toHaveCount(1);
    await expect(moved.locator('.entry-edge')).not.toHaveAttribute('data-idle', /.*/); // its cron came along
    await expect(entryEdge(page, id.w, id.a)).toHaveCount(0);
    await expect(page.locator('.react-flow__edge.ghost')).toHaveCount(0);
  });

  test('a cache line comes off at both ends', async ({ page }) => {
    const id = await open(page);
    await pick(page, cacheEdge(page, id.w, id.k));
    await expect(knobs(page)).toHaveCount(2);
    // the cache end, to another cache
    await grab(page, await centre(knobs(page).nth(1)), await centre(pt(caNode(page, id.k2), 3)));
    await expect(pt(wfNode(page, id.w2), 0)).not.toHaveClass(/\bcan\b/);
    await page.mouse.up();
    await expect(cacheEdge(page, id.w, id.k2)).toHaveCount(1);
    await expect(cacheEdge(page, id.w, id.k)).toHaveCount(0);
    // the workflow end, to another workflow
    await expect(knobs(page)).toHaveCount(2);
    await grab(page, await centre(knobs(page).nth(0)), await centre(pt(wfNode(page, id.w2), 11)));
    await expect(pt(caNode(page, id.k), 3)).not.toHaveClass(/\bcan\b/);
    await page.mouse.up();
    await expect(cacheEdge(page, id.w2, id.k2)).toHaveCount(1);
    await expect(cacheEdge(page, id.w, id.k2)).toHaveCount(0);
    // and round its own circle
    await grab(page, await centre(knobs(page).nth(0)), await centre(pt(wfNode(page, id.w2), 1)));
    await page.mouse.up();
    await expect(cacheEdge(page, id.w2, id.k2)).toHaveCount(1);
    await expect(outLine(page, `Moved: ${N}-w2 → ${N}-k2 now uses another point`)).toHaveCount(1);
    await expect(page.locator('.react-flow__edge.ghost')).toHaveCount(0);
  });

  test('two picked lines have no movable end', async ({ page }) => {
    const id = await open(page);
    await pick(page, wireEdge(page, id.a, id.b));
    await page.keyboard.down('Control');
    await pick(page, entryEdge(page, id.w, id.a));
    await page.keyboard.up('Control');
    await expect(knobs(page)).toHaveCount(0);
  });
});
