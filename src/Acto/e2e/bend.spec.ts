import type { Page } from '@playwright/test';
import { test, expect } from './fixtures';
import { clickEmptyBoard, inspector, openAt, save, wireEdge } from './helpers';
import { seed } from './seed';
import { getJson, type Row } from './stack';

// A wire bends by dragging it [user, 2026-11-29, the approved mock v5]: an open hand over it, the grabbed spot stays under the
// cursor, the head never turns, one drag is one undo step, a still press is still a click, and Save stores the bend on the
// step link (BaseAPI wireBends) so a reload draws it bent. Real mouse gestures at zoom 1.

const SEED = {
  steps: [
    { key: 'a', name: 'e2e-bend-from', at: { x: 120, y: 120 }, next: ['b'] },
    { key: 'b', name: 'e2e-bend-to', at: { x: 560, y: 220 } },
  ],
} as const;

const wirePath = (page: Page, from: string, to: string) => wireEdge(page, from, to).locator('path.wire');
const hit = (page: Page, from: string, to: string) => wireEdge(page, from, to).locator('path.wire-hit');

/** The screen point at fraction `f` along the drawn wire. */
async function along(page: Page, from: string, to: string, f: number) {
  return wirePath(page, from, to).evaluate((el, frac) => {
    const p = el as SVGPathElement;
    const q = p.getPointAtLength(p.getTotalLength() * frac);
    const m = p.getScreenCTM()!;
    return { x: q.x * m.a + q.y * m.c + m.e, y: q.x * m.b + q.y * m.d + m.f };
  }, f);
}

/** The wire's direction over its last few units, in degrees (0: rightward). */
async function arrival(page: Page, from: string, to: string) {
  return wirePath(page, from, to).evaluate((el) => {
    const p = el as SVGPathElement, L = p.getTotalLength();
    const a = p.getPointAtLength(L - 4), b = p.getPointAtLength(L);
    return Math.atan2(b.y - a.y, b.x - a.x) * 180 / Math.PI;
  });
}

test('a wire bends by dragging it: the hand, the grabbed spot under the cursor, a level head, one undo step, a still press still picks', async ({ page }) => {
  const id = await seed(SEED);
  const [a, b] = [id.a!, id.b!];
  await openAt(page);
  await expect(wireEdge(page, a, b)).toHaveCount(1);
  expect(await hit(page, a, b).evaluate((el) => getComputedStyle(el).cursor)).toBe('grab');
  const straight = await wirePath(page, a, b).getAttribute('d');

  // a still press is a click: it picks the wire (its toolbar), and bends nothing
  const mid = await along(page, a, b, 0.5);
  await page.mouse.click(mid.x, mid.y);
  await expect(page.locator('.toolbar').getByRole('button', { name: 'Delete', exact: true })).toBeVisible();
  expect(await wirePath(page, a, b).getAttribute('d')).toBe(straight);
  // unpicked again: a picked wire's toolbar (Delete · Remove, wider since 12-17) sits over its middle and would take the press
  await clickEmptyBoard(page);

  // grab at 30 % and pull: the dashed guide while dragging, and the grabbed spot stays under the cursor
  const p = await along(page, a, b, 0.3);
  await page.mouse.move(p.x, p.y);
  await page.mouse.down();
  await page.mouse.move(p.x + 40, p.y + 140, { steps: 12 });
  await expect(wireEdge(page, a, b).locator('.wire-guide')).toHaveCount(1);
  const grip = await wireEdge(page, a, b).locator('.wire-grip').boundingBox();
  expect(Math.hypot(grip!.x + grip!.width / 2 - (p.x + 40), grip!.y + grip!.height / 2 - (p.y + 140))).toBeLessThan(3);
  await page.mouse.up();
  await expect(wireEdge(page, a, b).locator('.wire-guide')).toHaveCount(0);
  await expect(wireEdge(page, a, b).locator('g.link-wire')).toHaveAttribute('data-bent', 'true');
  expect(Math.abs(await arrival(page, a, b)), 'the wire arrives level: the head never turns').toBeLessThan(3);

  // one drag, one undo step
  await inspector(page).getByRole('button', { name: 'Undo', exact: true }).click();
  expect(await wirePath(page, a, b).getAttribute('d')).toBe(straight);
  await inspector(page).getByRole('button', { name: 'Redo', exact: true }).click();
  await expect(wireEdge(page, a, b).locator('g.link-wire')).toHaveAttribute('data-bent', 'true');
  const bent = await wirePath(page, a, b).getAttribute('d');

  // Save stores it on the step link, and a reload draws it the same
  expect((await save(page)).applied).toBe(true);
  const row = await getJson<Row>(`/steps/${a}`);
  const bends = row.wireBends as { nextStepId: string; x: number; y: number }[];
  expect(bends).toHaveLength(1);
  expect(bends[0]!.nextStepId).toBe(b);
  expect(bends[0]!.y).toBeGreaterThan(60);
  await page.reload();
  await expect(wireEdge(page, a, b)).toHaveCount(1);
  expect(await wirePath(page, a, b).getAttribute('d')).toBe(bent);
  await clickEmptyBoard(page);

  // grabbed by its middle (the bent dot) and dropped on the straight wire's middle, it snaps straight; Save clears the bend
  const dot = await wireEdge(page, a, b).locator('.wire-bent').boundingBox();
  const from = { x: dot!.x + dot!.width / 2, y: dot!.y + dot!.height / 2 };
  await page.mouse.move(from.x, from.y);
  await page.mouse.down();
  await page.mouse.move((from.x + mid.x) / 2, (from.y + mid.y) / 2, { steps: 6 });
  await page.mouse.move(mid.x + 2, mid.y + 2, { steps: 6 });
  await expect(wireEdge(page, a, b).locator('.wire-guide.near')).toHaveCount(1);
  await page.mouse.up();
  await expect(wireEdge(page, a, b).locator('g.link-wire')).not.toHaveAttribute('data-bent', 'true');
  expect((await save(page)).applied).toBe(true);
  expect((await getJson<Row>(`/steps/${a}`)).wireBends).toEqual([]);
});
