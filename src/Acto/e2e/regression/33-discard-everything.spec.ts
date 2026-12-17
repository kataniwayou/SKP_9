import type { Locator, Page } from '@playwright/test';
import { test, expect } from '../fixtures';
import {
  cacheEdge, caNode, clickEmptyBoard, dragBy, entryEdge, field, ghost, newCache, newStep, newWorkflow, openAt, outLine, PROC_B,
  pickCache, pickEdge, pickStep, renameTo, save, saveButton, selectWorkflowAlone, setCondition, stNode, toolbar, typePayload,
  waitLoaded, wfNode, wire, entry, boardSnapshot, wireEdge,
} from '../helpers';
import { seed, type Seeded } from '../seed';
import { caret, expectListMatchesCount, pushCount } from '../changesMenu';
import { openShow, closeShow, orphanBadge, showPop, showSchemas } from '../showMenu';
import { getJson, type Row } from '../stack';

// Regression 33 (user, 2026-12-17): Discard on every kind of board item at once, orphans too. Edits of each kind are made through
// the UI, one Discard click takes them all back: the board is the one loaded (places, names, pills, wires, bends, ghosts), Push and
// Discard go disabled, the Changes list closes empty, Show ▾'s counts are as they were, BaseAPI is never written, Ctrl+Z brings
// every change back and Ctrl+Y discards them again, and a reload starts clean.

const HASH_A = 'e2e3'.padEnd(64, 'a');
const HASH_B = 'e2e3'.padEnd(64, 'b');
const SEED = {
  schemas: [
    { key: 'IN', name: 'e2e-dx-in', definition: '{"type":"object"}', at: { x: 180, y: 520 } },
    { key: 'CFG', name: 'e2e-dx-cfg', definition: '{"type":"object"}', at: { x: 480, y: 520 } },
    { key: 'HELD', name: 'e2e-dx-held', at: { x: 180, y: 760 } },
    { key: 'O1', name: 'e2e-dx-orph-1', at: { x: 480, y: 660 } },
    { key: 'O2', name: 'e2e-dx-orph-2', at: { x: 720, y: 660 } },
  ],
  processors: [
    { key: 'PA', name: 'e2e-dx-proc-a', sourceHash: HASH_A, input: 'IN', config: 'CFG' },
    { key: 'PB', name: 'e2e-dx-proc-b', sourceHash: HASH_B, config: 'HELD', at: { x: 720, y: 520 } },
  ],
  steps: [
    { key: 'S1', name: 'e2e-dx-s1', at: { x: 100, y: 40 }, processor: 'PA', next: ['S2'] },
    { key: 'S2', name: 'e2e-dx-s2', at: { x: 500, y: 40 }, processor: 'PA' },
    // the orphan step: in no workflow
    { key: 'S3', name: 'e2e-dx-s3-orphan', at: { x: 900, y: 40 } },
    { key: 'S4', name: 'e2e-dx-s4', at: { x: 100, y: 520 } },
  ],
  caches: [
    { key: 'C', name: 'e2e-dx-cache', at: { x: 100, y: 300 }, root: 'e2e-dx-cache' },
    // the orphan cache: no workflow links it
    { key: 'C2', name: 'e2e-dx-cache-orphan', at: { x: 800, y: 300 }, root: 'e2e-dx-cache-orphan' },
  ],
  workflows: [
    { key: 'W', name: 'e2e-dx-wf', at: { x: 450, y: 260 }, entry: ['S1'], caches: ['C'] },
    // a second workflow, deleted in the test (BaseAPI refuses a workflow with no entry)
    { key: 'W2', name: 'e2e-dx-wf-empty', at: { x: 450, y: 520 }, entry: ['S4'] },
  ],
} as const;

const discardButton = (page: Page) => page.getByRole('button', { name: 'Discard', exact: true });
const pane = (page: Page) => page.locator('.react-flow__pane');
const ghosts = (page: Page) => page.locator('.react-flow__node.ghost');
const scNode = (page: Page, id: string) => page.locator(`.react-flow__node-schema[data-id="sc:${id}"]`);
const prNode = (page: Page, id: string) => page.locator(`.react-flow__node-processor[data-id="pr:${id}"]`);
const scGhost = (page: Page, id: string) => page.locator(`.react-flow__node.ghost[data-id="ghost:schema:${id}"]`);
const schemaToolbar = (page: Page) => page.getByRole('toolbar', { name: 'schema actions' });
const pickSchema = (page: Page, id: string) => scNode(page, id).locator('.card-nm').click();
const wirePath = (page: Page, from: string, to: string) => wireEdge(page, from, to).locator('path.wire');

async function key(page: Page, k: 'Control+z' | 'Control+y') {
  await pane(page).click({ position: { x: 20, y: 20 } });
  await page.keyboard.press(k);
}
/** Every write the page sends to BaseAPI from now on. */
function watchWrites(page: Page): string[] {
  const writes: string[] = [];
  page.on('request', (r) => { if (r.method() !== 'GET' && r.url().includes('/api/')) writes.push(`${r.method()} ${new URL(r.url()).pathname}`); });
  return writes;
}
/** The stored rows the test seeded, by table, so a Discard can be shown to have written nothing. */
async function storedRows(id: Seeded) {
  const pick = async (table: string, keys: string[]) => Promise.all(keys.map((k) => getJson<Row>(`/${table}/${id[k]}`)));
  return {
    workflows: await pick('workflows', ['W', 'W2']), steps: await pick('steps', ['S1', 'S2', 'S3', 'S4']), caches: await pick('caches', ['C', 'C2']),
    schemas: await pick('schemas', ['IN', 'CFG', 'HELD', 'O1', 'O2']), processors: await pick('processors', ['PA', 'PB']),
  };
}
/** A drag at four fifths along the wire (its middle can sit under the toolbox), which bends it. */
async function bendWire(page: Page, from: string, to: string, dx: number, dy: number) {
  const mid = await wirePath(page, from, to).evaluate((el) => {
    const p = el as SVGPathElement, q = p.getPointAtLength(p.getTotalLength() * 0.8), m = p.getScreenCTM()!;
    return { x: q.x * m.a + q.y * m.c + m.e, y: q.x * m.b + q.y * m.d + m.f };
  });
  await page.mouse.move(mid.x, mid.y);
  await page.mouse.down();
  await page.mouse.move(mid.x + dx, mid.y + dy, { steps: 10 });
  await page.mouse.up();
}
/** Show ▾'s Workflows and Schemas counts as text, the orphan pill included. */
async function showCounts(page: Page) {
  await openShow(page);
  const text = (await showPop(page).innerText()).replace(/\s+/g, ' ');
  await closeShow(page);
  return { badge: await orphanBadge(page).innerText(), text };
}
/** One Discard click: every change gone, both buttons disabled, nothing written, the Output line. Answers how many there were. */
async function discardAll(page: Page, writes: string[]) {
  const n = await pushCount(page);
  expect(n, 'changes to discard').toBeGreaterThan(0);
  await expect(discardButton(page)).toBeEnabled();
  await expect(discardButton(page)).toHaveAttribute('title', `Discard all ${n} unsaved changes (Ctrl+Z brings them back)`);
  const before = writes.length;
  await discardButton(page).click();
  await expect(saveButton(page)).toHaveAccessibleName('Push');
  await expect(saveButton(page)).toBeDisabled();
  await expect(discardButton(page)).toBeDisabled();
  await expect(caret(page), 'the Changes list has nothing to show').toBeDisabled();
  await expect(outLine(page, `Discarded ${n} unsaved changes — Ctrl+Z brings them back`)).toBeVisible();
  expect(writes.slice(before), 'Discard writes nothing to BaseAPI').toEqual([]);
  return n;
}

test('33 · one Discard takes back an edit of every kind: workflows, steps, caches, wires, bends, entries, cache lines, conditions, payloads, creates and deletes, orphans included', async ({ page }) => {
  const id = await seed(SEED);
  // zoom 0.6, the triangle W mid-region: picking a workflow centres the board on it, and every item stays in view
  await openAt(page, { x: 0, y: 0 }, 0.6);
  await expect(wfNode(page, id.W2!).locator('.tri-st[data-status="stopped"]'), 'the live hub has answered').toBeVisible();
  await expect(saveButton(page)).toHaveAccessibleName('Push');
  await expect(discardButton(page)).toBeDisabled();

  const board0 = await boardSnapshot(page);
  const bend0 = await wirePath(page, id.S1!, id.S2!).getAttribute('d');
  const ghosts0 = await ghosts(page).count();
  const show0 = await showCounts(page);
  const stored0 = await storedRows(id);
  const writes = watchWrites(page);

  // a bend first, while the view is the one opened (later picks pan the board)
  await bendWire(page, id.S1!, id.S2!, 0, 90);
  await expect.poll(() => wirePath(page, id.S1!, id.S2!).getAttribute('d'), 'the wire bent').not.toBe(bend0);

  // workflows: rename and move one; delete the other (a ghost)
  await selectWorkflowAlone(page, id.W!);
  await field(page, 'Name').fill('e2e-dx-wf-renamed');
  await clickEmptyBoard(page);
  await dragBy(page, wfNode(page, id.W!).locator('.tri-nm'), 0, 60);
  await selectWorkflowAlone(page, id.W2!);
  await toolbar(page, 'workflow').getByRole('button', { name: 'Delete', exact: true }).click();
  await expect(ghost(page, 'e2e-dx-wf-empty')).toHaveCount(1);

  // steps: rename one, a condition on another, the orphan step moved and renamed
  await clickEmptyBoard(page);
  await pickStep(page, id.S1!);
  await renameTo(page, 'e2e-dx-s1-renamed');
  await setCondition(page, id.S2!, 'Never');
  await clickEmptyBoard(page);
  await dragBy(page, stNode(page, id.S3!).locator('.sn'), 40, 120);
  await pickStep(page, id.S3!);
  await renameTo(page, 'e2e-dx-s3-renamed');

  // wires: draw one to the orphan step, an entry arrow into it
  await wire(page, id.S2!, id.S3!);
  await entry(page, id.W!, id.S3!);

  // caches: rename the linked one, take its line away, move and delete the orphan cache (a ghost)
  await clickEmptyBoard(page);
  await pickCache(page, id.C!);
  await renameTo(page, 'e2e-dx-cache-renamed');
  await clickEmptyBoard(page);
  await pickEdge(page, cacheEdge(page, id.W!, id.C!));
  await toolbar(page, 'cacheLink').getByRole('button', { name: 'Delete' }).click();
  await expect(cacheEdge(page, id.W!, id.C!)).toHaveCount(0);
  await clickEmptyBoard(page);
  await dragBy(page, caNode(page, id.C2!).locator('.cache-nm'), 60, 40);
  await pickCache(page, id.C2!);
  await toolbar(page, 'cache').getByRole('button', { name: 'Delete' }).click();
  await expect(ghost(page, 'e2e-dx-cache-orphan')).toHaveCount(1);

  // a payload on W's assignment of S1
  await typePayload(page, id.W!, 'e2e-dx-wf-renamed', id.S1!, '{"e2e":"discard"}');

  // an entry arrow deleted
  await clickEmptyBoard(page);
  await pickEdge(page, entryEdge(page, id.W!, id.S1!));
  await toolbar(page, 'entry').getByRole('button', { name: 'Delete' }).click();
  await expect(entryEdge(page, id.W!, id.S1!)).toHaveCount(0);

  // creates of each kind
  const madeW = await newWorkflow(page, { x: 900, y: 520 }, 'e2e-dx-new-wf');
  const madeS = await newStep(page, PROC_B, { x: 700, y: 160 }, 'e2e-dx-new-step');
  const madeC = await newCache(page, { x: 300, y: 160 }, 'e2e-dx-new-cache');

  // the list holds every row, then one click takes them all back
  await expectListMatchesCount(page);
  await page.keyboard.press('Escape');
  const before = await pushCount(page);
  const n = await discardAll(page, writes);
  expect(n).toBe(before);

  // the board is the one loaded: places, names, pills, wires, bend, ghosts, the Inspector, Show ▾
  expect(await boardSnapshot(page), 'the board as loaded').toEqual(board0);
  expect(await wirePath(page, id.S1!, id.S2!).getAttribute('d'), 'the bend is gone').toBe(bend0);
  await expect(ghosts(page), 'deletes back, creates gone: no ghost added').toHaveCount(ghosts0);
  for (const made of [madeW, madeS, madeC]) await expect(page.locator(`.react-flow__node[data-id$="${made}"]`)).toHaveCount(0);
  await expect(page.locator('.react-flow__node .unsaved-mark'), 'no unsaved mark anywhere').toHaveCount(0);
  await selectWorkflowAlone(page, id.W!);
  await expect(field(page, 'Name')).toHaveValue('e2e-dx-wf');
  await clickEmptyBoard(page);
  await pickStep(page, id.S3!);
  await expect(field(page, 'Name')).toHaveValue('e2e-dx-s3-orphan');
  await clickEmptyBoard(page);
  expect(await showCounts(page), 'Show ▾ counts as they were').toEqual(show0);
  expect(await storedRows(id), 'BaseAPI as seeded').toEqual(stored0);

  // one undo step: Ctrl+Z brings every change back, Ctrl+Y discards them again
  await key(page, 'Control+z');
  await expect(saveButton(page)).toHaveAccessibleName(`Push · ${n}`);
  await expect(wfNode(page, id.W!).locator('.tri-nm')).toHaveText('e2e-dx-wf-renamed');
  await expect(ghost(page, 'e2e-dx-wf-empty')).toHaveCount(1);
  await expect(stNode(page, madeS)).toHaveCount(1);
  await key(page, 'Control+y');
  await expect(saveButton(page)).toHaveAccessibleName('Push');
  expect(await boardSnapshot(page), 'Ctrl+Y: the board as loaded again').toEqual(board0);

  // and the draft went: a reload starts clean
  await page.reload();
  await waitLoaded(page);
  await expect(saveButton(page)).toHaveAccessibleName('Push');
  await expect(discardButton(page)).toBeDisabled();
  await expect(wfNode(page, id.W!).locator('.tri-nm')).toHaveText('e2e-dx-wf');
  expect(writes, 'nothing written all along').toEqual([]);
});

test('33 · Schemas mode: one Discard puts back wired, held and orphan schema cards and a processor card, and an orphan deleted', async ({ page }) => {
  const id = await seed(SEED);
  await openAt(page);
  await showSchemas(page, true);
  // turning the mode on places the stack's unplaced cards: saved first (location only), so the test starts clean
  if (await saveButton(page).isEnabled()) expect((await save(page)).applied).toBe(true);
  await expect(saveButton(page)).toHaveAccessibleName('Push');
  for (const k of ['IN', 'CFG', 'HELD', 'O1', 'O2']) await expect(scNode(page, id[k]!)).toBeVisible();
  await expect(prNode(page, id.PB!)).toBeVisible();

  const board0 = await boardSnapshot(page);
  const ghosts0 = await ghosts(page).count();
  const show0 = await showCounts(page);
  const stored0 = await storedRows(id);
  const writes = watchWrites(page);

  // move a wired, a held and an orphan schema card and the stepless processor's card
  const cards: [string, Locator][] = [['IN', scNode(page, id.IN!)], ['HELD', scNode(page, id.HELD!)], ['O1', scNode(page, id.O1!)], ['PB', prNode(page, id.PB!)]];
  for (const [, card] of cards) {
    await clickEmptyBoard(page);
    await dragBy(page, card.locator('.card-nm'), 30, 70);
  }
  // delete the other orphan: a ghost
  await clickEmptyBoard(page);
  await pickSchema(page, id.O2!);
  await schemaToolbar(page).getByRole('button', { name: 'Delete' }).click();
  await expect(scGhost(page, id.O2!)).toHaveCount(1);
  await clickEmptyBoard(page);
  expect(await pushCount(page), 'four moves and a delete').toBe(5);

  await discardAll(page, writes);
  expect(await boardSnapshot(page), 'every card where it was').toEqual(board0);
  await expect(scGhost(page, id.O2!), 'the orphan is back').toHaveCount(0);
  await expect(scNode(page, id.O2!)).toBeVisible();
  await expect(ghosts(page)).toHaveCount(ghosts0);
  expect(await showCounts(page), 'the orphan count and Show ▾ as they were').toEqual(show0);
  expect(await storedRows(id), 'BaseAPI as seeded').toEqual(stored0);

  // Ctrl+Z brings the moves and the delete back, Ctrl+Y discards them again
  await key(page, 'Control+z');
  await expect(saveButton(page)).toHaveAccessibleName('Push · 5');
  await expect(scGhost(page, id.O2!)).toHaveCount(1);
  await key(page, 'Control+y');
  await expect(saveButton(page)).toHaveAccessibleName('Push');
  expect(await boardSnapshot(page)).toEqual(board0);
  expect(writes, 'nothing written all along').toEqual([]);
});
