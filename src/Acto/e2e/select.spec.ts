import type { Locator, Page } from '@playwright/test';
import { test, expect } from './fixtures';
import {
  allWorkflows, caNode, cacheEdge, clickEmptyBoard, entryEdge, field, inspector, openAt, payloadOf, pickCache, pickEdge, pickStep, pickWorkflow, pretty, selbar,
  stNode, tabLabels, toolbar, wfNode, wireEdge, childLabels, selectWorkflowAlone,
} from './helpers';
import { seed } from './seed';

// Plan 6 (inspector-tabs spec §4): nothing fades for "not selected". A selected triangle carries its hue (pink first, then purple), and every
// step in its stream holding its assignment shows a key chip "◆ N keys" in that hue; Ctrl+click adds a second triangle with its own hue. A
// step shows Step · Processor, with one child tab under Step per selected workflow whose stream holds it. Steps, caches and wires
// multi-select with Ctrl; a plain click on something selected unselects it [user, 2026-11-18].

const SEED = {
  steps: [
    { key: 's1', name: 'e2e-sel-shared', at: { x: 260, y: 100 }, next: ['s2'] },
    { key: 's2', name: 'e2e-sel-onlya', at: { x: 560, y: 100 } },
    { key: 's3', name: 'e2e-sel-orphan', at: { x: 560, y: 300 } },
  ],
  caches: [{ key: 'c1', name: 'e2e-sel-cache', at: { x: 40, y: 380 } }],
  payloads: [
    { key: 'pa', step: 's1', payload: '{"from":"a","n":1}' },
    { key: 'pb', step: 's1', payload: '{"only":"b"}' },
  ],
  workflows: [
    { key: 'wa', name: 'e2e-sel-a', at: { x: 0, y: 40 }, entry: ['s1'], caches: ['c1'], payloads: ['pa'] },
    { key: 'wb', name: 'e2e-sel-b', at: { x: 0, y: 220 }, entry: ['s1'], payloads: ['pb'] },
  ],
} as const;

/** SEED with a third workflow C entering the shared step, with its own payload there. */
const SEED_C = {
  ...SEED,
  payloads: [...SEED.payloads, { key: 'pc', step: 's1', payload: '{"from":"c"}' }],
  workflows: [...SEED.workflows, { key: 'wc', name: 'e2e-sel-c', at: { x: 0, y: 520 }, entry: ['s1'], payloads: ['pc'] }],
} as const;

/** Every picked circle, whatever its workflow's hue [user, 2026-12-25]; the hues stay on the chips and entry arrows. */
const PICKED = 'rgb(37, 99, 235)';
const PINK = 'rgb(255, 0, 114)';
const PURPLE = 'rgb(124, 58, 237)';
const chips = (page: Page, step: string) => stNode(page, step).locator('.key-chip');
const borderOf = (l: Locator) => l.evaluate((e) => getComputedStyle(e).borderTopColor);
const strokeOf = (l: Locator) => l.evaluate((e) => getComputedStyle(e).stroke);
/** Nothing on the board is faded: no .dim anywhere and every real node at full opacity. */
async function nothingFaded(page: Page) {
  await expect(page.locator('.dim')).toHaveCount(0);
  const faded = await page.locator('.react-flow__node:not(.ghost)').evaluateAll((ns) => ns.filter((n) => Number(getComputedStyle(n).opacity) < 1).length);
  expect(faded, 'nodes drawn faded').toBe(0);
}

test('a picked triangle is blue; its key chips, in its hue, show on the steps holding its assignment, and nothing fades', async ({ page }) => {
  const id = await seed(SEED);
  await openAt(page);
  await nothingFaded(page);
  await expect(page.locator('.key-chip')).toHaveCount(0);

  await pickWorkflow(page, id.wa!);
  await expect(wfNode(page, id.wa!).locator('.tri')).toHaveClass(/\bsel\b/);
  expect(await strokeOf(wfNode(page, id.wa!).locator('.tri-body'))).toBe(PICKED);
  await expect(field(page, 'Name')).toHaveValue('e2e-sel-a');
  await expect(tabLabels(page)).toHaveText(['Workflow']);
  await expect(toolbar(page, 'workflow').getByRole('button')).toHaveText(['▶ Start', 'Copy', 'Delete', 'Remove']);
  // A's entry arrow carries the hue; B's does not
  await expect(entryEdge(page, id.wa!, id.s1!).locator('g.entry-edge')).toHaveClass(/\bon\b/);
  await expect(entryEdge(page, id.wb!, id.s1!).locator('g.entry-edge')).not.toHaveClass(/\bon\b/);
  // A's payload has two keys; the step after it holds none of A's, the orphan none
  await expect(chips(page, id.s1!)).toHaveCount(1);
  await expect(chips(page, id.s1!)).toHaveText('◆ 2 keys');
  expect(await borderOf(chips(page, id.s1!))).toBe(PINK);
  await expect(chips(page, id.s2!)).toHaveCount(0);
  await expect(chips(page, id.s3!)).toHaveCount(0);
  await nothingFaded(page);

  // Ctrl+click B: both selected, B purple; the shared step shows one chip per workflow
  await wfNode(page, id.wb!).locator('.tri-nm').click({ modifiers: ['Control'] });
  await expect(page.locator('.react-flow__node-workflow .tri.sel')).toHaveCount(2);
  expect(await strokeOf(wfNode(page, id.wb!).locator('.tri-body'))).toBe(PICKED);
  await expect(chips(page, id.s1!)).toHaveCount(2);
  // each chip names its workflow in full (R10), whole in its title
  await expect(chips(page, id.s1!).nth(0)).toHaveText('◆ 2 keys · e2e-sel-a');
  await expect(chips(page, id.s1!).nth(1)).toHaveText('◆ 1 key · e2e-sel-b');
  await expect(chips(page, id.s1!).nth(1)).toHaveAttribute('title', '◆ 1 key · e2e-sel-b · open this assignment');
  expect(await borderOf(chips(page, id.s1!).nth(1))).toBe(PURPLE);
  await nothingFaded(page);
  // Ctrl+click B again takes it out
  await wfNode(page, id.wb!).locator('.tri-nm').click({ modifiers: ['Control'] });
  await expect(page.locator('.react-flow__node-workflow .tri.sel')).toHaveCount(1);
  await expect(chips(page, id.s1!)).toHaveCount(1);

  // a plain click on B: B alone, pink now
  await pickWorkflow(page, id.wb!);
  await expect(page.locator('.react-flow__node-workflow .tri.sel')).toHaveCount(1);
  await expect(chips(page, id.s1!)).toHaveText('◆ 1 key');
  expect(await borderOf(chips(page, id.s1!))).toBe(PINK);

  // empty board clears it all
  await clickEmptyBoard(page);
  await expect(page.locator('.key-chip')).toHaveCount(0);
  await expect(page.locator('.react-flow__node-workflow .tri.sel')).toHaveCount(0);
  await expect(inspector(page)).toContainText('Select a workflow, step or wire');
});

test('a step alone shows Step and Processor; a triangle with the step shows that workflow\'s assignment under Step; an entry arrow or cache line is picked alone', async ({ page }) => {
  const id = await seed(SEED);
  await openAt(page);

  // no triangle: Step and Processor only, the users on the kind line
  await pickStep(page, id.s1!);
  await expect(tabLabels(page)).toHaveText(['Step', 'Processor']);
  await expect(childLabels(page, 'Step')).toHaveCount(0);
  await expect(field(page, 'Name')).toHaveValue('e2e-sel-shared');
  await expect(inspector(page).locator('.kind')).toHaveText(/^step · shared by /);
  await expect(inspector(page).locator('.kind')).toContainText('e2e-sel-a');
  await expect(inspector(page).locator('.kind')).toContainText('e2e-sel-b');

  // a click on a triangle keeps the step: A's assignment under Step; a click on B replaces A: B's
  await pickWorkflow(page, id.wa!);
  await expect(stNode(page, id.s1!).locator('.node')).toHaveClass(/\bsel\b/); // the step stays selected
  await expect(tabLabels(page)).toHaveText(['Step', 'Processor']);
  await expect(childLabels(page, 'Step')).toHaveText(['e2e-sel-a']);
  await expect(await payloadOf(page, 'e2e-sel-a')).toHaveValue(pretty('{"from":"a","n":1}'));
  await pickWorkflow(page, id.wb!);
  await expect(allWorkflows(page).locator('.tri.sel')).toHaveCount(1);
  await expect(childLabels(page, 'Step')).toHaveText(['e2e-sel-b']);
  await expect(await payloadOf(page, 'e2e-sel-b')).toHaveValue(pretty('{"only":"b"}'));

  // a step the selected triangle does not reach: the list [user, 2026-11-19]
  await pickStep(page, id.s3!);
  await expect(tabLabels(page)).toHaveCount(0);
  await expect(inspector(page).locator('.in-picks li')).toHaveText(['e2e-sel-b', 'e2e-sel-orphan']);

  // an entry arrow or a cache line is selected alone: no triangle, no step
  await pickEdge(page, entryEdge(page, id.wb!, id.s1!));
  await expect(toolbar(page, 'entry').getByRole('button')).toHaveText(['Delete', 'Remove']);
  await expect(allWorkflows(page).locator('.tri.sel')).toHaveCount(0);
  await expect(page.locator('.react-flow__node-step .node.sel')).toHaveCount(0);
  await expect(tabLabels(page)).toHaveText(['Link']);
  await pickEdge(page, cacheEdge(page, id.wa!, id.c1!));
  await expect(toolbar(page, 'cacheLink').getByRole('button')).toHaveText(['Delete', 'Remove']);
  await expect(allWorkflows(page).locator('.tri.sel')).toHaveCount(0);
});

// [user, 2026-11-18] rule 1 and rule 2 on the user's own sequence
test('the user\'s sequence: A; Ctrl B; Ctrl step; click B (off); click C (replaces A); then two steps and a triangle; a cache then a step', async ({ page }) => {
  const id = await seed(SEED_C);
  await openAt(page);
  const sel = allWorkflows(page).locator('.tri.sel');
  const list = inspector(page).locator('.in-picks li');

  await pickWorkflow(page, id.wa!); // click A → A's form
  await expect(tabLabels(page)).toHaveText(['Workflow']);
  await expect(field(page, 'Name')).toHaveValue('e2e-sel-a');
  await wfNode(page, id.wb!).locator('.tri-nm').click({ modifiers: ['Control'] }); // Ctrl+click B → the list
  await expect(list).toHaveText(['e2e-sel-a', 'e2e-sel-b']);
  await pickStep(page, id.s1!, true); // Ctrl+click the step both reach → the step with A's and B's assignments [user, 2026-11-19]
  await expect(tabLabels(page)).toHaveText(['Step', 'Processor']);
  await expect(childLabels(page, 'Step')).toHaveText(['e2e-sel-a', 'e2e-sel-b']);
  await pickWorkflow(page, id.wb!); // click B, selected → B leaves: the step with A's assignment
  await expect(sel).toHaveCount(1);
  await expect(tabLabels(page)).toHaveText(['Step', 'Processor']);
  await expect(childLabels(page, 'Step')).toHaveText(['e2e-sel-a']);
  await expect(field(page, 'Name')).toHaveValue('e2e-sel-shared');
  await pickWorkflow(page, id.wc!); // click C → C replaces A, the step stays: the step with C's assignment
  await expect(sel).toHaveCount(1);
  await expect(wfNode(page, id.wc!).locator('.tri')).toHaveClass(/\bsel\b/);
  await expect(stNode(page, id.s1!).locator('.node')).toHaveClass(/\bsel\b/);
  await expect(childLabels(page, 'Step')).toHaveText(['e2e-sel-c']);
  await expect(await payloadOf(page, 'e2e-sel-c')).toHaveValue(pretty('{"from":"c"}'));

  // two steps, then a click on a triangle: the list of all three
  await clickEmptyBoard(page);
  await pickStep(page, id.s1!);
  await pickStep(page, id.s2!, true);
  await pickWorkflow(page, id.wa!);
  await expect(list).toHaveText(['e2e-sel-shared', 'e2e-sel-onlya', 'e2e-sel-a']);
  await expect(tabLabels(page)).toHaveCount(0);

  // a cache, then a click on a step: the cache is dropped, the step alone
  await clickEmptyBoard(page);
  await pickCache(page, id.c1!);
  await expect(tabLabels(page)).toHaveText(['Cache']);
  await pickStep(page, id.s1!);
  await expect(caNode(page, id.c1!).locator('.cache-chip')).not.toHaveClass(/\bsel\b/);
  await expect(tabLabels(page)).toHaveText(['Step', 'Processor']);
  await expect(childLabels(page, 'Step')).toHaveCount(0);

  // a plain click on the selected step takes it out; on a selected cache too
  await pickStep(page, id.s1!);
  await expect(inspector(page)).toContainText('Select a workflow, step or wire');
  await pickCache(page, id.c1!);
  await pickCache(page, id.c1!);
  await expect(inspector(page)).toContainText('Select a workflow, step or wire');
});

// review 2026-11-18: a click on a handle is a connection gesture, never a pick or an unpick
test('a click on a selected step\'s out handle or a selected triangle\'s tip leaves it selected and draws nothing', async ({ page }) => {
  const id = await seed(SEED);
  await openAt(page);
  const wires0 = await page.locator('.react-flow__edge').count();

  await pickStep(page, id.s1!);
  await expect(stNode(page, id.s1!).locator('.node')).toHaveClass(/\bsel\b/);
  await stNode(page, id.s1!).locator('.react-flow__handle[data-handleid="p0"]').click();
  await expect(stNode(page, id.s1!).locator('.node')).toHaveClass(/\bsel\b/);
  await expect(tabLabels(page)).toHaveText(['Step', 'Processor']);

  await selectWorkflowAlone(page, id.wa!);
  await wfNode(page, id.wa!).locator('.react-flow__handle[data-handleid="p0"]').click();
  await expect(wfNode(page, id.wa!).locator('.tri')).toHaveClass(/\bsel\b/);
  await expect(tabLabels(page)).toHaveText(['Workflow']);
  await wfNode(page, id.wa!).locator('.react-flow__handle[data-handleid="p6"]').click();
  await expect(wfNode(page, id.wa!).locator('.tri')).toHaveClass(/\bsel\b/);

  // nothing was connected by those clicks
  await page.keyboard.press('Escape');
  await expect(page.locator('.react-flow__edge')).toHaveCount(wires0);
});

test('Ctrl+click multi-selects steps, caches and wires with the light bar and numbered badges; two triangles get Start · Stop · Delete', async ({ page }) => {
  const id = await seed(SEED);
  await openAt(page);
  await pickStep(page, id.s1!);
  // one pick: its own toolbar, no bar, no badge
  await expect(toolbar(page, 'step').getByRole('button')).toHaveText(['Copy', 'Delete', 'Remove']);
  await expect(selbar(page)).toHaveCount(0);
  await expect(page.locator('.pick-no')).toHaveCount(0);

  await pickStep(page, id.s2!, true);
  await expect(selbar(page).locator('.selbar-pill')).toHaveText('2 SELECTED');
  await expect(selbar(page).getByRole('button')).toHaveText(['Copy', 'Delete', 'Remove']);
  await expect(toolbar(page, 'step')).toHaveCount(0);
  await expect(stNode(page, id.s1!).locator('.pick-no')).toHaveText('1');
  await expect(stNode(page, id.s2!).locator('.pick-no')).toHaveText('2');
  await expect(inspector(page)).toContainText('2 things are selected');
  await expect(inspector(page).locator('.in-picks li')).toHaveText(['e2e-sel-shared', 'e2e-sel-onlya']);

  // a cache: Copy and Delete stay [user, 2026-11-19: caches copy too]; a wire joins, and Copy goes
  await pickCache(page, id.c1!, true);
  await expect(selbar(page).locator('.selbar-pill')).toHaveText('3 SELECTED');
  await expect(selbar(page).getByRole('button')).toHaveText(['Copy', 'Delete', 'Remove']);
  await expect(caNode(page, id.c1!).locator('.pick-no')).toHaveText('3');
  await pickEdge(page, wireEdge(page, id.s1!, id.s2!), true);
  await expect(selbar(page).locator('.selbar-pill')).toHaveText('4 SELECTED');
  await expect(page.locator('.pick-wire .pick-no')).toHaveText('4');

  // Ctrl+click on a picked step takes it out, and the badges renumber
  await pickStep(page, id.s1!, true);
  await expect(selbar(page).locator('.selbar-pill')).toHaveText('3 SELECTED');
  await expect(stNode(page, id.s2!).locator('.pick-no')).toHaveText('1');

  // a plain click on a triangle drops the cache and the wire and keeps the step [user, 2026-11-18]; the step clicked off
  await pickWorkflow(page, id.wa!);
  await expect(selbar(page).locator('.selbar-pill')).toHaveText('2 SELECTED');
  await expect(caNode(page, id.c1!).locator('.pick-no')).toHaveCount(0);
  await expect(stNode(page, id.s2!).locator('.node')).toHaveClass(/\bsel\b/);
  await pickStep(page, id.s2!);
  await expect(selbar(page)).toHaveCount(0);
  await expect(page.locator('.pick-no')).toHaveCount(0);
  await expect(allWorkflows(page).locator('.tri.sel')).toHaveCount(1);
  // Ctrl+click a second triangle: two selected, the bar offers Start · Stop · Delete for both (never pressed)
  await wfNode(page, id.wb!).locator('.tri-nm').click({ modifiers: ['Control'] });
  await expect(allWorkflows(page).locator('.tri.sel')).toHaveCount(2);
  await expect(selbar(page).locator('.selbar-pill')).toHaveText('2 SELECTED');
  await expect(selbar(page).getByRole('button')).toHaveText(['▶ Start', '■ Stop', 'Copy', 'Delete', 'Remove']);
});

test('Esc clears the picks and the triangle; the Delete key does nothing', async ({ page }) => {
  const id = await seed(SEED);
  await openAt(page);
  await pickWorkflow(page, id.wa!);
  await expect(allWorkflows(page).locator('.tri.sel')).toHaveCount(1);
  await page.keyboard.press('Escape');
  await expect(allWorkflows(page).locator('.tri.sel')).toHaveCount(0);
  await expect(inspector(page)).toContainText('Select a workflow, step or wire');

  await pickStep(page, id.s1!);
  await pickStep(page, id.s2!, true);
  await expect(selbar(page)).toBeVisible();
  await page.keyboard.press('Escape');
  await expect(selbar(page)).toHaveCount(0);
  await expect(page.locator('.pick-no')).toHaveCount(0);

  // the Delete key and Backspace delete nothing
  await pickStep(page, id.s3!);
  await page.keyboard.press('Delete');
  await page.keyboard.press('Backspace');
  await expect(stNode(page, id.s3!)).toBeVisible();
  await pickEdge(page, wireEdge(page, id.s1!, id.s2!));
  await page.keyboard.press('Delete');
  await expect(wireEdge(page, id.s1!, id.s2!)).toHaveCount(1);
  await pickWorkflow(page, id.wa!);
  await page.keyboard.press('Delete');
  await expect(wfNode(page, id.wa!)).toBeVisible();
});
