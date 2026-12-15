import type { Page } from '@playwright/test';
import { test, expect } from '../fixtures';
import {
  caNode, childTab, clickEmptyBoard, dragBy, field, inspector, openAt, pickCache, pickStep, save, saveButton, selectWorkflowAlone, stNode, tab,
  toolbar, addItem, wfNode, wireEdge,
} from '../helpers';
import { allLines, caret, changeLine, changesHead, changesPop, closeChanges, expectListMatchesCount, openChanges, section } from '../changesMenu';
import { getJson, storedItems, type Row } from '../stack';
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
    { key: 'ca', name: N.ca, root: N.ca, at: { x: 900, y: 60 } },
    { key: 'cb', name: N.cb, root: N.cb, at: { x: 900, y: 240 } },
    { key: 'cz', name: N.cz, root: N.cz, at: { x: 470, y: 480 } },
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

// ---- the changes list behind Push (5eec7167) --------------------------------------------------------------------------

type Ids = Record<string, string | undefined>;
/** Grabs the drawn wire at its middle and pulls it by (dx, dy) screen px: a bend. */
async function bendWire(page: Page, from: string, to: string, dx: number, dy: number) {
  const p = await wireEdge(page, from, to).locator('path.wire').evaluate((el) => {
    const path = el as SVGPathElement;
    const q = path.getPointAtLength(path.getTotalLength() / 2);
    const m = path.getScreenCTM()!;
    return { x: q.x * m.a + q.y * m.c + m.e, y: q.x * m.b + q.y * m.d + m.f };
  });
  await page.mouse.move(p.x, p.y);
  await page.mouse.down();
  await page.mouse.move(p.x + dx, p.y + dy, { steps: 12 });
  await page.mouse.up();
}
const NEW_PAYLOAD = '{"w":11}';
/** The seven gestures, the rename of b last: 6 unsaved rows, 4 workflow changes and 2 layout only. */
async function sixRows(page: Page, id: Ids) {
  await dragBy(page, stNode(page, id.solo!), 120, 0);
  await bendWire(page, id.a!, id.sh!, 0, -60);
  await selectWorkflowAlone(page, id.w1!);
  await labels(page, id.sh!).nth(0).click();
  await field(page, 'Payload').fill(NEW_PAYLOAD);
  await pickCache(page, id.ca!);
  await addItem(page, 'k1', 'v1');
  await pickCache(page, id.cz!);
  await toolbar(page, 'cache').getByRole('button', { name: 'Delete', exact: true }).click();
  await dragBy(page, stNode(page, id.b!), 0, 60);
  await pickStep(page, id.b!);
  await field(page, 'Name').fill(`${P}-b2`);
  await clickEmptyBoard(page);
  await expect(saveButton(page)).toHaveAccessibleName('Push · 6');
}

test('28 · Push and ▾ are one button', async ({ page }) => {
  const id = await seed(SEED28);
  await openAt(page);
  await expect(saveButton(page)).toHaveAccessibleName('Push');
  await expect(caret(page)).toBeDisabled();
  await dragBy(page, stNode(page, id.solo!), 120, 0);
  await expect(saveButton(page)).toHaveAccessibleName('Push · 1');
  await expect(caret(page)).toBeEnabled();
  const unit = page.locator('.push-split');
  await expect(unit.locator('button.save-board')).toHaveCount(1);
  await expect(unit.getByRole('button', { name: 'List the unsaved changes' })).toHaveCount(1);
  const push = (await saveButton(page).boundingBox())!, car = (await caret(page).boundingBox())!;
  expect(Math.abs(car.x - (push.x + push.width)), 'the ▾ touches Push').toBeLessThanOrEqual(1);
  expect(Math.abs(car.y - push.y)).toBeLessThanOrEqual(1);
  const bg = (l: import('@playwright/test').Locator) => l.evaluate((el) => getComputedStyle(el).backgroundColor);
  expect(await bg(caret(page)), 'the same colour as Push').toBe(await bg(saveButton(page)));
  await expect(saveButton(page)).toHaveClass(/primary/);
});

test('28 · the list: one line per unsaved row, workflow changes apart from layout', async ({ page }) => {
  const id = await seed(SEED28);
  await openAt(page);
  await sixRows(page, id);
  await openChanges(page);
  expect(await changesHead(page)).toBe('6 unsaved rows · 4 workflow changes · 2 layout only');
  await expect(allLines(page)).toHaveCount(6);
  // workflow changes first
  await expect(changesPop(page).locator('[data-effect]')).toHaveCount(2);
  await expect(changesPop(page).locator('[data-effect]').first()).toHaveAttribute('data-effect', 'workflow');

  const at = (key: string, effect: 'workflow' | 'layout') => section(page, effect).locator(`.chg-it[data-key="${key}"]`);
  await expect(at(`step:${id.solo}`, 'layout')).toContainText('moved');
  await expect(at(`step:${id.solo}`, 'layout').locator('.chg-op')).toHaveText('↔');
  await expect(at(`step:${id.a}`, 'layout')).toContainText('wire bends');
  await expect(at(`assignment:${id.psh1}`, 'workflow')).toContainText('payload');
  await expect(at(`assignment:${id.psh1}`, 'workflow')).toContainText(`@ ${N.w1}`);
  await expect(at(`step:${id.b}`, 'workflow')).toContainText(`${P}-b2`);
  await expect(at(`step:${id.b}`, 'workflow').locator('.what')).toHaveText('name · also moved');
  await expect(at(`cache:${id.ca}`, 'workflow')).toContainText('1 item set');
  const gone = at(`cache:${id.cz}`, 'workflow');
  await expect(gone).toContainText('deleted');
  expect(await gone.evaluate((el) => el.tagName), 'a deleted row has no button').toBe('DIV');
  expect(await gone.locator('.nm').evaluate((el) => getComputedStyle(el).textDecorationLine)).toBe('line-through');
});

test('28 · a line opens its row; Esc and a click outside close', async ({ page }) => {
  const id = await seed(SEED28);
  await openAt(page);
  await sixRows(page, id);
  await openChanges(page);
  await changeLine(page, `step:${id.solo}`).click();
  await expect(changesPop(page)).toHaveCount(0);
  await expect(stNode(page, id.solo!).locator('.node.sel')).toHaveCount(1);
  await expect(stNode(page, id.solo!)).toBeInViewport();

  await openChanges(page);
  await changeLine(page, `assignment:${id.psh1}`).click();
  await expect(childTab(page, 'Step', N.w1)).toHaveAttribute('aria-selected', 'true');
  await expect(field(page, 'Payload')).toHaveValue(/"w": 11/);

  await openChanges(page);
  await page.keyboard.press('Escape');
  await expect(changesPop(page)).toHaveCount(0);
  await openChanges(page);
  await clickEmptyBoard(page);
  await expect(changesPop(page)).toHaveCount(0);
});

test('28 · the list follows undo, redo, Push and Discard', async ({ page }) => {
  const id = await seed(SEED28);
  await openAt(page);
  await sixRows(page, id);

  // the rename undone: b is layout only (moved); redone: a workflow change again
  await page.keyboard.press('Control+z');
  await openChanges(page);
  expect(await changesHead(page)).toBe('6 unsaved rows · 3 workflow changes · 3 layout only');
  await expect(section(page, 'layout').locator(`.chg-it[data-key="step:${id.b}"] .what`)).toHaveText('moved');
  await closeChanges(page);
  await page.keyboard.press('Control+y');
  await openChanges(page);
  expect(await changesHead(page)).toBe('6 unsaved rows · 4 workflow changes · 2 layout only');
  await closeChanges(page);

  // every undo and redo: the list's lines = Push's count
  for (let i = 0; i < 8; i++) { await page.keyboard.press('Control+z'); await expectListMatchesCount(page); }
  await expect(caret(page)).toBeDisabled();
  for (let i = 0; i < 8; i++) { await page.keyboard.press('Control+y'); await expectListMatchesCount(page); }
  await expect(saveButton(page)).toHaveAccessibleName('Push · 6');

  await save(page);
  await expect(caret(page)).toBeDisabled();
  const b = await getJson<Row & { boardX: number; boardY: number }>(`/steps/${id.b}`);
  expect(b.name).toBe(`${P}-b2`);
  const solo = await getJson<Row & { boardX: number }>(`/steps/${id.solo}`);
  const seededSolo = await getJson<Row & { boardX: number }>(`/steps/${id.sh}`);
  expect(solo.boardX, 'solo was moved right of sh').toBeGreaterThan(seededSolo.boardX);
  expect(JSON.parse((await getJson<Row & { payload: string }>(`/assignments/${id.psh1}`)).payload)).toEqual({ w: 11 });
  expect(await storedItems(id.ca!)).toEqual({ k1: 'v1' });

  // Discard empties the list
  // a, top left: solo sits under the minimap by now, where a press pans the board
  await dragBy(page, stNode(page, id.a!), 0, 40);
  await expect(caret(page)).toBeEnabled();
  await page.getByRole('button', { name: 'Discard', exact: true }).click();
  await expect(caret(page)).toBeDisabled();
});
