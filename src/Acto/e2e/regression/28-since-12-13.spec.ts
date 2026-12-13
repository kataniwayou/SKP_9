import type { Page } from '@playwright/test';
import { test, expect } from '../fixtures';
import { caNode, childTab, inspector, openAt, selectWorkflowAlone, stNode, tab, wfNode } from '../helpers';
import { seed } from '../seed';
import { closeShow, openShow, showGroupTick, showPop, showRow, storedShown } from '../showMenu';

// Regression 28 (user, 2026-12-13): "we have through several acto modifications today, gather all the modifications and plan
// ui in head e2e regression tests that include all the modifications". Every Acto change of 2026-12-13 that runs without a
// workflow running, on seeded e2e- rows: the Show ▾ Caches section (ba01caf0), key labels open the assignment (6c5548a8) and
// are easy to hit (70c01a80), and the changes list behind Push (5eec7167). The live half is 29. Plan:
// docs/superpowers/plans/2026-12-13-acto-regression-12-13.md.

const P = 'e2e-r28';
const N = { w1: `${P}-w1`, w2: `${P}-w2`, ca: `${P}-ca`, cb: `${P}-cb`, cz: `${P}-cz` };

/** w1 → a → sh, w2 → b → sh; solo in no workflow; cache ca on w1, cb on w2, cz on none; payloads pa (a), psh1/psh2 (sh). */
export const SEED28 = {
  steps: [
    { key: 'a', name: `${P}-a`, at: { x: 300, y: 60 }, next: ['sh'] },
    { key: 'b', name: `${P}-b`, at: { x: 300, y: 300 }, next: ['sh'] },
    { key: 'sh', name: `${P}-sh`, at: { x: 640, y: 180 } },
    { key: 'solo', name: `${P}-solo`, at: { x: 640, y: 420 } },
  ],
  caches: [
    { key: 'ca', name: N.ca, root: N.ca, at: { x: 40, y: -120 } },
    { key: 'cb', name: N.cb, root: N.cb, at: { x: 40, y: 480 } },
    { key: 'cz', name: N.cz, root: N.cz, at: { x: 900, y: 420 } },
  ],
  payloads: [
    { key: 'pa', step: 'a', payload: '{"a":1}' },
    { key: 'psh1', step: 'sh', payload: '{"w":1}' },
    { key: 'psh2', step: 'sh', payload: '{"w":2}' },
  ],
  workflows: [
    { key: 'w1', name: N.w1, at: { x: 40, y: 60 }, entry: ['a'], caches: ['ca'], payloads: ['pa', 'psh1'] },
    { key: 'w2', name: N.w2, at: { x: 40, y: 300 }, entry: ['b'], caches: ['cb'], payloads: ['psh2'] },
  ],
} as const;

/** The key labels under a step, in the order the board draws them (the picked workflows' order). */
export const labels = (page: Page, step: string) => stNode(page, step).locator('button.key-chip');
const picks = (page: Page) => page.evaluate(() =>
  (JSON.parse(localStorage.getItem('acto.view') ?? '{}').selection?.picks ?? []).map((p: { kind: string; id?: string }) => `${p.kind}:${p.id}`));
const transform = (page: Page) => page.evaluate(() => (document.querySelector('.react-flow__viewport') as HTMLElement).style.transform);
const hiddenCaches = async (page: Page) => ((await storedShown(page)) as { hiddenCaches?: string[] } | null)?.hiddenCaches ?? [];
/** Counts the pushes (POST /model/apply) the page makes from now on. */
function countApplies(page: Page) {
  const seen = { n: 0 };
  page.on('request', (r) => { if (r.method() === 'POST' && new URL(r.url()).pathname.endsWith('/model/apply')) seen.n++; });
  return seen;
}

test('28 · Show ▾ caches: rows, ticks, workflow hidden, search, reload, a jump ticks it', async ({ page }) => {
  const id = await seed(SEED28);
  const applies = countApplies(page);
  await openAt(page);
  await expect(caNode(page, id.ca!)).toBeVisible();

  await openShow(page);
  await showPop(page).getByRole('searchbox').fill(`${P}-c`);
  const rows = showPop(page).locator('label.show-it').filter({ has: page.getByRole('checkbox') });
  await expect(rows.locator('.nm')).toHaveText([N.ca, N.cb, N.cz]);
  await expect(rows.nth(0).locator('.where')).toContainText(N.w1);
  await expect(rows.nth(1).locator('.where')).toContainText(N.w2);
  await expect(rows.nth(2).locator('.where')).toHaveText(/no workflow/);

  // a cache's own tick only hides it: w1 stays drawn
  await showRow(page, N.ca).uncheck();
  await expect(caNode(page, id.ca!)).toHaveCount(0);
  await expect(wfNode(page, id.w1!)).toBeVisible();
  expect(await hiddenCaches(page)).toContain(id.ca);

  // w2 hidden: cb stays ticked, greyed "workflow hidden", not drawn
  await showPop(page).getByRole('searchbox').fill(P);
  await showRow(page, N.w2).uncheck();
  const cbRow = showPop(page).locator('label.show-it', { has: page.getByRole('checkbox', { name: N.cb, exact: true }) });
  await expect(cbRow).toHaveClass(/blocked/);
  await expect(cbRow.locator('.where')).toHaveText('workflow hidden');
  await expect(showRow(page, N.cb)).toBeChecked();
  await expect(caNode(page, id.cb!)).toHaveCount(0);
  await showRow(page, N.w2).check();
  await expect(caNode(page, id.cb!)).toBeVisible();

  // the CACHES group tick over what the search found: mixed (ca unticked) ticks all, then all off, then all on
  await showPop(page).getByRole('searchbox').fill(`${P}-c`);
  await expect(showGroupTick(page, 'Caches')).toHaveJSProperty('indeterminate', true);
  await showGroupTick(page, 'Caches').click();
  for (const c of [N.ca, N.cb, N.cz]) await expect(showRow(page, c)).toBeChecked();
  await showGroupTick(page, 'Caches').uncheck();
  for (const c of [N.ca, N.cb, N.cz]) await expect(showRow(page, c)).not.toBeChecked();
  await showGroupTick(page, 'Caches').check();
  for (const c of [N.ca, N.cb, N.cz]) await expect(showRow(page, c)).toBeChecked();
  await showRow(page, N.ca).uncheck();
  await closeShow(page);

  // a reload keeps it hidden
  await page.reload();
  await expect(wfNode(page, id.w1!)).toBeVisible();
  await expect(caNode(page, id.ca!)).toHaveCount(0);
  expect(await hiddenCaches(page)).toContain(id.ca);

  // a jump to the unticked cache (w1's Workflow tab chip) ticks it first
  await selectWorkflowAlone(page, id.w1!);
  await inspector(page).getByRole('button', { name: `Open cache ${N.ca}` }).click();
  await expect(caNode(page, id.ca!)).toBeVisible();
  expect(await hiddenCaches(page)).not.toContain(id.ca);

  expect(applies.n, 'the Show menu is a view: nothing is pushed').toBe(0);
});

test('28 · a key label opens Step › assignment; nothing is deselected; the board does not pan; rule 2 relaxed', async ({ page }) => {
  const id = await seed(SEED28);
  await openAt(page);
  await selectWorkflowAlone(page, id.w1!);
  await wfNode(page, id.w2!).locator('.tri').click({ modifiers: ['Control'] });
  await expect(labels(page, id.sh!)).toHaveCount(2);
  const before = await transform(page);

  // sh is reached by both: the first label is w1's
  await labels(page, id.sh!).nth(0).click();
  await expect(childTab(page, 'Step', N.w1)).toHaveAttribute('aria-selected', 'true');
  await expect(inspector(page)).toContainText(new RegExp(`assignment · belongs to ${N.w1}`, 'i'));
  await expect(wfNode(page, id.w1!).locator('.tri.sel')).toHaveCount(1);
  await expect(wfNode(page, id.w2!).locator('.tri.sel')).toHaveCount(1);
  expect(await picks(page)).toEqual([`workflow:${id.w1}`, `workflow:${id.w2}`, `step:${id.sh}`]);
  expect(await transform(page), 'the board does not pan').toBe(before);
  await labels(page, id.sh!).nth(1).click();
  await expect(childTab(page, 'Step', N.w2)).toHaveAttribute('aria-selected', 'true');

  // b is on w2's stream only: Step shows w2's tab and none for w1, and w1 stays picked (rule 2 relaxed)
  await stNode(page, id.b!).locator('.sn').click();
  await expect(tab(page, 'Step')).toBeVisible();
  await expect(childTab(page, 'Step', N.w2)).toHaveCount(1);
  await expect(childTab(page, 'Step', N.w1)).toHaveCount(0);
  await expect(wfNode(page, id.w1!).locator('.tri.sel')).toHaveCount(1);

  // solo is on neither stream: the pick list
  await stNode(page, id.solo!).locator('.sn').click();
  await expect(inspector(page).locator('ol.in-picks')).toBeVisible();
  await expect(inspector(page).locator('ol.in-picks li')).toHaveCount(3);
});

test('28 · zoomed out to 0.4, a click just below a key label still opens it', async ({ page }) => {
  const id = await seed(SEED28);
  await openAt(page, { x: 0, y: 0 }, 0.4);
  await selectWorkflowAlone(page, id.w1!);
  const box = (await labels(page, id.sh!).first().boundingBox())!;
  expect(box.height).toBeLessThan(8);
  await page.mouse.click(box.x + box.width / 2, box.y + box.height + 4);
  await expect(childTab(page, 'Step', N.w1)).toHaveAttribute('aria-selected', 'true');
  expect(await picks(page)).toEqual([`workflow:${id.w1}`, `step:${id.sh}`]);
});
