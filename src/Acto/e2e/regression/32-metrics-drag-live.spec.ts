import { mkdirSync, writeFileSync } from 'node:fs';
import { resolve } from 'node:path';
import type { Locator, Page } from '@playwright/test';
import { test, expect } from '../fixtures';
import {
  EXPANDER, cacheTool, caNode, clickEmptyBoard, dragBy, dropTool, flowPos, openAt, pickStep, regionPoint, saveButton, stNode,
  toolboxStep, unsavedCount, waitLoaded, wfNode, workflowTool,
} from '../helpers';
import { setMetrics } from '../layersMenu';
import { chipOf, chips, nextBoardPoll } from '../metrics';
import { seed } from '../seed';
import { expectSchemasOn } from '../showMenu';

// Regression 32 (user, 2026-12-15): dragging with the Metrics layer on. Every drag the board offers works as it does with the
// layer off, the chips never catch the pointer, and a chip follows its card while it moves (spec §2.1, §5.2):
//   G1. each toolbox item (triangle, cache, step) dropped onto the board: placed where dropped, picked, a draft with no chip.
//   G2. each kind of e2e- card dragged (triangle, step, cache), two picked steps dragged together, the board panned; the
//       real chips are as they were and Discard puts every card back.
//   G3. a real running step with a chip, dragged: the chip keeps its place beside the card mid-drag and after the drop;
//       one undo takes the card back and leaves nothing unsaved (the phantom "Push · 1" of round 2 was such a leftover).
//   G4. a new triangle dropped in front of a real chip raises it, dragged away lowers it; undo leaves nothing unsaved.
//   G5. Schemas mode: a schema card and a processor card dragged with Metrics on.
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
const chipMap = (page: Page) => chips(page).evaluateAll((cs) => cs.map((c) => `${c.getAttribute('data-step')}→${c.getAttribute('data-processor')}`).sort());
const box = async (l: Locator) => (await l.boundingBox())!;
/** Where the chip sits against its card's top-left corner, in screen px. */
async function chipOffset(page: Page, step: string) {
  const [c, s] = await Promise.all([box(chipOf(page, step)), box(stNode(page, step))]);
  return { dx: Math.round(c.x - s.x), dy: Math.round(c.y - s.y), raised: (await chipOf(page, step).getAttribute('data-raised')) === 'true' };
}
/** The chips that take the pointer: only links (a click opens Metrics) may. */
const catching = (page: Page) => page.locator('[data-testid="entrance-chip"]:not(.link), .chip-leader')
  .evaluateAll((els) => els.filter((e) => getComputedStyle(e).pointerEvents !== 'none').length);
const near = (a: number, b: number, tol = 2) => Math.abs(a - b) <= tol;

/** Opens the e2e- region at zoom 1 with Metrics on, and answers the real chips after one poll. */
async function openWithMetrics(page: Page) {
  await openAt(page);
  await setMetrics(page, true, 5);
  await nextBoardPoll(page);
  return chipMap(page);
}

test('32 · G1 each toolbox item drops where it is let go, with Metrics on', async ({ page }) => {
  const realChips = await openWithMetrics(page);
  expect(realChips.length, 'the real workflows have chips').toBeGreaterThan(0);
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
      await expect(chipOf(page, id), 'a draft step has no chip').toHaveCount(0);
    }
    drops.push({ kind, id, point, box: b });
  }
  expect(await catching(page), 'no chip but a link takes the pointer').toBe(0);
  expect(await chipMap(page), 'the real chips are as they were').toEqual(realChips);
  evidence.g1 = { drops, realChips: realChips.length };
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
  const realChips = await openWithMetrics(page);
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

  // the board pans: every card moves on screen by the drag, and the chips go with the view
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
  expect(await catching(page), 'no chip but a link takes the pointer').toBe(0);
  expect(await chipMap(page), 'the real chips are as they were').toEqual(realChips);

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

/** Views a real chip's step at zoom 1 in the board's middle: its step id, or null when no unraised chip is on the board. */
async function viewRealChip(page: Page, want: (raised: boolean) => boolean, clearInFront = 0): Promise<string | null> {
  await openAt(page);
  await setMetrics(page, true, 5);
  await nextBoardPoll(page);
  // each chip's step with the clear space in front of its entrance (flow units), by the board's own nodes
  const pickIt = await chips(page).evaluateAll((cs) => {
    const pos = (n: HTMLElement) => { const m = /translate\(([-\d.]+)px,\s*([-\d.]+)px\)/.exec(n.style.transform); return { x: Number(m?.[1]), y: Number(m?.[2]), w: n.offsetWidth, h: n.offsetHeight }; };
    const cards = [...document.querySelectorAll<HTMLElement>('.react-flow__node-workflow, .react-flow__node-step')].map((n) => ({ id: n.dataset.id!, ...pos(n) }));
    return cs.map((c) => {
      const step = c.getAttribute('data-step')!;
      const me = cards.find((k) => k.id === `st:${step}`)!;
      const ey = me.y + me.h / 2;
      // anything within 260 units in front whose band comes within 120 of the entrance blocks a 120 x 104 triangle
      const fronts = cards.filter((k) => k !== me && k.x + k.w <= me.x && k.x + k.w > me.x - 260 && k.y < ey + 120 && k.y + k.h > ey - 120);
      return { step, raised: c.getAttribute('data-raised') === 'true', clear: fronts.length === 0 ? Infinity : Math.min(...fronts.map((k) => me.x - (k.x + k.w))) };
    });
  });
  const hit = pickIt.find((c) => want(c.raised) && c.clear >= clearInFront);
  if (!hit) return null;
  const at = await flowPos(stNode(page, hit.step));
  await page.evaluate((v) => localStorage.setItem('acto.view', JSON.stringify(v)), { x: 600 - at.x, y: 320 - at.y, zoom: 1, selection: null });
  await page.reload();
  await waitLoaded(page);
  await nextBoardPoll(page);
  await clickEmptyBoard(page);
  return hit.step;
}

test('32 · G3 a real step with a chip: the chip follows the card mid-drag and after; undo leaves nothing unsaved', async ({ page }) => {
  const step = await viewRealChip(page, (raised) => !raised);
  test.skip(step === null, 'no unraised real chip on the board');
  const card = stNode(page, step!);
  const was = await flowPos(card);
  const off0 = await chipOffset(page, step!);

  // up and to the right, into empty space above the chain, so no card comes in front of it
  await dragBy(page, card.locator('.sn'), 40, -160, undefined, false);
  const mid = await chipOffset(page, step!);
  await page.mouse.up();
  const after = await chipOffset(page, step!);
  const moved = await flowPos(card);
  expect(moved.y - was.y < -140, `the card moved: ${JSON.stringify({ was, moved })}`).toBe(true);
  // unraised before; up in the clear it stays unraised and keeps its offset to the card
  for (const [when, o] of [['mid-drag', mid], ['after the drop', after]] as const) {
    expect(o.raised, `${when}: still beside the card, not raised`).toBe(false);
    expect(near(o.dx, off0.dx) && near(o.dy, off0.dy), `${when}: the chip kept its place beside the card ${JSON.stringify({ off0, o })}`).toBe(true);
  }
  expect(await catching(page), 'no chip but a link takes the pointer').toBe(0);

  await page.keyboard.press('Control+z');
  await expect.poll(async () => { const p = await flowPos(card); return near(p.x, was.x, 0.01) && near(p.y, was.y, 0.01); }, 'undo puts the card back').toBe(true);
  await expect(saveButton(page), 'nothing left unsaved on a real card').toHaveAccessibleName('Push');
  expect(await chipOffset(page, step!), 'the chip is back where it was').toEqual(off0);
  evidence.g3 = { step, was, moved, off0, mid, after };
  writeEvidence();
});

test('32 · G4 a triangle dropped in front of a real chip raises it; undo brings it down, with nothing left unsaved', async ({ page }) => {
  const step = await viewRealChip(page, (raised) => !raised, 260);
  test.skip(step === null, 'no unraised real chip with 260 units clear in front');
  const off0 = await chipOffset(page, step!);
  const s = await box(stNode(page, step!));
  // a new triangle whose right edge lands ~25 px before the card, level with its entrance: under the 60 px that raises a chip
  const tri = await dropTool(page, workflowTool(page), 'workflow', { x: s.x - 25 - 60, y: s.y + s.height / 2 });
  const t = await box(wfNode(page, tri));
  const gap = s.x - (t.x + t.width);
  const flow = async (l: Locator) => ({ ...(await flowPos(l)), w: await l.evaluate((n) => (n as HTMLElement).offsetWidth), h: await l.evaluate((n) => (n as HTMLElement).offsetHeight) });
  evidence.g4 = { step, off0, triangle: t, gap, triFlow: await flow(wfNode(page, tri)), stepFlow: await flow(stNode(page, step!)) };
  writeEvidence();
  expect(gap >= 0 && gap < 60 && t.y <= s.y + s.height / 2 && t.y + t.height >= s.y + s.height / 2, `the triangle lies in front of the entrance, under 60 px: ${JSON.stringify({ gap, t, s })}`).toBe(true);
  await expect.poll(async () => (await chipOffset(page, step!)).raised, 'a card in front: the chip is raised over the gap').toBe(true);
  expect(await catching(page)).toBe(0);

  // dragged away: the chip comes down beside its card again
  await dragBy(page, wfNode(page, tri).locator('.tri-nm'), 0, 260);
  await expect.poll(async () => (await chipOffset(page, step!)).raised, 'nothing in front: beside the card').toBe(false);
  expect(await chipOffset(page, step!), 'back at its first place').toEqual(off0);

  // undo the drag and the drop: nothing left unsaved, the chip where it was
  await page.keyboard.press('Control+z');
  await expect.poll(async () => (await chipOffset(page, step!)).raised, 'undo the drag: raised again').toBe(true);
  await page.keyboard.press('Control+z');
  await expect(wfNode(page, tri)).toHaveCount(0);
  await expect(saveButton(page), 'nothing left unsaved').toHaveAccessibleName('Push');
  expect(await chipOffset(page, step!)).toEqual(off0);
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
  const realChips = await chipMap(page);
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
  expect(await catching(page)).toBe(0);
  expect(await chipMap(page), 'the real chips are as they were').toEqual(realChips);
  evidence.g5 = { moves };
  writeEvidence();
});
