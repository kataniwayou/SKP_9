import { expect, type Page } from '@playwright/test';

// The Show ▾ menu in the top bar (spec docs/superpowers/specs/2026-12-03-acto-board-visibility-design.md): what the board
// shows, as ticks on workflows and schemas. It replaced the Schemas toggle (2026-11-26), so the Schemas mode is on while any
// schema row is ticked.

// not Layers ▾, which shares the class (since the Metrics overlay, 12-14)
export const showButton = (page: Page) => page.locator('button.show-menu', { hasNotText: /^Layers/ });
/** The open menu (absent while closed). */
export const showPop = (page: Page) => page.getByRole('dialog', { name: 'What the board shows' });
/** The red orphan count on the button, there whether schemas are shown or not. */
export const orphanBadge = (page: Page) => showButton(page).locator('.schemas-n');
/** The button's count of shown schemas: there only while the Schemas mode is on. */
export const schemasShownBadge = (page: Page) => showButton(page).locator('.show-n[title="schemas shown"]');
/** A workflow row (by name; "steps in no workflow" for No workflow) or a schema row (`name version`). */
export const showRow = (page: Page, name: string) => showPop(page).getByRole('checkbox', { name, exact: true });
/** A group's own tri-state tick: Running, Stopped, No workflow, Orphan, Held, Wired. */
export const showGroupTick = (page: Page, group: string) => showPop(page).getByRole('checkbox', { name: group, exact: true });
/** A group's block in the menu: its tick and its rows. */
export const showGroup = (page: Page, group: string) =>
  showPop(page).locator('.show-list > div').filter({ has: page.locator('label.sm-grp').getByRole('checkbox', { name: group, exact: true }) });

export async function openShow(page: Page) {
  if (await showPop(page).count() === 0) await showButton(page).click();
  await expect(showPop(page)).toBeVisible();
}
/** Esc closes the menu (and gives the focus back to the button). */
export async function closeShow(page: Page) {
  if (await showPop(page).count() > 0) await page.keyboard.press('Escape');
  await expect(showPop(page)).toHaveCount(0);
}

export const expectSchemasOn = (page: Page, on: boolean) => expect(schemasShownBadge(page), on ? 'the Schemas mode is on' : 'the Schemas mode is off').toHaveCount(on ? 1 : 0);

/** The Schemas mode on (every schema ticked: Schemas · All) or off (Schemas · None), through the menu, which is closed after. */
export async function showSchemas(page: Page, on: boolean) {
  await openShow(page);
  await showPop(page).getByRole('button', { name: on ? 'All schemas' : 'No schemas', exact: true }).click();
  await closeShow(page);
  await expectSchemasOn(page, on);
}

/** Ticks or unticks one row through the menu, which is closed after. */
export async function setShown(page: Page, name: string, on: boolean) {
  await openShow(page);
  const row = showRow(page, name);
  if ((await row.isChecked()) !== on) await row.click();
  await expect(row).toBeChecked({ checked: on });
  await closeShow(page);
}

/** The stored Show state (localStorage acto.shown), or null when none is stored. */
export const storedShown = (page: Page) => page.evaluate(() => {
  const raw = localStorage.getItem('acto.shown');
  return raw === null ? null : JSON.parse(raw) as { hiddenWorkflows: string[]; shownSchemas: string[]; schemaGroupsAll: string[] };
});
