import type { Page } from '@playwright/test';
import { test, expect } from '../fixtures';
import {
  entryEdge, field, ghost, inspector, openAt, outLine, pickStep, save, saveButton, selectWorkflowAlone, stNode, toolbar, waitLoaded, wfNode,
  wireEdge,
} from '../helpers';
import { seed, type Seeded } from '../seed';
import {
  closeShow, openShow, orphanBadge, setShown, showButton, showGroup, showPop, showRow, storedShown,
} from '../showMenu';
import { apply, getJson, type Row } from '../stack';
import { staleHub } from './fakeHub';

// Regression 26 (user, 2026-12-03): "need to add dropdown multi select for workflow components visibility, it will be over
// loaded when it get to production. the schemas visibility also need to consistent with the approach"; "ghosts not on dropdown ·
// align the chat · pull operation update the dropdown too · dropdown last state saved on localstorage". The Show ▾ menu in the
// top bar, ticked and unticked by hand on the real stack, checked on the board. Spec:
// docs/superpowers/specs/2026-12-03-acto-board-visibility-design.md. The chat's set_shown is not asked here (the real model costs
// tokens): its unit tests cover it. Where the hub has to say a workflow runs, it is the fake one (fakeHub.ts): nothing here starts
// or stops a workflow.

const P = 'e2e-sv26';
const N = { w1: `${P}-w1`, w2: `${P}-w2`, a: `${P}-a`, b: `${P}-b`, sh: `${P}-shared`, in: `${P}-in`, orph: `${P}-orph` };

/**
 * e2e-sv26-w1 → a → shared, e2e-sv26-w2 → b → shared (b's payload linked by w2); every step on e2e-sv26-proc, whose Input is the
 * schema e2e-sv26-in (wired); e2e-sv26-orph is an orphan schema. Region units (seed.ts).
 */
const seedTwo = () => seed({
  schemas: [
    { key: 'in', name: N.in, definition: '{"type":"object"}', at: { x: 300, y: 460 } },
    { key: 'orph', name: N.orph, at: { x: 640, y: 460 } },
  ],
  processors: [{ key: 'proc', name: `${P}-proc`, sourceHash: 'e2e26'.padEnd(64, 'd'), input: 'in' }],
  steps: [
    { key: 'a', name: N.a, at: { x: 300, y: 60 }, processor: 'proc', next: ['sh'] },
    { key: 'b', name: N.b, at: { x: 300, y: 300 }, processor: 'proc', next: ['sh'] },
    { key: 'sh', name: N.sh, at: { x: 640, y: 180 }, processor: 'proc' },
  ],
  payloads: [{ key: 'pb', step: 'b', payload: '{}' }],
  workflows: [
    { key: 'w1', name: N.w1, at: { x: 40, y: 60 }, entry: ['a'] },
    { key: 'w2', name: N.w2, at: { x: 40, y: 300 }, entry: ['b'], payloads: ['pb'] },
  ],
});

/** The Show button's shown/total count, drawn only while a workflow is hidden; the board chip is gone [user, 2026-12-14]. */
const shownCount = (page: Page) => page.locator('button.show-menu .show-n[title="workflows shown"]');
const scNode = (page: Page, id: string) => page.locator(`.react-flow__node-schema:not(.ghost)[data-id="sc:${id}"]`);
const pullButton = (page: Page) => page.getByRole('button', { name: 'Pull', exact: true });

/** Presses Pull and waits for the whole pull (the button is disabled until the merge and the dry run are done). */
async function pull(page: Page) {
  const read = page.waitForResponse((r) => r.request().method() === 'GET' && new URL(r.url()).pathname === '/api/v1/processors/liveness');
  await pullButton(page).click();
  await read;
  await expect(pullButton(page)).toBeEnabled({ timeout: 30_000 });
}

/** How many workflow triangles the board draws while every row is ticked (no count shows then). */
async function allCount(page: Page): Promise<number> {
  await expect(shownCount(page)).toHaveCount(0);
  return page.locator('.react-flow__node-workflow:not(.ghost)').count();
}

/** The board with w1, w2 and their steps all drawn. */
async function expectAllShown(page: Page, id: Seeded) {
  for (const w of [id.w1!, id.w2!]) await expect(wfNode(page, w)).toHaveCount(1);
  for (const s of [id.a!, id.b!, id.sh!]) await expect(stNode(page, s)).toHaveCount(1);
}
/** w2 hidden: its triangle, its arrow, its own step b and b's wire gone; w1, a and the shared step stay. */
async function expectW2Hidden(page: Page, id: Seeded) {
  await expect(wfNode(page, id.w2!)).toHaveCount(0);
  await expect(stNode(page, id.b!)).toHaveCount(0);
  await expect(entryEdge(page, id.w2!, id.b!)).toHaveCount(0);
  await expect(wireEdge(page, id.b!, id.sh!)).toHaveCount(0);
  await expect(wfNode(page, id.w1!)).toHaveCount(1);
  await expect(stNode(page, id.a!)).toHaveCount(1);
  await expect(stNode(page, id.sh!), 'the shared step shows while w1 does').toHaveCount(1);
  await expect(entryEdge(page, id.w1!, id.a!)).toHaveCount(1);
  await expect(wireEdge(page, id.a!, id.sh!)).toHaveCount(1);
}

test('1 · hide w2 in the menu: its triangle and only-its steps leave the board; the shared step and w1 stay; chip says shown', async ({ page }) => {
  const id = await seedTwo();
  await openAt(page);
  await expectAllShown(page, id);
  const n = await allCount(page);
  await expect(showButton(page)).not.toHaveClass(/\bon\b/);

  await openShow(page);
  await expect(showPop(page).getByPlaceholder('Find a workflow, cache or schema')).toBeFocused();
  await expect(showRow(page, N.w2)).toBeChecked();
  await showRow(page, N.w2).click();
  await expect(showRow(page, N.w2)).not.toBeChecked();
  await expectW2Hidden(page, id);
  await closeShow(page);
  await expect(showButton(page), 'Esc gives the focus back to the button').toBeFocused();

  await expect(shownCount(page)).toHaveText(`${n - 1}/${n}`);
  await expect(showButton(page)).toHaveClass(/\bon\b/);
  await expect(showButton(page).locator('.show-n[title="workflows shown"]')).toHaveText(`${n - 1}/${n}`);
  expect((await storedShown(page))?.hiddenWorkflows).toEqual([id.w2!]);

  // the search scopes a group tick: typing the name and ticking Stopped shows w2 again, nothing else changes
  await openShow(page);
  await showPop(page).getByPlaceholder('Find a workflow, cache or schema').fill(N.w2);
  await expect(showRow(page, N.w1), 'filtered out').toHaveCount(0);
  await showGroup(page, 'Stopped').getByRole('checkbox', { name: 'Stopped', exact: true }).click();
  await expect(showRow(page, N.w2)).toBeChecked();
  await closeShow(page);
  await expectAllShown(page, id);
  await expect(shownCount(page)).toHaveCount(0);
});

test('2 · reload keeps the ticks (acto.shown)', async ({ page }) => {
  const id = await seedTwo();
  await openAt(page);
  await setShown(page, N.w2, false);
  await expectW2Hidden(page, id);

  await page.reload();
  await waitLoaded(page);
  await expectW2Hidden(page, id);
  expect((await storedShown(page))?.hiddenWorkflows).toEqual([id.w2!]);
  await openShow(page);
  await expect(showRow(page, N.w2)).not.toBeChecked();
  await expect(showRow(page, N.w1)).toBeChecked();
  await expect(showPop(page).getByPlaceholder('Find a workflow, cache or schema'), 'the search is not kept').toHaveValue('');
  await closeShow(page);
});

test('3 · Pull: a workflow seeded through the API meanwhile arrives shown; one deleted meanwhile loses its row', async ({ page }) => {
  const id = await seedTwo();
  await openAt(page);
  const n = await allCount(page);
  await setShown(page, N.w2, false);
  await expect(shownCount(page)).toHaveText(`${n - 1}/${n}`);

  // meanwhile, elsewhere: w3 made, w2 deleted
  const w3 = (await seed({
    steps: [{ key: 'c', name: `${P}-c`, at: { x: 300, y: 600 }, processor: 'archive-expander' }],
    workflows: [{ key: 'w3', name: `${P}-w3`, at: { x: 40, y: 600 }, entry: ['c'] }],
  })).w3!;
  await apply([{ op: 'delete', table: 'workflows', id: id.w2! }]);
  expect((await getJson<Row[]>('/workflows')).some((w) => w.id === id.w2), 'w2 is gone from BaseAPI').toBe(false);

  await pull(page);
  await expect(wfNode(page, w3), 'the new workflow arrives shown').toHaveCount(1);
  await openShow(page);
  await expect(showRow(page, `${P}-w3`)).toBeChecked();
  await expect(showRow(page, N.w2), 'the deleted workflow has no row').toHaveCount(0);
  await closeShow(page);
  expect((await storedShown(page))?.hiddenWorkflows, 'its saved tick goes with it').toEqual([]);
  await expect(shownCount(page), 'one gone, one new, nothing hidden').toHaveCount(0);
  // b now belongs to no workflow: shown with No workflow
  await expect(stNode(page, id.b!)).toHaveCount(1);
});

test('4 · fake hub reports w1 running → w1 is in Running; Pull reads it stopped → it moves to Stopped; its tick unchanged both ways', async ({ page }) => {
  const id = await seedTwo();
  // the hub says w1 runs (it does not: nothing here starts a workflow); a Pull then reads the actual state, stopped
  await staleHub(page, { sequence: 1, known: true, runningWorkflowIds: [id.w1!], processors: [] });
  await openAt(page);
  await expect(wfNode(page, id.w1!).locator('.tri-st')).toHaveAttribute('data-status', 'running');

  await openShow(page);
  await expect(showGroup(page, 'Running').getByRole('checkbox', { name: N.w1, exact: true })).toBeChecked();
  await expect(showGroup(page, 'Running').locator('.show-it', { hasText: N.w1 }).locator('.dotrun')).toHaveCount(1);
  await expect(showGroup(page, 'Stopped').getByRole('checkbox', { name: N.w2, exact: true })).toBeChecked();
  // unticked while running: it stays in Running
  await showRow(page, N.w1).click();
  await expect(showGroup(page, 'Running').getByRole('checkbox', { name: N.w1, exact: true })).not.toBeChecked();
  await closeShow(page);
  await expect(wfNode(page, id.w1!)).toHaveCount(0);

  // Pull reads the actual state: w1 is stopped, so it moves to Stopped, still unticked
  await pull(page);
  await openShow(page);
  await expect(showGroup(page, 'Running').getByRole('checkbox', { name: N.w1, exact: true })).toHaveCount(0);
  await expect(showGroup(page, 'Stopped').getByRole('checkbox', { name: N.w1, exact: true })).not.toBeChecked();
  await closeShow(page);
  await expect(wfNode(page, id.w1!)).toHaveCount(0);
  expect((await storedShown(page))?.hiddenWorkflows).toEqual([id.w1!]);
});

test('5 · a ghost of a step in a hidden workflow follows it; deleting w2 (ghost workflow) shows it', async ({ page }) => {
  const id = await seedTwo();
  await openAt(page);
  await pickStep(page, id.b!);
  await toolbar(page, 'step').getByRole('button', { name: 'Delete', exact: true }).click();
  await expect(stNode(page, id.b!)).toHaveCount(0);
  const g = ghost(page, N.b);
  await expect(g).toHaveCount(1);

  // ghosts have no row; b's ghost follows w2, whose payload it held
  await openShow(page);
  await expect(showRow(page, N.b)).toHaveCount(0);
  await showRow(page, N.w2).click();
  await closeShow(page);
  await expect(g, 'hidden with w2').toHaveCount(0);
  await setShown(page, N.w2, true);
  await expect(g, 'back with w2').toHaveCount(1);

  // w2 deleted: a ghost workflow is always shown, and so is b's ghost with it; w2 has no row any more
  await selectWorkflowAlone(page, id.w2!);
  await toolbar(page, 'workflow').getByRole('button', { name: 'Delete', exact: true }).click();
  await expect(wfNode(page, id.w2!)).toHaveCount(0);
  await expect(ghost(page, N.w2)).toHaveCount(1);
  await expect(g).toHaveCount(1);
  await openShow(page);
  await expect(showRow(page, N.w2)).toHaveCount(0);
  await showPop(page).getByRole('button', { name: 'No workflows', exact: true }).click();
  await closeShow(page);
  await expect(wfNode(page, id.w1!), 'None hides every workflow').toHaveCount(0);
  await expect(ghost(page, N.w2), 'a ghost workflow stays shown').toHaveCount(1);
  await expect(g, 'and the ghost that follows it').toHaveCount(1);
});

test('6 · Push sends a change made in w2 before it was hidden', async ({ page }) => {
  const id = await seedTwo();
  await openAt(page);
  await pickStep(page, id.b!);
  await field(page, 'Name').fill(`${N.b}-renamed`);
  await page.locator('.react-flow__pane').click({ position: { x: 20, y: 20 } });
  await expect(saveButton(page)).toHaveAccessibleName('Push · 1');

  await setShown(page, N.w2, false);
  await expect(stNode(page, id.b!)).toHaveCount(0);
  await expect(saveButton(page), 'the hidden change is still to push').toHaveAccessibleName('Push · 1');
  expect((await save(page)).applied).toBe(true);
  await expect(outLine(page, /^Pushed \d+ changes?$/)).toHaveCount(1);
  expect((await getJson<Row>(`/steps/${id.b!}`)).name, 'BaseAPI has the change').toBe(`${N.b}-renamed`);
  await expect(saveButton(page)).toHaveAccessibleName('Push');
  await expect(stNode(page, id.b!), 'still hidden after the push').toHaveCount(0);
});

test('7 · Schemas: Orphan group shows the e2e orphan card; None hides it; the red count stays', async ({ page }) => {
  const id = await seedTwo();
  await openAt(page);
  await expect(orphanBadge(page)).toBeVisible();
  const orphans = Number(await orphanBadge(page).innerText());
  expect(orphans, 'the e2e orphan counts').toBeGreaterThanOrEqual(1);
  await expect(scNode(page, id.orph!)).toHaveCount(0);

  await openShow(page);
  await expect(showPop(page).locator('.show-sec', { hasText: 'Schemas' }).locator('.cnt')).toHaveText('off');
  await expect(showGroup(page, 'Orphan').getByRole('checkbox', { name: `${N.orph} 1.0.0`, exact: true })).not.toBeChecked();
  await expect(showGroup(page, 'Wired').getByRole('checkbox', { name: `${N.in} 1.0.0`, exact: true })).toHaveCount(1);
  await showGroup(page, 'Orphan').getByRole('checkbox', { name: 'Orphan', exact: true }).click();
  await expect(showRow(page, `${N.orph} 1.0.0`)).toBeChecked();
  await expect(showRow(page, `${N.in} 1.0.0`), 'only the Orphan group').not.toBeChecked();
  await closeShow(page);
  await expect(scNode(page, id.orph!)).toHaveCount(1);
  await expect(scNode(page, id.in!), 'the wired schema is not ticked').toHaveCount(0);

  await openShow(page);
  await showPop(page).getByRole('button', { name: 'No schemas', exact: true }).click();
  await expect(showPop(page).locator('.show-sec', { hasText: 'Schemas' }).locator('.cnt')).toHaveText('off');
  await closeShow(page);
  await expect(page.locator('.react-flow__node-schema, .react-flow__node-processor')).toHaveCount(0);
  await expect(orphanBadge(page), 'the red count stays with every schema off').toHaveText(String(orphans));
});

test('7b · Schemas: with the whole Orphan group ticked in the menu, an orphan that arrives by Pull starts ticked (rule 7)', async ({ page }) => {
  await seedTwo();
  await openAt(page);
  await openShow(page);
  await showGroup(page, 'Orphan').getByRole('checkbox', { name: 'Orphan', exact: true }).click();
  await expect(showRow(page, `${N.orph} 1.0.0`)).toBeChecked();
  await closeShow(page);

  const late = (await seed({ schemas: [{ key: 'o', name: `${P}-orph-late`, at: { x: 900, y: 460 } }] })).o!;
  await pull(page);
  await openShow(page);
  await expect(showRow(page, `${P}-orph-late 1.0.0`), 'the late orphan starts ticked').toBeChecked();
  await closeShow(page);
  await expect(scNode(page, late)).toHaveCount(1);
  expect((await storedShown(page))?.schemaGroupsAll).toEqual(['orphan']);
});

test('8 · an Inspector chip on a hidden step shows its workflow', async ({ page }) => {
  const id = await seedTwo();
  // opened with w2 hidden and the wired schema ticked (as a reload would): ticking it would frame the whole board
  await page.addInitScript((s) => {
    try { if (!sessionStorage.getItem('e2e.shown')) { localStorage.setItem('acto.shown', JSON.stringify(s)); sessionStorage.setItem('e2e.shown', '1'); } } catch { /* no storage */ }
  }, { hiddenWorkflows: [id.w2!], shownSchemas: [id.in!], schemaGroupsAll: [] });
  await openAt(page, { x: 0, y: 0 }, 0.8);
  await expectW2Hidden(page, id);
  await expect(scNode(page, id.in!), 'wired, and a step using it is shown').toHaveCount(1);

  await scNode(page, id.in!).locator('.card-nm').click();
  const chipB = inspector(page).getByRole('button', { name: `Open step ${N.b}`, exact: true });
  await expect(chipB, 'the schema lists every step using it, shown or not').toBeVisible();
  await chipB.click();
  await expect(wfNode(page, id.w2!), 'the jump shows its workflow').toHaveCount(1);
  await expect(stNode(page, id.b!).locator('.node.sel')).toHaveCount(1);
  expect((await storedShown(page))?.hiddenWorkflows).toEqual([]);
  await openShow(page);
  await expect(showRow(page, N.w2)).toBeChecked();
  await closeShow(page);
  await expect(shownCount(page)).toHaveCount(0);
});
