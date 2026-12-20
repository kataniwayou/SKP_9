import type { Locator, Page } from '@playwright/test';
import { test, expect } from '../fixtures';
import { openAt, outLine, pickStep, saveButton, selbar, stNode } from '../helpers';
import { seed } from '../seed';
import { API } from '../stack';

// Regression 37 (user, 2026-12-20): with many picks, the selection bar's Remove question named every pick on one line and
// ran the bar off both sides of the board (12 picks: 2246 px wide, left -388, Remove and Cancel ~500 px past the board's
// right edge). The question now names the first 3 and counts the rest ("and 9 more"), and it wraps, so the bar and its
// Remove · Cancel stay on the board whatever the picks and names.

const N = 12;
// long names, so the 3 named picks alone make a long question that must wrap
const name = (i: number) => `e2e-rm-many-a-rather-long-step-name-${String(i).padStart(2, '0')}`;
const SEED = {
  steps: Array.from({ length: N }, (_, i) => ({ key: `S${i}`, name: name(i), at: { x: 100 + (i % 4) * 300, y: 40 + Math.floor(i / 4) * 200 } })),
};

const status = async (table: string, id: string) => (await fetch(`${API}/${table}/${id}`)).status;
const boardBox = async (page: Page) => (await page.locator('.board .react-flow').first().boundingBox())!;

/** Whole inside the board, and on screen. */
async function expectOnBoard(page: Page, what: string, el: Locator) {
  const b = await boardBox(page);
  const r = (await el.boundingBox())!;
  expect(r.x, `${what}: left edge on the board`).toBeGreaterThanOrEqual(b.x);
  expect(r.x + r.width, `${what}: right edge on the board`).toBeLessThanOrEqual(b.x + b.width);
  expect(r.y, `${what}: top edge on the board`).toBeGreaterThanOrEqual(b.y);
  expect(r.y + r.height, `${what}: bottom edge on the board`).toBeLessThanOrEqual(b.y + b.height);
}

/** The first pick replaces any selection; the rest add to it. */
async function pickAll(page: Page, id: Record<string, string>) {
  for (let i = 0; i < N; i++) await pickStep(page, id[`S${i}`]!, i > 0);
  await expect(selbar(page).locator('.selbar-pill')).toHaveText(`${N} SELECTED`);
}

// at 1100 px the board is ~550 px wide: zoomed out so all 12 steps show
for (const [width, zoom] of [[1600, 0.6], [1100, 0.4]] as const) {
  test(`37 · ${N} picks at ${width} px: the Remove question names 3 and counts the rest; the bar, Remove and Cancel stay on the board`, async ({ page }) => {
    await page.setViewportSize({ width, height: 900 });
    const id = await seed(SEED as never);
    await openAt(page, { x: 0, y: 0 }, zoom);
    await pickAll(page, id);

    const bar = selbar(page);
    await bar.getByRole('button', { name: 'Remove' }).click();
    const question = `Remove these ${N} items from BaseAPI now (step ${name(0)}, step ${name(1)}, step ${name(2)} and ${N - 3} more)? What goes with them goes too. This cannot be undone.`;
    await expect(bar.locator('.selbar-ask')).toHaveText(question);
    await expect(bar.getByRole('button')).toHaveText(['Remove', 'Cancel']);
    await expectOnBoard(page, 'the selection bar', bar);
    await expectOnBoard(page, 'Remove', bar.getByRole('button', { name: 'Remove' }));
    await expectOnBoard(page, 'Cancel', bar.getByRole('button', { name: 'Cancel' }));
    const ask = (await bar.locator('.selbar-ask').boundingBox())!;
    expect(ask.height, 'the question wraps rather than widening the bar').toBeGreaterThan(30);
    await page.screenshot({ path: `test-results/37-remove-many-${width}.png` });

    // Cancel, pressed where it is: nothing is removed
    await bar.getByRole('button', { name: 'Cancel' }).click();
    await expect(bar.getByRole('button')).toHaveText(['Copy', 'Delete', 'Remove']);
    expect(await status('steps', id.S0!)).toBe(200);

    // Remove, pressed where it is: all 12 go, named in full in the Output
    await bar.getByRole('button', { name: 'Remove' }).click();
    await bar.getByRole('button', { name: 'Remove' }).click();
    await expect(outLine(page, `Removed ${Array.from({ length: N }, (_, i) => `step ${name(i)}`).join(', ')} from BaseAPI`)).toBeVisible();
    for (let i = 0; i < N; i++) {
      await expect(stNode(page, id[`S${i}`]!)).toHaveCount(0);
      expect(await status('steps', id[`S${i}`]!)).toBe(404);
    }
    await expect(saveButton(page), 'nothing left unsaved').toHaveAccessibleName('Push');
  });
}
