import type { Page } from '@playwright/test';
import { test, expect } from '../fixtures';
import { clickEmptyBoard, field, openAt, out, outLine, pickStep, save, saveButton, stNode, waitLoaded } from '../helpers';
import { seed } from '../seed';
import { apply, bodyOf, getJson, type Row } from '../stack';

// Regression 19 (user, 2026-12-01): "every saving there will be background reload from db", "the chat should be aligned to this
// pattern", then Discard · Pull · Push with the dry run in Pull. Acto works as git does with BaseAPI: Pull reads BaseAPI, merges it
// into the board field by field against the rows the board read (a field only one side changed takes that side), names every
// conflict (the same field changed on both sides) and dry-runs the unsaved changes; Push pulls first and applies only when the pull
// is clean. A conflict offers Take stored (theirs, on the conflicting fields only) and Keep mine (mine, overwriting theirs).
// Every check reads Postgres back through BaseAPI; "elsewhere" is a write straight to BaseAPI, as another designer's push would be.

const P = 'e2e-merge19';

async function changeElsewhere(id: string, patch: Record<string, unknown>) {
  const row = await getJson<Row>(`/steps/${id}`);
  const r = await apply([{ op: 'update', table: 'steps', id, row: { ...bodyOf(row), ...patch }, updatedAt: row.updatedAt as string }]);
  expect(r.applied, 'the change elsewhere is stored').toBe(true);
}
const stored = (id: string) => getJson<Row & { name: string; description: string | null }>(`/steps/${id}`);
const pullButton = (page: Page) => page.getByRole('button', { name: 'Pull', exact: true });
const takeStored = (page: Page) => page.getByRole('button', { name: 'Take stored' });
const keepMine = (page: Page) => page.getByRole('button', { name: 'Keep mine' });

async function oneStep(page: Page, tag: string) {
  const id = await seed({ steps: [{ key: 's', name: `${P}-${tag}`, at: { x: 300, y: 120 } }] });
  await openAt(page);
  return id.s!;
}
async function editHere(page: Page, id: string, label: 'Name' | 'Description', value: string) {
  await pickStep(page, id);
  await field(page, label).fill(value);
  await clickEmptyBoard(page);
}

test('different fields: my rename and a description changed elsewhere both land; Output says what was pulled', async ({ page }) => {
  const s = await oneStep(page, 'fields');
  await editHere(page, s, 'Name', `${P}-fields-mine`);
  await changeElsewhere(s, { description: 'theirs' });
  const r = await save(page);
  expect(r.applied).toBe(true);
  await expect(outLine(page, 'Pulled 1 change made elsewhere')).toHaveCount(1);
  expect(await stored(s)).toMatchObject({ name: `${P}-fields-mine`, description: 'theirs' });
});

test('the same field on both sides: nothing is sent, the red line names theirs and mine, Keep mine then Push stores mine', async ({ page }) => {
  const s = await oneStep(page, 'conflict');
  await editHere(page, s, 'Name', `${P}-conflict-mine`);
  await changeElsewhere(s, { name: `${P}-conflict-theirs` });
  expect((await save(page)).sent).toBe(false);
  await expect(outLine(page, new RegExp(`^Push refused · step ${P}-conflict-mine 1\\.0\\.0 \\[id ${s}\\] — changed elsewhere in the same field: name is "${P}-conflict-theirs" there, "${P}-conflict-mine" here\\. Fix: take the stored version of those fields, or keep yours \\(it overwrites theirs\\), then push$`))).toHaveCount(1);
  expect((await stored(s)).name, 'nothing stored').toBe(`${P}-conflict-theirs`);
  await expect(takeStored(page)).toBeVisible();
  await expect(page.getByRole('group', { name: 'Conflicts' })).toContainText('1 changed elsewhere');
  await keepMine(page).click();
  await expect(keepMine(page)).toHaveCount(0);
  expect((await save(page)).applied).toBe(true);
  expect((await stored(s)).name).toBe(`${P}-conflict-mine`);
});

test('Take stored on a field conflict takes theirs on that field only; my other change to the row is pushed', async ({ page }) => {
  const s = await oneStep(page, 'take');
  await editHere(page, s, 'Name', `${P}-take-mine`);
  await editHere(page, s, 'Description', 'my note');
  await changeElsewhere(s, { name: `${P}-take-theirs` });
  expect((await save(page)).sent).toBe(false);
  await takeStored(page).click();
  await expect(stNode(page, s).locator('.sn')).toHaveText(`${P}-take-theirs`);
  expect((await save(page)).applied).toBe(true);
  expect(await stored(s)).toMatchObject({ name: `${P}-take-theirs`, description: 'my note' });
});

test('Pull alone: a change elsewhere shows on the board without a reload, and nothing is stored', async ({ page }) => {
  const s = await oneStep(page, 'pull');
  const before = await stored(s);
  await changeElsewhere(s, { name: `${P}-pull-theirs` });
  await pullButton(page).click();
  await expect(stNode(page, s).locator('.sn')).toHaveText(`${P}-pull-theirs`);
  await expect(outLine(page, 'Pulled 1 change made elsewhere')).toHaveCount(1);
  await expect(outLine(page, 'Pulled: nothing to push')).toHaveCount(1);
  await expect(saveButton(page)).toHaveAccessibleName('Push');
  expect((await stored(s)).updatedAt).not.toBe(before.updatedAt); // only the change elsewhere moved it
});

test('a reload over a draft merges too: my unsaved rename stays, the description changed elsewhere shows', async ({ page }) => {
  const s = await oneStep(page, 'reload');
  await editHere(page, s, 'Name', `${P}-reload-mine`);
  await changeElsewhere(s, { description: 'theirs after the draft' });
  await page.reload();
  await waitLoaded(page);
  await pickStep(page, s);
  await expect(field(page, 'Name')).toHaveValue(`${P}-reload-mine`);
  await expect(field(page, 'Description')).toHaveValue('theirs after the draft');
  await expect(saveButton(page)).toHaveAccessibleName('Push · 1');
  expect((await save(page)).applied).toBe(true);
  expect(await stored(s)).toMatchObject({ name: `${P}-reload-mine`, description: 'theirs after the draft' });
  await expect(out(page).locator('.k-err')).toHaveCount(0);
});
