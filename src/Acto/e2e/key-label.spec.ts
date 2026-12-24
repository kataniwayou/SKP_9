import { test, expect } from './fixtures';
import { childTab, inspector, openAt, selectWorkflowAlone, stNode, wfNode } from './helpers';
import { seed } from './seed';

// A step's key label opens that workflow's assignment [user, 2026-12-13]: Step › <workflow> opens, every picked workflow
// stays picked, the label's step replaces any other pick. One triangle and several triangles alike. Nothing is saved.

const SEED = {
  steps: [
    { key: 's1', name: 'e2e-kl-first', at: { x: 260, y: 60 }, next: ['s2'] },
    { key: 's2', name: 'e2e-kl-second', at: { x: 560, y: 60 } },
    { key: 's3', name: 'e2e-kl-other', at: { x: 260, y: 300 } },
  ],
  payloads: [
    { key: 'p1', step: 's1', payload: '{"first":1}' },
    { key: 'p2', step: 's2', payload: '{"second":2,"more":3}' },
    { key: 'p3', step: 's3', payload: '{"other":1}' },
  ],
  workflows: [
    { key: 'wa', name: 'e2e-kl-a', at: { x: 0, y: 40 }, entry: ['s1'], payloads: ['p1', 'p2'] },
    { key: 'wb', name: 'e2e-kl-b', at: { x: 0, y: 280 }, entry: ['s3'], payloads: ['p3'] },
  ],
} as const;

const label = (page: import('@playwright/test').Page, step: string) => stNode(page, step).locator('button.key-chip');
const picks = (page: import('@playwright/test').Page) => page.evaluate(() =>
  (JSON.parse(localStorage.getItem('acto.view') ?? '{}').selection?.picks ?? []).map((p: { kind: string; id?: string }) => `${p.kind}:${p.id}`));

test('one triangle: its key label opens Step › that workflow, the triangle stays picked', async ({ page }) => {
  const id = await seed(SEED);
  await openAt(page);
  await selectWorkflowAlone(page, id.wa!);
  await expect(label(page, id.s2!)).toHaveText('◆ 2 keys');
  await label(page, id.s2!).click();
  await expect(childTab(page, 'Step', 'e2e-kl-a')).toHaveAttribute('aria-selected', 'true');
  await expect(inspector(page)).toContainText(/assignment · belongs to e2e-kl-a/i);
  await expect(wfNode(page, id.wa!).locator('.tri.sel')).toHaveCount(1);
  expect(await picks(page)).toEqual([`workflow:${id.wa}`, `step:${id.s2}`]);
  // another label: its step replaces the first, the triangle stays
  await label(page, id.s1!).click();
  await expect(inspector(page)).toContainText(/assignment · belongs to e2e-kl-a/i);
  expect(await picks(page)).toEqual([`workflow:${id.wa}`, `step:${id.s1}`]);
});

test('two triangles: each label opens its own workflow; both triangles stay picked', async ({ page }) => {
  const id = await seed(SEED);
  await openAt(page);
  await selectWorkflowAlone(page, id.wa!);
  await wfNode(page, id.wb!).locator('.tri-nm').click({ modifiers: ['Control'] });
  await label(page, id.s3!).click();
  await expect(childTab(page, 'Step', 'e2e-kl-b')).toHaveAttribute('aria-selected', 'true');
  expect(await picks(page)).toEqual([`workflow:${id.wa}`, `workflow:${id.wb}`, `step:${id.s3}`]);
  await label(page, id.s2!).click();
  await expect(childTab(page, 'Step', 'e2e-kl-a')).toHaveAttribute('aria-selected', 'true');
  expect(await picks(page)).toEqual([`workflow:${id.wa}`, `workflow:${id.wb}`, `step:${id.s2}`]);
});

test('one triangle with its step already picked: the label still opens the assignment (from Step and from Processor)', async ({ page }) => {
  const id = await seed(SEED);
  await openAt(page);
  await selectWorkflowAlone(page, id.wa!);
  await stNode(page, id.s2!).locator('.sn').click();
  expect(await picks(page)).toEqual([`workflow:${id.wa}`, `step:${id.s2}`]);
  await expect(inspector(page).getByRole('tab', { name: /^Step$/ })).toHaveAttribute('aria-selected', 'true');
  await expect(childTab(page, 'Step', 'e2e-kl-a')).toHaveAttribute('aria-selected', 'false');
  await label(page, id.s2!).click();
  await expect(childTab(page, 'Step', 'e2e-kl-a')).toHaveAttribute('aria-selected', 'true');
  expect(await picks(page)).toEqual([`workflow:${id.wa}`, `step:${id.s2}`]);
  // from the Processor tab
  await inspector(page).getByRole('tab', { name: /^Processor$/ }).click();
  await label(page, id.s2!).click();
  await expect(childTab(page, 'Step', 'e2e-kl-a')).toHaveAttribute('aria-selected', 'true');
});

test('one triangle, another step picked: the label replaces it and opens the assignment', async ({ page }) => {
  const id = await seed(SEED);
  await openAt(page);
  await selectWorkflowAlone(page, id.wa!);
  await stNode(page, id.s1!).locator('.sn').click();
  await label(page, id.s2!).click();
  await expect(childTab(page, 'Step', 'e2e-kl-a')).toHaveAttribute('aria-selected', 'true');
  expect(await picks(page)).toEqual([`workflow:${id.wa}`, `step:${id.s2}`]);
});

test('zoomed out, one triangle: a click that just misses the tiny label still opens the assignment, not the step', async ({ page }) => {
  const id = await seed(SEED);
  await openAt(page, { x: 0, y: 0 }, 0.4);
  await selectWorkflowAlone(page, id.wa!);
  const box = (await label(page, id.s2!).boundingBox())!;
  expect(box.height).toBeLessThan(8); // tiny on screen
  await page.mouse.click(box.x + box.width / 2, box.y + box.height + 4);
  await expect(childTab(page, 'Step', 'e2e-kl-a')).toHaveAttribute('aria-selected', 'true');
  expect(await picks(page)).toEqual([`workflow:${id.wa}`, `step:${id.s2}`]);
  // well outside the hit area: the empty board clears the picks, nothing opens
  await page.mouse.click(box.x + box.width / 2, box.y + box.height + 40);
  expect(await picks(page)).toEqual([]);
});
