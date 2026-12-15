import { expect, type Locator, type Page } from '@playwright/test';
import { saveButton } from './helpers';

// The list behind Push's count [user, 2026-12-13] (commit 5eec7167): Push and its ▾ are one button; the ▾ opens one line per
// unsaved row, in two sections, what changes the workflows and what is layout only.

/** The ▾ half of the Push button. */
export const caret = (page: Page) => page.getByRole('button', { name: 'List the unsaved changes' });
/** The open list (absent while closed). */
export const changesPop = (page: Page) => page.getByRole('dialog', { name: 'Unsaved changes' });
/** The line of one unsaved row, by its key (`step:<id>`, `cache:<id>`, `assignment:<id>`, ...). */
export const changeLine = (page: Page, key: string) => changesPop(page).locator(`.chg-it[data-key="${key}"]`);
/** A section's block: 'workflow' (Changes the workflows) or 'layout' (Layout only). */
export const section = (page: Page, effect: 'workflow' | 'layout') => changesPop(page).locator(`[data-effect="${effect}"]`);
/** Every line, in the order shown. */
export const allLines = (page: Page): Locator => changesPop(page).locator('.chg-it');

export async function openChanges(page: Page): Promise<Locator> {
  if (await changesPop(page).count() === 0) await caret(page).click();
  await expect(changesPop(page)).toBeVisible();
  return changesPop(page);
}
export async function closeChanges(page: Page) {
  if (await changesPop(page).count() > 0) await page.keyboard.press('Escape');
  await expect(changesPop(page)).toHaveCount(0);
}
/** The header: `N unsaved rows · W workflow changes · L layout only`. */
export const changesHead = async (page: Page) => (await changesPop(page).locator('.chg-head').innerText()).trim();
/** N from `Push · N`, 0 for `Push`. */
export async function pushCount(page: Page): Promise<number> {
  const t = ((await saveButton(page).getAttribute('aria-label'))!).trim();
  return t === 'Push' ? 0 : Number(/·\s*(\d+)/.exec(t)?.[1] ?? NaN);
}
/** The list's line count equals Push's count (the list is opened and closed again when it was closed). */
export async function expectListMatchesCount(page: Page) {
  const wasOpen = await changesPop(page).count() > 0;
  const n = await pushCount(page);
  if (n === 0) { await expect(caret(page)).toBeDisabled(); return; }
  await openChanges(page);
  await expect(allLines(page)).toHaveCount(n);
  if (!wasOpen) await closeChanges(page);
}
