import type { Locator, Page } from '@playwright/test';
import { test, expect } from '../fixtures';
import {
  cacheEdge, caNode, clickEmptyBoard, entryEdge, field, ghost, inspector, newStep, openAt, out, outLine, PROC_B, pickCache, pickEdge,
  pickStep, save, saveButton, selbar, selectWorkflowAlone, stNode, toolbar, wfNode, wireEdge,
} from '../helpers';
import { seed } from '../seed';
import { closeShow, openShow, showPop, showSchemas } from '../showMenu';
import { layersButton, layersPop } from '../layersMenu';
import { API, getJson, type Row } from '../stack';

// Regression 34 (user, 2026-12-17; plan docs/superpowers/plans/2026-12-17-acto-remove-now-and-dropdown-outside.md, Task 4):
// Remove sits beside every Delete when BaseAPI holds the thing. It asks once on the toolbar (question · Remove · Cancel), then
// deletes only that thing in BaseAPI: no ghost, no undo, the board's other unsaved edits stay unsaved and still push. A thing
// never pushed has Remove greyed ("Not saved yet") [user, 2026-12-24]; a ghost's toolbar is Restore · Dismiss; Layers and Show ▾ close on any press outside them.
// A running workflow's Remove (disabled, "Stop the workflow first") stays unit-tested: no Start outside the live run.

const SEED = {
  schemas: [
    { key: 'O1', name: 'e2e-rm-orph-1', at: { x: 480, y: 760 } },
  ],
  steps: [
    { key: 'S1', name: 'e2e-rm-s1', at: { x: 100, y: 40 }, next: ['S2', 'S4'] },
    { key: 'S2', name: 'e2e-rm-s2', at: { x: 500, y: 40 }, next: ['S3'] },
    { key: 'S3', name: 'e2e-rm-s3', at: { x: 900, y: 40 } },
    { key: 'S4', name: 'e2e-rm-s4', at: { x: 100, y: 560 } },
    { key: 'S5', name: 'e2e-rm-s5', at: { x: 400, y: 700 } },
    // two steps in no workflow, for the selection bar
    { key: 'A', name: 'e2e-rm-lone-a', at: { x: 750, y: 560 } },
    { key: 'B', name: 'e2e-rm-lone-b', at: { x: 1000, y: 560 } },
  ],
  caches: [
    { key: 'C', name: 'e2e-rm-cache', at: { x: 750, y: 300 }, root: 'e2e-rm-cache' },
    { key: 'C3', name: 'e2e-rm-cache-3', at: { x: 1000, y: 300 }, root: 'e2e-rm-cache-3' },
  ],
  payloads: [{ key: 'P2', step: 'S5', payload: '{"e2e":"remove"}' }],
  workflows: [
    { key: 'W', name: 'e2e-rm-wf', at: { x: 450, y: 260 }, entry: ['S1', 'S2'], caches: ['C', 'C3'] },
    // a second workflow, removed with the payload only it links
    { key: 'W2', name: 'e2e-rm-wf-2', at: { x: 400, y: 900 }, entry: ['S5'], payloads: ['P2'] },
  ],
} as const;

const ghosts = (page: Page) => page.locator('.react-flow__node.ghost, .react-flow__edge.ghost');
const scNode = (page: Page, id: string) => page.locator(`.react-flow__node-schema[data-id="sc:${id}"]`);
const schemaToolbar = (page: Page) => page.getByRole('toolbar', { name: 'schema actions' });
const labels = (bar: Locator) => bar.getByRole('button');

/** BaseAPI's answer for a row: 404 once it is removed. */
const status = async (table: string, id: string) => (await fetch(`${API}/${table}/${id}`)).status;
const row = (table: string, id: string) => getJson<Row>(`/${table}/${id}`);

/** Every write the page sends to BaseAPI from now on. */
function watchWrites(page: Page): string[] {
  const writes: string[] = [];
  page.on('request', (r) => { if (r.method() !== 'GET' && r.url().includes('/api/')) writes.push(`${r.method()} ${new URL(r.url()).pathname}`); });
  return writes;
}

/** Remove on a toolbar (lone pick or the selection bar): the question with Remove · Cancel, then Remove; waits for Output's line. */
async function removeVia(page: Page, bar: Locator, question: string, line: string) {
  await expect(labels(bar).last(), 'Remove ends the list').toHaveText('Remove');
  await labels(bar).filter({ hasText: /^Remove$/ }).click();
  await expect(bar.locator('.confirm-text, .selbar-ask')).toHaveText(question);
  await expect(labels(bar)).toHaveText(['Remove', 'Cancel']);
  await labels(bar).filter({ hasText: /^Remove$/ }).click();
  await expect(outLine(page, line)).toBeVisible();
}

test('34 · Remove of each kind deletes it in BaseAPI at once, no ghost; Cancel changes nothing; an unsaved rename stays and still pushes', async ({ page }) => {
  const id = await seed(SEED);
  await openAt(page, { x: 0, y: 0 }, 0.6);
  await expect(wfNode(page, id.W2!).locator('.tri-st[data-status="stopped"]'), 'the live hub has answered').toBeVisible();
  await expect(wfNode(page, id.W!).locator('.tri-st[data-status="stopped"]')).toBeVisible();
  const ghosts0 = await ghosts(page).count();

  // an unsaved rename of W, kept through every Remove
  await selectWorkflowAlone(page, id.W!);
  await field(page, 'Name').fill('e2e-rm-wf-renamed');
  await clickEmptyBoard(page);
  await expect(saveButton(page)).toHaveAccessibleName('Push · 1');
  const writes = watchWrites(page);

  // Cancel: the buttons come back, nothing is written
  await pickEdge(page, wireEdge(page, id.S2!, id.S3!));
  await expect(labels(toolbar(page, 'wire'))).toHaveText(['Delete', 'Remove']);
  await toolbar(page, 'wire').getByRole('button', { name: 'Remove' }).click();
  await expect(toolbar(page, 'wire').locator('.confirm-text')).toHaveText('Remove the wire e2e-rm-s2 → e2e-rm-s3 from BaseAPI now? This cannot be undone.');
  await toolbar(page, 'wire').getByRole('button', { name: 'Cancel' }).click();
  await expect(labels(toolbar(page, 'wire'))).toHaveText(['Delete', 'Remove']);
  await expect(wireEdge(page, id.S2!, id.S3!)).toHaveCount(1);
  expect(writes, 'Cancel writes nothing').toEqual([]);
  expect((await row('steps', id.S2!)).nextStepIds).toEqual([id.S3]);

  // a wire
  await removeVia(page, toolbar(page, 'wire'), 'Remove the wire e2e-rm-s2 → e2e-rm-s3 from BaseAPI now? This cannot be undone.',
    'Removed the wire e2e-rm-s2 → e2e-rm-s3 from BaseAPI');
  await expect(wireEdge(page, id.S2!, id.S3!)).toHaveCount(0);
  expect((await row('steps', id.S2!)).nextStepIds).toEqual([]);
  await expect(saveButton(page), 'the rename is still the one change').toHaveAccessibleName('Push · 1');

  // an entry arrow (W keeps S1's)
  await clickEmptyBoard(page);
  await pickEdge(page, entryEdge(page, id.W!, id.S2!));
  await removeVia(page, toolbar(page, 'entry'), 'Remove the entry arrow e2e-rm-wf → e2e-rm-s2 from BaseAPI now? This cannot be undone.',
    'Removed the entry arrow e2e-rm-wf → e2e-rm-s2 from BaseAPI');
  await expect(entryEdge(page, id.W!, id.S2!)).toHaveCount(0);
  expect((await row('workflows', id.W!)).entryStepIds).toEqual([id.S1]);
  await expect(saveButton(page)).toHaveAccessibleName('Push · 1');

  // a cache line: the cache stays
  await clickEmptyBoard(page);
  await pickEdge(page, cacheEdge(page, id.W!, id.C!));
  await removeVia(page, toolbar(page, 'cacheLink'), 'Remove the cache line e2e-rm-wf ⇢ e2e-rm-cache from BaseAPI now? This cannot be undone.',
    'Removed the cache line e2e-rm-wf ⇢ e2e-rm-cache from BaseAPI');
  await expect(cacheEdge(page, id.W!, id.C!)).toHaveCount(0);
  expect((await row('workflows', id.W!)).cacheIds).toEqual([id.C3]);
  expect(await status('caches', id.C!)).toBe(200);
  await expect(caNode(page, id.C!)).toHaveCount(1);

  // a cache, with its line
  await clickEmptyBoard(page);
  await pickCache(page, id.C3!);
  await expect(labels(toolbar(page, 'cache'))).toHaveText(['Copy', 'Delete', 'Remove']);
  await removeVia(page, toolbar(page, 'cache'), 'Remove cache e2e-rm-cache-3 from BaseAPI now? Its cache line goes too. This cannot be undone.',
    'Removed cache e2e-rm-cache-3 from BaseAPI, with its cache line');
  await expect(caNode(page, id.C3!)).toHaveCount(0);
  expect(await status('caches', id.C3!)).toBe(404);
  expect((await row('workflows', id.W!)).cacheIds).toEqual([]);

  // a step, with its wire in
  await clickEmptyBoard(page);
  await pickStep(page, id.S4!);
  await expect(labels(toolbar(page, 'step'))).toHaveText(['Copy', 'Delete', 'Remove']);
  await removeVia(page, toolbar(page, 'step'), 'Remove step e2e-rm-s4 from BaseAPI now? Its wire goes too. This cannot be undone.',
    'Removed step e2e-rm-s4 from BaseAPI, with its wire');
  await expect(stNode(page, id.S4!)).toHaveCount(0);
  expect(await status('steps', id.S4!)).toBe(404);
  expect((await row('steps', id.S1!)).nextStepIds).toEqual([id.S2]);

  // a stopped workflow, with the payload only it links; its entry step stays
  await selectWorkflowAlone(page, id.W2!);
  await expect(labels(toolbar(page, 'workflow'))).toHaveText(['▶ Start', 'Copy', 'Delete', 'Remove']);
  await expect(toolbar(page, 'workflow').getByRole('button', { name: 'Remove' })).toBeEnabled();
  await removeVia(page, toolbar(page, 'workflow'), 'Remove workflow e2e-rm-wf-2 from BaseAPI now? Its payload goes too. This cannot be undone.',
    'Removed workflow e2e-rm-wf-2 from BaseAPI, with its payload');
  await expect(wfNode(page, id.W2!)).toHaveCount(0);
  expect(await status('workflows', id.W2!)).toBe(404);
  expect(await status('assignments', id.P2!)).toBe(404);
  await expect(stNode(page, id.S5!)).toHaveCount(1);

  // no ghost for any of it, and only applies (and diagram publishes) were written
  await expect(ghosts(page), 'Remove leaves no ghost').toHaveCount(ghosts0);
  expect(writes.filter((w) => !/\/model\/apply$|\/diagram/.test(w)), 'only applies and diagrams').toEqual([]);
  await expect(saveButton(page)).toHaveAccessibleName('Push · 1');

  // Ctrl+Z does not bring a Remove back
  await clickEmptyBoard(page);
  await page.keyboard.press('Control+z');
  await expect(wfNode(page, id.W!).locator('.tri-nm'), 'undo takes back the rename only').toHaveText('e2e-rm-wf');
  await expect(wfNode(page, id.W2!)).toHaveCount(0);
  await expect(stNode(page, id.S4!)).toHaveCount(0);
  await page.keyboard.press('Control+y');
  await expect(wfNode(page, id.W!).locator('.tri-nm')).toHaveText('e2e-rm-wf-renamed');

  // the rename pushes: W's stamp was refreshed after each Remove that updated it
  expect((await save(page)).applied, 'the Push after the Removes is not stale').toBe(true);
  await expect(saveButton(page)).toHaveAccessibleName('Push');
  const w = await row('workflows', id.W!);
  expect(w.name).toBe('e2e-rm-wf-renamed');
  expect(w.entryStepIds).toEqual([id.S1]);
  expect(w.cacheIds).toEqual([]);
});

test('34 · two picks: the bar asks once and removes both; a step never pushed has a greyed Remove; a ghost is Restore · Dismiss', async ({ page }) => {
  const id = await seed(SEED);
  await openAt(page, { x: 0, y: 0 }, 0.6);
  await expect(wfNode(page, id.W!).locator('.tri-st[data-status="stopped"]'), 'the live hub has answered').toBeVisible();

  // the selection bar: Cancel, then Remove
  await clickEmptyBoard(page);
  await pickStep(page, id.A!);
  await pickStep(page, id.B!, true);
  await expect(labels(selbar(page))).toHaveText(['Copy', 'Delete', 'Remove']);
  await selbar(page).getByRole('button', { name: 'Remove' }).click();
  const question = 'Remove these 2 items from BaseAPI now (step e2e-rm-lone-a, step e2e-rm-lone-b)? What goes with them goes too. This cannot be undone.';
  await expect(selbar(page).locator('.selbar-ask')).toHaveText(question);
  await selbar(page).getByRole('button', { name: 'Cancel' }).click();
  await expect(labels(selbar(page))).toHaveText(['Copy', 'Delete', 'Remove']);
  expect(await status('steps', id.A!)).toBe(200);
  await removeVia(page, selbar(page), question, 'Removed step e2e-rm-lone-a, step e2e-rm-lone-b from BaseAPI');
  for (const k of ['A', 'B']) {
    await expect(stNode(page, id[k]!)).toHaveCount(0);
    expect(await status('steps', id[k]!)).toBe(404);
  }
  await expect(ghosts(page)).toHaveCount(0);
  await expect(saveButton(page), 'nothing left unsaved').toHaveAccessibleName('Push');

  // a step dropped from the toolbox: BaseAPI does not hold it, so Remove is there but greyed [user, 2026-12-24]
  const made = await newStep(page, PROC_B, { x: 1000, y: 760 }, 'e2e-rm-new');
  await clickEmptyBoard(page);
  await pickStep(page, made);
  await expect(labels(toolbar(page, 'step'))).toHaveText(['Copy', 'Delete', 'Remove']);
  await expect(toolbar(page, 'step').getByRole('button', { name: 'Remove' })).toBeDisabled();
  await expect(toolbar(page, 'step').getByRole('button', { name: 'Remove' })).toHaveAttribute('title', 'Not saved yet');

  // a deleted step's ghost: Restore · Dismiss, no Remove
  await clickEmptyBoard(page);
  await pickStep(page, id.S3!);
  await toolbar(page, 'step').getByRole('button', { name: 'Delete', exact: true }).click();
  await clickEmptyBoard(page);
  await ghost(page, 'e2e-rm-s3').locator('.sn').click();
  await expect(labels(toolbar(page, 'ghost'))).toHaveText(['Restore', 'Dismiss']);
});

test('34 · Schemas mode: an orphan schema card has Delete · Remove; Remove deletes it in BaseAPI', async ({ page }) => {
  const id = await seed(SEED);
  await openAt(page);
  await showSchemas(page, true);
  // turning the mode on places the stack's unplaced cards: saved first (location only), so the test starts clean
  if (await saveButton(page).isEnabled()) expect((await save(page)).applied).toBe(true);
  await expect(scNode(page, id.O1!)).toBeVisible();

  await clickEmptyBoard(page);
  await scNode(page, id.O1!).locator('.card-nm').click();
  await expect(labels(schemaToolbar(page))).toHaveText(['Delete', 'Remove']);
  await removeVia(page, schemaToolbar(page), 'Remove schema e2e-rm-orph-1 from BaseAPI now? This cannot be undone.',
    'Removed schema e2e-rm-orph-1 from BaseAPI');
  await expect(scNode(page, id.O1!)).toHaveCount(0);
  expect(await status('schemas', id.O1!)).toBe(404);
  await expect(ghosts(page)).toHaveCount(0);
  await expect(saveButton(page)).toHaveAccessibleName('Push');
});

test('34 · Layers and Show ▾ close on a press outside: the board, the Inspector, the Output', async ({ page }) => {
  await seed(SEED);
  await openAt(page, { x: 0, y: 0 }, 0.6);
  const outside: [string, () => Promise<void>][] = [
    ['the board', () => clickEmptyBoard(page)],
    ['the Inspector', () => inspector(page).click({ position: { x: 20, y: 60 } })],
    ['the Output', () => out(page).click({ position: { x: 20, y: 60 } })],
  ];
  for (const [where, press] of outside) {
    await layersButton(page).click();
    await expect(layersPop(page)).toBeVisible();
    await press();
    await expect(layersPop(page), `Layers closes on ${where}`).toHaveCount(0);

    await openShow(page);
    await press();
    await expect(showPop(page), `Show ▾ closes on ${where}`).toHaveCount(0);
  }
  await closeShow(page);
});
