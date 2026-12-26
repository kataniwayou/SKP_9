import { readdirSync, readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import type { Locator } from '@playwright/test';
import { test, expect } from '../fixtures';
import { RECORDER, centreOf, pt } from '../complex';
import { clickEmptyBoard, flowPos, openAt, pickCache, pickStep, pickWorkflow, save, stNode, toolbar, unsavedCount, wireEdge } from '../helpers';
import { chatPanel, needsChat, say } from '../chatTurn';
import { seed } from '../seed';
import { getJson, type Row } from '../stack';

// Regression 49 (plan docs/superpowers/plans/2026-12-25-acto-cleanup-and-regression-since-12-17.md, Task 5): the UI changes since
// 2026-12-17 that need no running workflow, each with its false positive beside it.
//   A (C5)  a line's grab band is 14 screen px at zoom 0.5 and 2: a press 5 px off picks it, 10 px off does not
//   B (C6, C7) Rotate and bends are gone: no toolbar button, no chat tool, no stored field; dragging a line's middle changes nothing
//   C (C11) on every side a press just inside the frame moves the card; a press on the point's outer catch zone draws a line
//   D (C8)  the chat's set_line_points moves a wire's end to another point, and Push stores it (needs the chat model)

const wirePair = () => seed({
  steps: [
    { key: 'A', name: 'e2e-r49-A', at: { x: 300, y: 120 }, processor: RECORDER, next: ['B'] },
    { key: 'B', name: 'e2e-r49-B', at: { x: 760, y: 120 }, processor: RECORDER },
  ],
  caches: [{ key: 'K', name: 'e2e-r49-K', root: 'e2e-r49-K', at: { x: 300, y: 420 } }],
  workflows: [{ key: 'W', name: 'e2e-r49-W', at: { x: 0, y: 120 }, entry: ['A'], caches: ['K'] }],
});
/** The screen point halfway along a line's visible path. */
const midOf = (edge: Locator) => edge.locator('path.wire').evaluate((el) => {
  const p = el as SVGPathElement, m = p.getScreenCTM()!, q = p.getPointAtLength(p.getTotalLength() / 2);
  return { x: q.x * m.a + q.y * m.c + m.e, y: q.x * m.b + q.y * m.d + m.f };
});
/**
 * The pointer goes to the card's middle, and its points finish growing (0.12 s on hover): while one grows, its catch zone reaches
 * 8 px in instead of 7.75, so a press 8 px inside during the growth lands on the point by a quarter of a pixel (measured 2026-12-26).
 */
async function hoverCard(card: Locator) {
  const c = await centreOf(card.locator('.node'));
  await card.page().mouse.move(c.x, c.y);
  await expect.poll(() => pt(card, 0).evaluate((e) => (e.closest('.node')!.matches(':hover') ? e.getAnimations().length : -1))).toBe(0);
}
const picked = (edge: Locator) => edge.locator('g.link-wire.sel').count();

test.describe('49 · since 12-17, UI', () => {
  for (const zoom of [0.5, 2]) {
    test(`A · the grab band is 14 screen px at zoom ${zoom}`, async ({ page }) => {
      const id = await wirePair();
      await openAt(page, zoom === 2 ? { x: 420, y: 60 } : { x: 0, y: 0 }, zoom);
      const edge = wireEdge(page, id.A!, id.B!);
      const m = await midOf(edge);
      await page.mouse.click(m.x, m.y + 10);
      expect(await picked(edge), '10 px off the line: outside the 7 px half-band, nothing picked').toBe(0);
      await clickEmptyBoard(page);
      await page.mouse.click(m.x, m.y + 5);
      expect(await picked(edge), '5 px off the line: inside the band, the line is picked').toBe(1);
    });
  }

  test('B · Rotate and bends are gone everywhere', async ({ page }) => {
    const id = await wirePair();
    await openAt(page);
    for (const [what, pick, kind] of [
      ['step', () => pickStep(page, id.A!), 'step'], ['workflow', () => pickWorkflow(page, id.W!), 'workflow'], ['cache', () => pickCache(page, id.K!), 'cache'],
    ] as const) {
      await clickEmptyBoard(page);
      await pick();
      await expect(toolbar(page, kind).getByRole('button').first(), `${what}'s toolbar shows`).toBeVisible();
      await expect(toolbar(page, kind).getByRole('button', { name: /rotate|turn/i }), `${what}: no Rotate`).toHaveCount(0);
    }
    // the chat offers no rotate or bend tool
    const dir = resolve(process.cwd(), 'src', 'chat', 'tools');
    const tools = readdirSync(dir).filter((f) => f.endsWith('.ts') && !f.endsWith('.test.ts')).map((f) => readFileSync(resolve(dir, f), 'utf-8')).join('\n');
    expect(tools, 'chat tools are read').toContain('set_line_points');
    expect(tools).not.toMatch(/rotate_blocks|bend_wire|bend_cache_line|bend_entry/);
    // no stored row carries a rotation or a bend
    for (const t of ['steps', 'workflows', 'caches'] as const) {
      const keys = new Set((await getJson<Row[]>(`/${t}`)).flatMap((r) => Object.keys(r)));
      expect([...keys].filter((k) => /rotat|bend/i.test(k)), `${t}: no rotation or bend field`).toEqual([]);
    }
    // dragging a line's middle bends nothing and stores nothing
    const edge = wireEdge(page, id.A!, id.B!);
    const d0 = await edge.locator('path.wire').getAttribute('d'), u0 = await unsavedCount(page);
    const m = await midOf(edge);
    await page.mouse.move(m.x, m.y); await page.mouse.down();
    await page.mouse.move(m.x + 10, m.y + 60, { steps: 8 }); await page.mouse.up();
    expect(await edge.locator('path.wire').getAttribute('d'), 'the curve is as it was').toBe(d0);
    expect(await unsavedCount(page), 'nothing to push').toBe(u0);
  });

  test('C · on every side: just inside the frame moves the card; the point\'s outer zone draws a line', async ({ page }) => {
    const id = await wirePair();
    await openAt(page);
    const card = stNode(page, id.A!);   // A sits clear of the panels on every side
    const inward = [{ x: -8, y: 0 }, { x: 0, y: -8 }, { x: 8, y: 0 }, { x: 0, y: 8 }];   // side 0 right, 1 bottom, 2 left, 3 top
    for (const side of [0, 1, 2, 3]) {
      const was = await flowPos(card);
      await hoverCard(card);
      const p = await centreOf(pt(card, side)), v = inward[side]!;
      const edges0 = await page.locator('.react-flow__edge').count();
      // inside the frame: a drag moves the card, no line starts
      await page.mouse.move(p.x + v.x, p.y + v.y); await page.mouse.down();
      await page.mouse.move(p.x + v.x + 40, p.y + v.y + 30, { steps: 8 }); await page.mouse.up();
      const now = await flowPos(card);
      expect(Math.hypot(now.x - was.x, now.y - was.y), `side ${side}: a press 8 px inside moves the card`).toBeGreaterThan(20);
      expect(await page.locator('.react-flow__edge').count(), `side ${side}: no line from a frame press`).toBe(edges0);
      // the point's outer catch zone (5 px out): a drag draws a line (the board says drawing), the card stays
      await hoverCard(card);
      const q = await centreOf(pt(card, side)), before = await flowPos(card);
      await page.mouse.move(q.x - v.x * 0.6, q.y - v.y * 0.6); await page.mouse.down();
      await page.mouse.move(q.x - v.x * 6, q.y - v.y * 6, { steps: 8 });
      // an input point (A's left: W enters there) never starts a line [12-24]: the false positive beside the positive
      const input = await pt(card, side).evaluate((e) => e.classList.contains('input'));
      await expect(page.locator('.board.drawing'), `side ${side}: a press on the point's outer zone ${input ? 'does not draw (input point)' : 'draws'}`).toHaveCount(input ? 0 : 1);
      await page.mouse.up();
      expect(await flowPos(card), `side ${side}: drawing leaves the card in place`).toEqual(before);
      await clickEmptyBoard(page);
    }
  });

  test('D · the chat\'s set_line_points moves a wire end; Push stores it', async ({ page, request }) => {
    await needsChat(request);
    const id = await wirePair();
    await openAt(page);
    await expect(chatPanel(page)).toBeVisible();
    const turn = await say(page, 'Move the end of the wire from e2e-r49-A to e2e-r49-B so it enters e2e-r49-B at its top point (point 3). Use set_line_points; change nothing else.');
    expect(turn.actions.join(' '), 'the chat called set_line_points').toMatch(/set line points/);
    const edge = wireEdge(page, id.A!, id.B!);
    await expect.poll(async () => {
      const [, end] = await edge.locator('path.wire').evaluate((el) => {
        const p = el as SVGPathElement, m = p.getScreenCTM()!, q = p.getPointAtLength(p.getTotalLength());
        return [0, { x: q.x * m.a + q.y * m.c + m.e, y: q.x * m.b + q.y * m.d + m.f }] as const;
      });
      const top = await centreOf(pt(stNode(page, id.B!), 3));
      return Math.hypot(end.x - top.x, end.y - top.y);
    }, 'the line stops at the rim of the top point (r 3), not at its centre [user, 2026-12-25]').toBeLessThan(3.5);
    expect((await save(page)).applied).toBe(true);
    const a = (await getJson<Row[]>('/steps')).find((s) => s.id === id.A)!;
    expect((a.wirePoints as Array<{ nextStepId: string; to: number }>).find((w) => w.nextStepId === id.B)?.to, 'stored: enters at the top').toBe(3);
  });
});

