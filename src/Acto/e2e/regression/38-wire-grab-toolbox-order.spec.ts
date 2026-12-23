import type { Locator, Page } from '@playwright/test';
import { test, expect } from '../fixtures';
import { cacheEdge, entryEdge, openAt, wireEdge } from '../helpers';
import { seed } from '../seed';

// Regression 38 (user, 2026-12-23):
// 1) "hovering above colored wire feedback and able to drag, dashed or ghosted or not scheduled wire doesn't feed back. very
//    difficult to drag the wire." Every line's grab band was 14 BOARD units, so zoomed out (the fitted board is ~0.18) it was
//    ~3 screen px. It is now 14 screen px at any zoom, and hovering any line (coloured, Never, dashed cache line, not
//    scheduled entry arrow, ghost) shows the band as a halo in the line's ink.
// 2) "toolbox steps components able to reorder by drag and drop same approach as sticky metrics": held over the Steps list
//    the others step aside around a dashed slot; a release there drops it; the order is kept across a reload; dropped on the
//    board it still makes a step.

const P = 'e2e-grab38';
const ZOOM = 0.25;

/** Screen point at fraction f of a drawn path, pushed `off` screen px to its side. */
async function offLine(path: Locator, f: number, off: number) {
  return path.evaluate((el, [frac, o]) => {
    const p = el as SVGPathElement, L = p.getTotalLength(), m = p.getScreenCTM()!;
    const S = (q: DOMPoint) => ({ x: q.x * m.a + q.y * m.c + m.e, y: q.x * m.b + q.y * m.d + m.f });
    const a = S(p.getPointAtLength(L * frac!)), b = S(p.getPointAtLength(Math.min(L, L * frac! + 1)));
    const dx = b.x - a.x, dy = b.y - a.y, n = Math.hypot(dx, dy) || 1;
    return { x: a.x - (dy / n) * o!, y: a.y + (dx / n) * o! };
  }, [f, off] as const);
}
/** The edge (its g) that the pointer would hit at the point. */
const edgeAt = (page: Page, p: { x: number; y: number }) => page.evaluate(({ x, y }) =>
  document.elementFromPoint(x, y)?.closest('.react-flow__edge')?.getAttribute('data-id') ?? null, p);
const halo = (hit: Locator) => hit.evaluate((el) => { const s = getComputedStyle(el); return { stroke: s.stroke, opacity: Number(s.strokeOpacity) }; });
/** The drawn line's glow (its CSS filter), once the hover's ease-in has run. */
const glow = async (line: Locator) => { await line.page().waitForTimeout(260); return line.evaluate((el) => getComputedStyle(el).filter); };
const transparent = (c: string) => c === 'transparent' || c === 'rgba(0, 0, 0, 0)';

test.describe('38 · wire grab band and hover', () => {
  test('zoomed out, every kind of line is hit 5 px off it, shows a soft glow on hover, and a wire or cache line bends from there', async ({ page }, info) => {
    const id = await seed({
      caches: [{ key: 'k', name: `${P}-cache`, at: { x: 0, y: 700 } }],
      steps: [
        { key: 'a', name: `${P}-a`, at: { x: 600, y: 0 }, next: ['b'] },
        { key: 'b', name: `${P}-b`, at: { x: 1300, y: 500 }, next: ['n'] },
        { key: 'n', name: `${P}-never`, at: { x: 2000, y: 0 }, condition: 5 },
        { key: 'g', name: `${P}-g`, at: { x: 600, y: 1100 }, next: ['h'] },
        { key: 'h', name: `${P}-h`, at: { x: 1300, y: 1500 } },
      ],
      workflows: [{ key: 'w', name: `${P}-wf`, at: { x: 0, y: 200 }, entry: ['a'], caches: ['k'] }],
    });
    await openAt(page, { x: -100, y: -100 }, ZOOM);

    // a ghost wire: pick g→h, delete it from its toolbar
    const gh = wireEdge(page, id.g!, id.h!);
    await gh.locator('path.wire-hit').click({ force: true });
    await page.getByRole('toolbar', { name: 'wire actions' }).getByRole('button', { name: 'Delete', exact: true }).click();
    const ghostWire = page.locator(`.react-flow__edge.ghost[data-id="ghost:wire:${id.g!}:${id.h!}"]`);
    await expect(ghostWire.locator('g.link-wire.ghost')).toHaveCount(1);
    await page.locator('.react-flow__pane').click({ position: { x: 20, y: 20 } });

    const lines: [string, Locator, string, string][] = [
      ['coloured wire', wireEdge(page, id.a!, id.b!), 'path.wire', 'path.wire-hit'],
      ['Never wire', wireEdge(page, id.b!, id.n!), 'path.wire', 'path.wire-hit'],
      ['dashed cache line', cacheEdge(page, id.w!, id.k!), 'path.cache-line', 'path.edge-hit'],
      ['not scheduled entry arrow', entryEdge(page, id.w!, id.a!), 'path.entry-line', 'path.edge-hit'],
      ['ghost wire', ghostWire, 'path.wire', 'path.wire-hit'],
    ];
    await expect(entryEdge(page, id.w!, id.a!).locator('g.entry-edge.idle.unscheduled')).toHaveCount(1);
    await expect(wireEdge(page, id.b!, id.n!).locator('g.link-wire.never')).toHaveCount(1);

    for (const [what, edge, drawn, hitSel] of lines) {
      const p = await offLine(edge.locator(drawn), 0.5, 5);
      expect(await edgeAt(page, p), `${what}: hit 5 px off the line at zoom ${ZOOM}`).toBe(await edge.getAttribute('data-id'));
      const hit = edge.locator(hitSel);
      // its band is 14 screen px: 14 / zoom board units
      expect(Number.parseFloat(await hit.evaluate((el) => getComputedStyle(el).strokeWidth)), `${what}: band width`).toBeCloseTo(14 / ZOOM, 0);
      await page.mouse.move(10, 10);
      expect(await glow(edge.locator(drawn)), `${what}: no glow before hover`).toBe('none');
      await page.mouse.move(p.x, p.y);
      // gentle [user, 2026-12-23: "the feedback wire isn't gentle"]: a soft glow hugging the line eases in; the band stays invisible
      expect(await glow(edge.locator(drawn)), `${what}: a soft glow on hover`).toMatch(/drop-shadow/);
      expect(transparent((await halo(hit)).stroke), `${what}: no stripe on hover`).toBe(true);
      await page.screenshot({ path: info.outputPath(`hover-${what.replace(/\s+/g, '-')}.png`) });
    }

    // the wire bends from 5 px off it, at this zoom; one undo puts it back
    const ab = wireEdge(page, id.a!, id.b!);
    const g = await offLine(ab.locator('path.wire'), 0.5, 5);
    await page.mouse.move(g.x, g.y);
    await page.mouse.down();
    await page.mouse.move(g.x + 30, g.y + 60, { steps: 10 });
    await page.mouse.up();
    await expect(ab.locator('g.link-wire')).toHaveAttribute('data-bent', 'true');
    await page.keyboard.press('Control+z');
    await expect(ab.locator('g.link-wire')).not.toHaveAttribute('data-bent', 'true');

    // so does the dashed cache line
    const ck = cacheEdge(page, id.w!, id.k!);
    const c = await offLine(ck.locator('path.cache-line'), 0.5, 5);
    await page.mouse.move(c.x, c.y);
    await page.mouse.down();
    await page.mouse.move(c.x + 50, c.y - 20, { steps: 10 });
    await page.mouse.up();
    await expect(ck.locator('g.cache-edge')).toHaveAttribute('data-bent', 'true');
    await page.keyboard.press('Control+z');
    await expect(ck.locator('g.cache-edge')).not.toHaveAttribute('data-bent', 'true');
  });
});

test.describe('38 · toolbox Steps reorder', () => {
  const items = (page: Page) => page.getByTestId('toolbox-step');
  const order = (page: Page) => items(page).evaluateAll((els) => els.map((e) => e.getAttribute('data-processor')!));
  const mid = async (l: Locator) => { const b = (await l.boundingBox())!; return { x: b.x + b.width / 2, y: b.y + b.height / 2 }; };

  test('a step held over the list opens a slot, drops where let go, the order survives a reload; on the board it still makes a step', async ({ page }, info) => {
    await openAt(page);
    const before = await order(page);
    expect(before.length, 'the stack lists at least three processors').toBeGreaterThanOrEqual(3);

    // hold the first over the third's lower half: the slot travels there, the second and third rise
    const first = items(page).nth(0), third = items(page).nth(2);
    const from = await mid(first), t = (await third.boundingBox())!;
    const y0 = [await mid(items(page).nth(1)), await mid(third)].map((p) => p.y);
    await page.mouse.move(from.x, from.y);
    await page.mouse.down();
    await page.mouse.move(from.x, from.y + 20, { steps: 4 });
    await page.mouse.move(from.x, t.y + t.height * 0.8, { steps: 12 });
    const list = page.getByTestId('toolbox-steps');
    await expect(list).toHaveAttribute('data-drag', 'inside');
    await expect(list).toHaveAttribute('data-landing', '3');
    await expect(first).toHaveClass(/\bfrom\b/);
    await page.waitForTimeout(250);
    const y1 = [await mid(items(page).nth(1)), await mid(third)].map((p) => p.y);
    expect(y1[0]!, 'the second stepped up').toBeLessThan(y0[0]! - 20);
    expect(y1[1]!, 'the third stepped up').toBeLessThan(y0[1]! - 20);
    await page.screenshot({ path: info.outputPath('toolbox-mid-drag.png') });
    // a last move after the picture, so the release lands on a fresh dragover
    await page.mouse.move(from.x, t.y + t.height * 0.8 + 2, { steps: 2 });
    await page.mouse.up();

    const moved = [before[1], before[2], before[0], ...before.slice(3)];
    await expect.poll(() => order(page)).toEqual(moved);
    await expect(list).not.toHaveAttribute('data-drag', /.+/);
    await page.reload();
    await expect(items(page).first()).toBeVisible();
    await expect.poll(() => order(page)).toEqual(moved);

    // the same press dragged onto the board makes a step there, and the list does not move
    const steps = page.locator('.react-flow__node-step');
    const n = await steps.count();
    const board = (await page.locator('.react-flow__pane').boundingBox())!;
    const s = await mid(items(page).nth(0));
    await page.mouse.move(s.x, s.y);
    await page.mouse.down();
    await page.mouse.move(s.x + 30, s.y, { steps: 4 });
    await page.mouse.move(board.x + board.width / 2, board.y + board.height / 2, { steps: 15 });
    await expect(list).toHaveAttribute('data-drag', 'outside');
    await page.mouse.up();
    await expect(steps).toHaveCount(n + 1);
    await expect.poll(() => order(page)).toEqual(moved);
    await page.keyboard.press('Control+z');
    await expect(steps).toHaveCount(n);

    // the keyboard: Alt+Down moves the focused step one place
    await items(page).nth(0).focus();
    await page.keyboard.press('Alt+ArrowDown');
    await expect.poll(() => order(page)).toEqual([moved[1], moved[0], ...moved.slice(2)]);
  });
});
