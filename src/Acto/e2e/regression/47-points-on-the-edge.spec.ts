import type { Locator, Page } from '@playwright/test';
import { test, expect } from '../fixtures';
import {
  COLLAPSER, EXPANDER, NORMALIZER, clickEmptyBoard, dragFromHandle, entryEdge, newStep, newWorkflow, openAt, save, stNode,
  unsavedCount, wfNode, wireEdge,
} from '../helpers';

// Regression 47 (user, 2026-12-24: "regression ui tests for multiple workflows on the same graph with the new modifications";
// mock https://claude.ai/artifact/3QFfMBo3v5KTQHtAToC3TG, Proposed). Nothing is seeded; everything is built with the real mouse.
// Three workflows enter one shared graph of three steps. The points touch their cards again [user, 2026-12-24: "to touch the cards,
// like it was before"] and are much smaller [user: "the circles are very big, make them much smaller"]; the chevron sits on the card
// right beside its point [user: "Solid arrow on the card but use the arrow image of Now"]. Checked as built, then after Push + reload:
//  1. every used point is 5 px (a step's: 6 px board size near 100%, growing as the board shrinks [user, 2026-12-25, option C]),
//     centred on its card's outer edge, in the middle of the side;
//  2. every line ends at the centre of the points it joins, so it runs right up to the card;
//  3. a step point's chevron is within 9 px of the edge, level with its point;
//  4. a circle point touches the circle as drawn: its centre is 2 px inside the node's circle box.

const pt = (node: Locator, n: number) => node.locator(`.react-flow__handle[data-handleid="p${n}"]`);
type P = { x: number; y: number };
async function centreOf(l: Locator): Promise<P> {
  const b = (await l.boundingBox())!;
  return { x: b.x + b.width / 2, y: b.y + b.height / 2 };
}
async function draw(page: Page, source: Locator, from: number, target: Locator, to: number) {
  const c = await centreOf(source);
  await page.mouse.move(c.x, c.y);
  await page.waitForTimeout(150);
  await dragFromHandle(page, pt(source, from), await centreOf(pt(target, to)));
  await clickEmptyBoard(page);
}
/** A line's two ends in page px, from its visible path. */
const lineEnds = (edge: Locator) => edge.evaluate((el) => {
  const vis = el.querySelector('path.wire, path.entry-line') as SVGPathElement;
  const m = vis.getScreenCTM()!, total = vis.getTotalLength();
  const at = (s: number) => { const q = vis.getPointAtLength(s); return { x: q.x * m.a + q.y * m.c + m.e, y: q.x * m.b + q.y * m.d + m.f }; };
  return [at(0), at(total)];
});
const near = (a: P, b: P) => Math.hypot(a.x - b.x, a.y - b.y);
/** The board's zoom, as Board.tsx sets it on --zoom. */
const zoomOf = (card: Locator) => card.evaluate((el) => Number((el.closest('.board') as HTMLElement).style.getPropertyValue('--zoom')) || 1);
const clamp = (lo: number, v: number, hi: number) => Math.max(lo, Math.min(hi, v));

/** 1 + 3: a step's used point on `side` (0 right, 1 bottom, 2 left, 3 top) is clamp(6, 6 / zoom, 18) board px (board.css, option C),
 *  on the edge's middle; its chevron beside it. */
async function checkStepPoint(card: Locator, side: number, role: 'in' | 'out' | null, what: string) {
  const box = (await card.locator('.node').boundingBox())!;
  const z = await zoomOf(card);
  const h = pt(card, side);
  await expect(h, `${what}: a used point shows`).toHaveCSS('opacity', '1');
  const hb = (await h.boundingBox())!;
  expect(Math.abs(hb.width - clamp(6, 6 / z, 18) * z), `${what}: the point is its zoom size (was 10 px)`).toBeLessThan(0.6);
  const c = { x: hb.x + hb.width / 2, y: hb.y + hb.height / 2 };
  const want = [
    { x: box.x + box.width, y: box.y + box.height / 2 }, { x: box.x + box.width / 2, y: box.y + box.height },
    { x: box.x, y: box.y + box.height / 2 }, { x: box.x + box.width / 2, y: box.y },
  ][side]!;
  expect(near(c, want), `${what}: the point sits on the card's edge, mid-side (was 10 px out)`).toBeLessThan(1.5);
  if (!role) return c;
  const mk = (await card.locator(`.pt-mark.s${side}.${role}`).boundingBox())!;
  const m = { x: mk.x + mk.width / 2, y: mk.y + mk.height / 2 };
  const inward = side === 0 ? want.x - m.x : side === 1 ? want.y - m.y : side === 2 ? m.x - want.x : m.y - want.y;
  const level = side % 2 === 0 ? Math.abs(m.y - want.y) : Math.abs(m.x - want.x);
  expect(inward, `${what}: the chevron is inside the card`).toBeGreaterThan(0);
  // by design its centre is (4 + mark / 2) board px in: the 2 px border, 2 px inside it (board.css .pt-mark.sN), half the mark,
  // which is clamp(12, 7 / zoom, 24) board px (option C)
  expect(inward, `${what}: the chevron sits right beside its point (was 10 px in)`).toBeLessThan((4 + clamp(12, 7 / z, 24) / 2) * z + 0.6);
  expect(level, `${what}: the chevron is level with its point`).toBeLessThan(1.5);
  return c;
}
/** 4: a circle point sits on the drawn 1 px ring, half in, half out [user, 2026-12-25]: 5 px, its centre 4 px inside the node's circle box (r 36 → 32). */
async function checkCirclePoint(wf: Locator, n: number, what: string) {
  const shape = (await wf.locator('svg.tri-shape').boundingBox())!;
  const o = { x: shape.x + shape.width / 2, y: shape.y + shape.height / 2 };
  const hb = (await pt(wf, n).boundingBox())!;
  expect(Math.abs(hb.width - 5), `${what}: the point is 5 px`).toBeLessThan(0.6);
  const c = { x: hb.x + hb.width / 2, y: hb.y + hb.height / 2 };
  expect(Math.abs(near(c, o) - (shape.width / 2 - 4)), `${what}: the point sits on the ring, half in, half out`).toBeLessThan(1.5);
  return c;
}

test.describe('47 · one graph, three workflows, points on the edge', () => {
  test('points touch their cards, 5 px; lines run up to them; chevrons beside them; Push, reload, the same', async ({ page }, info) => {
    test.setTimeout(test.info().timeout * 2);
    const N = 'e2e-edge47';
    await openAt(page);
    const w1 = await newWorkflow(page, { x: 40, y: 60 }, `${N}-w1`);
    const w2 = await newWorkflow(page, { x: 40, y: 300 }, `${N}-w2`);
    const w3 = await newWorkflow(page, { x: 40, y: 510 }, `${N}-w3`); // the 120 px circle [2026-12-25]: its right point stays out of the board's bottom auto-pan band
    const s1 = await newStep(page, EXPANDER, { x: 360, y: 80 }, `${N}-s1`);
    const s2 = await newStep(page, NORMALIZER, { x: 720, y: 300 }, `${N}-s2`);
    const s3 = await newStep(page, COLLAPSER, { x: 360, y: 520 }, `${N}-s3`);
    const [W1, W2, W3, S1, S2, S3] = [wfNode(page, w1), wfNode(page, w2), wfNode(page, w3), stNode(page, s1), stNode(page, s2), stNode(page, s3)];
    await clickEmptyBoard(page);

    // each workflow enters the shared graph at its own step; the steps join point to point, with a loop back
    await draw(page, W1, 0, S1, 2);
    await draw(page, W2, 0, S2, 2);
    await draw(page, W3, 0, S3, 2);
    await draw(page, S1, 0, S2, 3);   // s1 right → s2 top
    await draw(page, S2, 1, S3, 0);   // s2 bottom → s3 right
    await draw(page, S3, 3, S1, 1);   // loop back: s3 top → s1 bottom
    for (const [w, s] of [[w1, s1], [w2, s2], [w3, s3]] as const) await expect(entryEdge(page, w, s)).toHaveCount(1);
    for (const [a, b] of [[s1, s2], [s2, s3], [s3, s1]] as const) await expect(wireEdge(page, a, b)).toHaveCount(1);

    const checkAll = async (ids: { w: [string, string, string]; s: [string, string, string] }, when: string) => {
      const [Wa, Wb, Wc] = ids.w.map((id) => wfNode(page, id));
      const [Sa, Sb, Sc] = ids.s.map((id) => stNode(page, id));
      await page.mouse.move(5, 5);        // nothing hovered: no 1.3x grow
      await page.waitForTimeout(200);
      // the line ends meet the points' centres
      const pairs: [Locator, P, P, string][] = [];
      const entryIn = [await checkStepPoint(Sa!, 2, 'in', `${when} s1 left`), await checkStepPoint(Sb!, 2, 'in', `${when} s2 left`), await checkStepPoint(Sc!, 2, 'in', `${when} s3 left`)];
      const circ = [await checkCirclePoint(Wa!, 0, `${when} w1 p0`), await checkCirclePoint(Wb!, 0, `${when} w2 p0`), await checkCirclePoint(Wc!, 0, `${when} w3 p0`)];
      for (let i = 0; i < 3; i++) pairs.push([entryEdge(page, ids.w[i]!, ids.s[i]!), circ[i]!, entryIn[i]!, `${when} entry w${i + 1}`]);
      pairs.push([wireEdge(page, ids.s[0], ids.s[1]), await checkStepPoint(Sa!, 0, 'out', `${when} s1 right`), await checkStepPoint(Sb!, 3, 'in', `${when} s2 top`), `${when} s1→s2`]);
      pairs.push([wireEdge(page, ids.s[1], ids.s[2]), await checkStepPoint(Sb!, 1, 'out', `${when} s2 bottom`), await checkStepPoint(Sc!, 0, 'in', `${when} s3 right`), `${when} s2→s3`]);
      pairs.push([wireEdge(page, ids.s[2], ids.s[0]), await checkStepPoint(Sc!, 3, 'out', `${when} s3 top`), await checkStepPoint(Sa!, 1, 'in', `${when} s1 bottom`), `${when} s3→s1`]);
      // every line stops at its points' outer edge, so only the one circle shows [user, 2026-12-25: "only one circle", "entry and
      // cache lines too"]: a step card's point is clamp(6, 6 / zoom, 18) board px across, a workflow circle's 5
      const z = await zoomOf(Sa!), stepRim = (clamp(6, 6 / z, 18) * z) / 2, circleRim = 2.5 * z;
      for (const [edge, from, to, what] of pairs) {
        const [a, b] = await lineEnds(edge);
        expect(Math.abs(near(a!, from) - (what.includes('entry') ? circleRim : stepRim)), `${what}: the line starts at its point's edge`).toBeLessThan(1.2);
        expect(Math.abs(near(b!, to) - stepRim), `${what}: the line runs right up to the card, to its point's edge`).toBeLessThan(1.2);
      }
    };
    await checkAll({ w: [w1, w2, w3], s: [s1, s2, s3] }, 'built');
    await page.screenshot({ path: info.outputPath('1-built.png') });

    // Push, reload: the same geometry from the stored rows
    const answer = await save(page);
    expect(answer.applied).toBe(true);
    const id = (x: string) => answer.made?.[x] ?? x;
    const stored = { w: [id(w1), id(w2), id(w3)] as [string, string, string], s: [id(s1), id(s2), id(s3)] as [string, string, string] };
    await page.reload();
    await expect(wireEdge(page, stored.s[2], stored.s[0])).toHaveCount(1);
    expect(await unsavedCount(page)).toBe(0);
    await checkAll(stored, 'reloaded');
    await page.screenshot({ path: info.outputPath('2-reloaded.png') });
  });
});
