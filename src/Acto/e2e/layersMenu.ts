import { expect, type Page } from '@playwright/test';

// The Layers ▾ menu in the top bar (Metrics overlay spec §3): the Metrics tick and its poll interval. Same shape as showMenu.ts.

export type IntervalS = 5 | 15 | 30 | 60;

export const layersButton = (page: Page) => page.locator('button.show-menu', { hasText: /^Layers · \d ▾$/ });
/** The open menu (absent while closed). */
export const layersPop = (page: Page) => page.getByRole('dialog', { name: 'Layers', exact: true });
export const metricsTick = (page: Page) => layersPop(page).getByRole('checkbox', { name: 'Metrics', exact: true });
export const intervalSelect = (page: Page) => layersPop(page).getByRole('combobox', { name: 'Poll interval' });

export async function openLayers(page: Page) {
  if (await layersPop(page).count() === 0) await layersButton(page).click();
  await expect(layersPop(page)).toBeVisible();
}
/** Esc closes the menu (and gives the focus back to the button). */
export async function closeLayers(page: Page) {
  if (await layersPop(page).count() > 0) await page.keyboard.press('Escape');
  await expect(layersPop(page)).toHaveCount(0);
}

/** Metrics on or off, and the interval when given, through the menu, which is closed after. */
export async function setMetrics(page: Page, on: boolean, intervalS?: IntervalS) {
  await openLayers(page);
  if ((await metricsTick(page).isChecked()) !== on) await metricsTick(page).click();
  await expect(metricsTick(page)).toBeChecked({ checked: on });
  if (intervalS !== undefined) await intervalSelect(page).selectOption(String(intervalS));
  await closeLayers(page);
}

/** The stored settings (localStorage acto.layers), or null when none is stored. */
export const storedLayers = (page: Page) => page.evaluate(() => {
  const raw = localStorage.getItem('acto.layers');
  return raw === null ? null : JSON.parse(raw) as { metrics: boolean; intervalS: number };
});
