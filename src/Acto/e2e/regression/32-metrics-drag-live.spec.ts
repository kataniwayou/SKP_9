import { mkdirSync, writeFileSync } from 'node:fs';
import { resolve } from 'node:path';
import type { Locator, Page } from '@playwright/test';
import { test, expect } from '../fixtures';
import {
  EXPANDER, cacheTool, caNode, clickEmptyBoard, dragBy, dropTool, flowPos, openAt, pickStep, regionPoint, saveButton, stNode,
  toolboxStep, unsavedCount, wfNode, workflowTool,
} from '../helpers';
import { setMetrics } from '../layersMenu';
import { anyChip, nextBoardPoll } from '../metrics';
import { seed } from '../seed';
import { expectSchemasOn } from '../showMenu';

// Regression 32 (user, 2026-12-15): dragging with the Metrics layer on. Every drag the board offers works as it does with the
// layer off (spec §2.1); no chip is ever drawn on the board [user, 2026-12-17]:
//   G1. each toolbox item (triangle, cache, step) dropped onto the board: placed where dropped, picked, a draft.
//   G2. each kind of e2e- card dragged (triangle, step, cache), two picked steps dragged together, the board panned; Discard
//       puts every card back.
//   G5. Schemas mode: a schema card and a processor card dragged with Metrics on.
// (G3 and G4 checked the chip beside a dragged card; gone with the chips.)
// Evidence: test-results/regression-32-evidence.json. Live only (ACTO_E2E_LIVE=1), nothing pushed, no Start/Stop.

test.skip(process.env.ACTO_E2E_LIVE !== '1', 'the live run: set ACTO_E2E_LIVE=1');
test.use({ actionTimeout: 60_000 });
test.describe.configure({ mode: 'serial' });

const P = 'e2e-r32';
const evidence: Record<string, unknown> = {};
const writeEvidence = () => {
  const dir = resolve(process.cwd(), 'test-results');
  mkdirSync(dir, { recursive: true });
  writeFileSync(resolve(dir, 'regression-32-evidence.json'), JSON.stringify(evidence, null, 2));
};
const box = async (l: Locator) => (await l.boundingBox())!;
const near = (a: number, b: number, tol = 2) => Math.abs(a - b) <= tol;

/** Opens the e2e- region at zoom 1 with Metrics on, after one poll. */
async function openWithMetrics(page: Page) {
  await openAt(page);
  await setMetrics(page, true, 5);
  await nextBoardPoll(page);
}

test('32 · G1 each toolbox item drops where it is let go, with Metrics on', async ({ page }) => {
  await openWithMetrics(page);
  const drops: unknown[] = [];
  for (const [tool, kind, at] of [
    [workflowTool(page), 'workflow', { x: 120, y: 80 }],
    [cacheTool(page), 'cache', { x: 120, y: 360 }],
    [toolboxStep(page, EXPANDER), 'step', { x: 520, y: 120 }],
  ] as const) {
    const before = await unsavedCount(page);
    const point = await regionPoint(page, at);
    const id = await dropTool(page, tool, kind, point);
    const node = page.locator(`.react-flow__node-${kind}[data-id$=":${id}"]`);
    const b = await box(node);
    // dropped on empty board: the card is under the pointer (the toolbox grabs it near its middle)
    expect(point.x >= b.x - 4 && point.x <= b.x + b.width + 4 && point.y >= b.y - 4 && point.y <= b.y + b.height + 4,
      `the ${kind} lies where it was dropped: ${JSON.stringify({ point, b })}`).toBe(true);
    await expect(node.locator('.node.sel, .sel').first(), `the new ${kind} is picked`).toBeVisible();
    expect(await unsavedCount(page), `the ${kind} is one unsaved row`).toBe(before + 1);
    if (kind === 'step') {
      await nextBoardPoll(page);
    }
    drops.push({ kind, id, point, box: b });
  }
  await expect(anyChip(page), 'no chip on the board').toHaveCount(0);
  evidence.g1 = { drops };
  writeEvidence();
});

test('32 · G2 every kind of card drags, alone or together, and the board pans, with Metrics on', async ({ page }) => {
  const id = await seed({
    steps: [
      { key: 's1', name: `${P}-s1`, at: { x: 260, y: 60 }, processor: EXPANDER },
      { key: 's2', name: `${P}-s2`, at: { x: 620, y: 60 }, processor: EXPANDER },
    ],
    caches: [{ key: 'c', name: `${P}-c`, at: { x: 260, y: 320 } }],
    workflows: [{ key: 'wf', name: `${P}-wf`, at: { x: 40, y: 60 }, entry: ['s1'] }],
  });
  await openWithMetrics(page);
  const moves: unknown[] = [];

  // each card alone, held mid-drag to see it follow the pointer, then let go
  for (const [name, node] of [['triangle', wfNode(page, id.wf!)], ['step', stNode(page, id.s1!)], ['cache', caNode(page, id.c!)]] as const) {
    const was = await flowPos(node);
    // React Flow starts a drag only past a few px, and the first pointer step crossing it is not applied: so the card is
    // checked against the pointer from mid-drag on, where every px must count
    const b = await box(node);
    const [x, y] = [b.x + b.width / 2, b.y + b.height / 2];
    await page.mouse.move(x, y);
    await page.mouse.down();
    await page.mouse.move(x + 60, y + 50, { steps: 10 });
    const mid = await flowPos(node);
    expect(mid.x - was.x > 45 && mid.y - was.y > 35, `the ${name} is being dragged: ${JSON.stringify({ was, mid })}`).toBe(true);
    await page.mouse.move(x + 90, y + 70, { steps: 5 });
    const mid2 = await flowPos(node);
    expect(near(mid2.x - mid.x, 30, 1) && near(mid2.y - mid.y, 20, 1), `the ${name} follows the pointer px for px mid-drag: ${JSON.stringify({ mid, mid2 })}`).toBe(true);
    await page.mouse.up();
    const now = await flowPos(node);
    expect(near(now.x, mid2.x, 1) && near(now.y, mid2.y, 1), `the ${name} stays where it was let go`).toBe(true);
    moves.push({ name, was, mid, now });
  }

  // two picked steps dragged by one: both move by the same amount
  await clickEmptyBoard(page);
  await pickStep(page, id.s1!);
  await pickStep(page, id.s2!, true);
  const [a0, b0] = [await flowPos(stNode(page, id.s1!)), await flowPos(stNode(page, id.s2!))];
  await dragBy(page, stNode(page, id.s2!).locator('.sn'), -60, 120);
  const [a1, b1] = [await flowPos(stNode(page, id.s1!)), await flowPos(stNode(page, id.s2!))];
  expect(near(a1.x - a0.x, b1.x - b0.x, 1) && near(a1.y - a0.y, b1.y - b0.y, 1) && b1.y - b0.y > 100,
    `both picked steps moved together: ${JSON.stringify({ a0, a1, b0, b1 })}`).toBe(true);

  // the board pans: every card moves on screen by the drag
  await clickEmptyBoard(page);
  const view = () => page.locator('.react-flow__viewport').getAttribute('style');
  const v0 = await view();
  const s0 = await box(stNode(page, id.s1!));
  const pane = await box(page.locator('.react-flow__pane'));
  const from = await page.evaluate(({ x, y, w, h }) => {
    for (let py = y + h - 40; py > y + 40; py -= 20) for (let px = x + 300; px < x + w - 260; px += 20) {
      if (document.elementFromPoint(px, py)?.classList.contains('react-flow__pane')) return { x: px, y: py };
    }
    return null;
  }, { x: pane.x, y: pane.y, w: pane.width, h: pane.height });
  expect(from, 'an empty spot to pan from').not.toBeNull();
  await page.mouse.move(from!.x, from!.y);
  await page.mouse.down();
  await page.mouse.move(from!.x - 150, from!.y - 40, { steps: 10 });
  await page.mouse.up();
  expect(await view(), 'the board panned').not.toBe(v0);
  const s1 = await box(stNode(page, id.s1!));
  expect(near(s1.x - s0.x, -150, 3) && near(s1.y - s0.y, -40, 3), 'the card moved on screen with the pan').toBe(true);
  await nextBoardPoll(page);
  await expect(anyChip(page), 'no chip on the board').toHaveCount(0);

  // Discard puts every card back and leaves nothing unsaved
  expect(await unsavedCount(page), 'the moves are unsaved').toBeGreaterThan(0);
  await page.getByRole('button', { name: 'Discard', exact: true }).click();
  await expect(saveButton(page)).toHaveAccessibleName('Push');
  for (const m of moves as { name: string; was: { x: number; y: number } }[]) {
    const node = m.name === 'triangle' ? wfNode(page, id.wf!) : m.name === 'step' ? stNode(page, id.s1!) : caNode(page, id.c!);
    const p = await flowPos(node);
    expect(near(p.x, m.was.x, 0.01) && near(p.y, m.was.y, 0.01), `Discard put the ${m.name} back`).toBe(true);
  }
  evidence.g2 = { moves, together: { a0, a1, b0, b1 }, pan: { s0, s1 } };
  writeEvidence();
});

test('32 · G5 Schemas mode: a schema card and a processor card drag with Metrics on', async ({ page }) => {
  await page.addInitScript(() => {
    try {
      if (!sessionStorage.getItem('e2e.shown')) {
        localStorage.setItem('acto.shown', JSON.stringify({ hiddenWorkflows: [], shownSchemas: [], schemaGroupsAll: ['orphan', 'held', 'wired'] }));
        sessionStorage.setItem('e2e.shown', '1');
      }
    } catch { /* no storage */ }
  });
  const HASH = 'e2e3'.padEnd(64, 'c');
  const id = await seed({
    schemas: [{ key: 'IN', name: `${P}-in`, definition: '{"type":"object"}', at: { x: 200, y: 240 } }],
    // a processor card stands on the board only while no step runs it (Schemas mode, spec 13)
    processors: [{ key: 'PR', name: `${P}-proc`, sourceHash: HASH, input: 'IN', at: { x: 200, y: 420 } }],
  });
  await openAt(page, { x: 0, y: 0 }, 1);
  await expectSchemasOn(page, true);
  await setMetrics(page, true, 5);
  await nextBoardPoll(page);
  const moves: unknown[] = [];
  for (const [name, node, grab] of [
    ['schema', page.locator(`.react-flow__node-schema[data-id="sc:${id.IN}"]`), '.card-nm'],
    ['processor', page.locator(`.react-flow__node-processor[data-id="pr:${id.PR}"]`), '.card-nm'],
  ] as const) {
    await expect(node, `the ${name} card is on the board`).toHaveCount(1);
    const was = await flowPos(node);
    await dragBy(page, node.locator(grab).first(), 120, 30);
    const now = await flowPos(node);
    expect(now.x - was.x > 100 && now.y - was.y > 15, `the ${name} card moved: ${JSON.stringify({ was, now })}`).toBe(true);
    moves.push({ name, was, now });
  }
  await expect(anyChip(page), 'no chip on the board').toHaveCount(0);
  evidence.g5 = { moves };
  writeEvidence();
});
