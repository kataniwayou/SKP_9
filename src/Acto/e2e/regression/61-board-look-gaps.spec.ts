import type { Locator, Page } from '@playwright/test';
import { test, expect } from '../fixtures';
import {
  caNode, cacheEdge, captureDiagram, clickEmptyBoard, field, openAt, pickCache, pickEdge, pickStep, save, selbar, selectWorkflowAlone, stNode, toolbar,
  wfNode, wireEdge,
} from '../helpers';
import { seed } from '../seed';

// Regression 61: the 2026-12-25/26 changes that only unit tests (or CSS text checks) pinned, measured on the real board.
//  G1  every Copy button (step, workflow, cache, selection bar): ✓ over a ghosted "Copy" for 2 s, no width jump (671e4406, b428d7b6)
//  G2  a wire into a Never step is broken near that step with pink cut marks; any other wire is whole (67065305)
//  G3  a stopped workflow's name reads in the dark theme (c492e87d)
//  G4  every card's name is centred (23a1f9ad); names are Inter Tight Regular 14 px; the grid is 2 px dots every 20 px (234cb109)
//  G5  zoomed out: full card from 30 %, name only below; edge chevrons hidden below 70 %; the name stays inside the card (a8d5502f…1c611282)
//  G6  a line's toolbar tip ends just above the line (5a9fe54b), and the bar clears the end's drag dot (234cb109)
//  G7  the published diagram draws cache lines as round dots (b4277dc5)
//  G8  a step point's grab zone keeps its reach on screen as the board zooms out, and leaves the card's middle to the card
// Nothing is started; the fixtures' guard refuses every write but e2e- rows.

const SEED = {
  steps: [
    { key: 'A', name: 'e2e-g61-a', at: { x: 260, y: 60 }, next: ['B', 'N'] },
    { key: 'B', name: 'e2e-g61-b', at: { x: 620, y: 60 } },
    { key: 'N', name: 'e2e-g61-never', at: { x: 620, y: 300 }, condition: 5 },
  ],
  caches: [{ key: 'C', name: 'e2e-g61-cache', at: { x: 260, y: 320 } }],
  workflows: [{ key: 'W', name: 'e2e-g61-w', at: { x: 0, y: 40 }, entry: ['A'], caches: ['C'] }],
} as const;

const NEVER = 'rgb(219, 39, 119)';
const css = (l: Locator, prop: string) => l.first().evaluate((e, p) => getComputedStyle(e).getPropertyValue(p), prop);
const box = async (l: Locator) => (await l.first().boundingBox())!;
const midX = (b: { x: number; width: number }) => b.x + b.width / 2;

/** The text's own rectangle (not its box), so "centred" means the words, not a stretched span. */
const textBox = (l: Locator) => l.first().evaluate((e) => {
  const r = document.createRange(); r.selectNodeContents(e);
  const b = r.getBoundingClientRect();
  return { x: b.x, y: b.y, width: b.width, height: b.height };
});

async function dark(page: Page) { await page.addInitScript(() => localStorage.setItem('acto.theme', 'dark')); }

/** WCAG contrast of two rgb() colours. */
function contrast(a: string, b: string) {
  const lum = (c: string) => {
    const [r, g, bl] = c.match(/[\d.]+/g)!.slice(0, 3).map(Number).map((v) => { const s = v / 255; return s <= 0.04045 ? s / 12.92 : ((s + 0.055) / 1.055) ** 2.4; });
    return 0.2126 * r! + 0.7152 * g! + 0.0722 * bl!;
  };
  const [hi, lo] = [lum(a), lum(b)].sort((x, y) => y - x);
  return (hi! + 0.05) / (lo! + 0.05);
}

test('61 · G1: every Copy button shows ✓ over a ghosted label for 2 s, then Copy again, and keeps its width', async ({ page }) => {
  const id = await seed(SEED);
  await openAt(page, { x: -30, y: -30 });
  const check = async (bar: Locator, what: string) => {
    const btn = bar.locator('.copy-btn');
    await expect(btn, what).toHaveCount(1);
    await expect(btn.locator('.copy-ok'), `${what}: no ✓ before a copy`).toHaveCount(0);
    const w = (await box(btn)).width;
    // timed in the page, so Playwright's own delays do not count
    const shown = btn.evaluate((b) => new Promise<number>((done) => {
      let t0 = 0;
      const mo = new MutationObserver(() => {
        const on = !!b.querySelector('.copy-ok');
        if (on && !t0) t0 = performance.now();
        if (!on && t0) { mo.disconnect(); done(performance.now() - t0); }
      });
      mo.observe(b, { childList: true, subtree: true });
    }));
    await btn.click();
    await expect(btn.locator('.copy-ok'), what).toHaveText('✓');
    await expect(btn, `${what}: said aloud`).toHaveAttribute('aria-label', 'Copied');
    await expect(btn.locator('.copy-label'), `${what}: the word stays`).toHaveText('Copy');
    await expect.poll(() => css(btn.locator('.copy-label'), 'opacity'), { message: `${what}: ghosted` }).toBe('0.25');
    expect(Math.abs((await box(btn)).width - w), `${what}: no jump`).toBeLessThanOrEqual(0.5);
    const ms = await shown;
    expect(ms, `${what}: ✓ for 2 s`).toBeGreaterThan(1800);
    expect(ms, `${what}: ✓ for 2 s`).toBeLessThan(2600);
    await expect(btn).not.toHaveAttribute('aria-label', 'Copied');
    await expect.poll(() => css(btn.locator('.copy-label'), 'opacity')).toBe('1');
  };
  await pickStep(page, id.A!);
  await check(toolbar(page, 'step'), 'step');
  await clickEmptyBoard(page);
  await selectWorkflowAlone(page, id.W!);
  await check(toolbar(page, 'workflow'), 'workflow');
  await clickEmptyBoard(page);
  await pickCache(page, id.C!);
  await check(toolbar(page, 'cache'), 'cache');
  await clickEmptyBoard(page);
  await pickStep(page, id.A!);
  await pickStep(page, id.B!, true);
  await check(selbar(page), 'selection bar');
});

test('61 · G2: a wire into a Never step is broken with pink cut marks near that step; the other wire is whole', async ({ page }) => {
  const id = await seed(SEED);
  await openAt(page, { x: -30, y: -30 });
  const never = wireEdge(page, id.A!, id.N!), whole = wireEdge(page, id.A!, id.B!);
  await expect(never.locator('.entry-cut.frozen')).toHaveCount(1);
  expect(await css(never.locator('.entry-cut'), 'stroke')).toBe(NEVER);
  expect(await css(never.locator('path.wire'), 'stroke-dasharray')).toMatch(/^[\d.]+px, 12px, [\d.]+px$/);
  expect(await css(never.locator('path.wire'), 'opacity')).toBe('0.45');
  const cut = await box(never.locator('.entry-cut')), n = await box(stNode(page, id.N!)), a = await box(stNode(page, id.A!));
  const gap = (b: { x: number; y: number; width: number; height: number }) => {
    const x = midX(cut), y = cut.y + cut.height / 2;
    return Math.hypot(Math.max(b.x - x, 0, x - b.x - b.width), Math.max(b.y - y, 0, y - b.y - b.height));
  };
  expect(gap(n), 'the break is by the Never step, not the one before').toBeLessThan(gap(a));
  // the control: a wire that can fire has no break
  await expect(whole.locator('.entry-cut')).toHaveCount(0);
  expect(await css(whole.locator('path.wire'), 'stroke-dasharray')).toBe('none');
  expect(await css(whole.locator('path.wire'), 'opacity')).toBe('1');
});

for (const theme of ['light', 'dark'] as const) {
  test(`61 · G3–G4 ${theme}: names read, are centred, and wear Inter Tight 14 px; the grid is 2 px dots`, async ({ page }) => {
    const id = await seed(SEED);
    if (theme === 'dark') await dark(page);
    await openAt(page, { x: -30, y: -30 });
    await expect(page.locator('html')).toHaveAttribute('data-theme', theme);

    // G3: the stopped workflow's name against its circle, WCAG AA for text
    const nm = wfNode(page, id.W!).locator('.tri-nm');
    await expect(wfNode(page, id.W!).locator('.tri-st')).toHaveText('stopped');
    const c = contrast(await css(nm, 'color'), await css(wfNode(page, id.W!).locator('.tri-body'), 'fill'));
    expect(c, 'stopped name against its circle').toBeGreaterThanOrEqual(4.5);

    // G4: centred names; a step's inside its card, the cache's icon and name as one group
    const step = await box(stNode(page, id.A!)), sn = await textBox(stNode(page, id.A!).locator('.sn'));
    expect(Math.abs(midX(sn) - midX(step)), 'step name centred').toBeLessThanOrEqual(2);
    const chip = await box(caNode(page, id.C!).locator('.cache-chip'));
    const ico = await box(caNode(page, id.C!).locator('.cache-ico')), cn = await textBox(caNode(page, id.C!).locator('.cache-nm'));
    expect(Math.abs((ico.x + cn.x + cn.width) / 2 - midX(chip)), 'cache icon and name centred').toBeLessThanOrEqual(3);
    for (const l of [stNode(page, id.A!).locator('.sn'), nm]) {
      expect(await css(l, 'font-family')).toMatch(/^"?Inter Tight/);
      expect(await css(l, 'font-size')).toBe('14px');
      expect(await css(l, 'font-weight')).toBe('400');
    }
    expect(await page.evaluate(() => document.fonts.check('400 14px "Inter Tight"')), 'the font itself is loaded').toBe(true);

    const grid = await page.locator('.react-flow__background').first().evaluate((e) => {
      const p = e.querySelector('pattern')!, d = p.querySelector('circle')!;
      return { gap: Number(p.getAttribute('width')), r: Number(d.getAttribute('r')) };
    });
    expect(grid).toEqual({ gap: 20, r: 1 });
    await test.info().attach(`61-${theme}`, { body: await page.screenshot(), contentType: 'image/png' });
  });
}

test('61 · G5: zoomed out, the full card holds from 30 %, name only below; edge chevrons go below 70 %', async ({ page }) => {
  const id = await seed(SEED);
  for (const [zoom, header, edges] of [[1, true, true], [0.5, true, false], [0.31, true, false], [0.28, false, false]] as const) {
    await page.addInitScript(() => sessionStorage.removeItem('e2e.view'));
    await openAt(page, { x: -30, y: -30 }, zoom);
    const card = stNode(page, id.A!);
    await expect(card).toBeVisible();
    const at = `at ${zoom}`;
    await expect(page.locator('.board:not(.pane)'), at).toHaveClass(zoom < 0.3 ? /\bfar\b/ : /^(?!.*\bfar\b)/);
    if (header) await expect(card.locator('.bn-header'), at).toBeVisible(); else await expect(card.locator('.bn-header'), at).toBeHidden();
    // B's entered side is its left: that chevron stays at every zoom
    await expect(stNode(page, id.B!).locator('.pt-mark.s2'), `${at}: a side chevron stays`).toBeVisible();
    for (const m of await page.locator('.node .pt-mark.s1, .node .pt-mark.s3').all()) {
      if (edges) await expect(m, at).toBeVisible(); else await expect(m, at).toBeHidden();
    }
    const c = await box(card), n = await textBox(card.locator('.sn'));
    expect(n.x >= c.x && n.x + n.width <= c.x + c.width && n.y >= c.y && n.y + n.height <= c.y + c.height, `${at}: the name is inside the card`).toBe(true);
    await test.info().attach(`61-zoom-${zoom}`, { body: await page.screenshot(), contentType: 'image/png' });
  }
});

test('61 · G6: a picked line\'s toolbar tip ends just above the line; on a short line the bar rises clear of the dot that moves its end', async ({ page }) => {
  const id = await seed({
    steps: [
      { key: 'A', name: 'e2e-g61-a', at: { x: 180, y: 60 }, next: ['L'] }, { key: 'L', name: 'e2e-g61-long', at: { x: 690, y: 60 } },
      { key: 'C', name: 'e2e-g61-c', at: { x: 180, y: 260 }, next: ['S'] }, { key: 'S', name: 'e2e-g61-short', at: { x: 480, y: 260 } },
    ],
    workflows: [{ key: 'W', name: 'e2e-g61-w', at: { x: 0, y: 40 }, entry: ['A', 'C'] }],
  });
  await openAt(page, { x: -30, y: -30 });
  /** Screen px from the arrow's tip down to the line under it. */
  const tipOver = async (edge: Locator) => {
    const tip = await box(toolbar(page, 'wire').locator('.toolbar-arrow'));
    const y = await edge.locator('path.wire').evaluate((el, x) => {
      const p = el as SVGPathElement, m = p.getScreenCTM()!, n = p.getTotalLength();
      let best = { d: Infinity, y: 0 };
      for (let i = 0; i <= 400; i++) {
        const q = p.getPointAtLength((n * i) / 400), sx = q.x * m.a + q.y * m.c + m.e;
        if (Math.abs(sx - x) < best.d) best = { d: Math.abs(sx - x), y: q.x * m.b + q.y * m.d + m.f };
      }
      return best.y;
    }, midX(tip));
    return y - (tip.y + tip.height);
  };
  const long = wireEdge(page, id.A!, id.L!), short = wireEdge(page, id.C!, id.S!);
  await pickEdge(page, long);
  const over = await tipOver(long);
  expect(over, 'the tip is above the line').toBeGreaterThan(0);
  expect(over, 'and close to it').toBeLessThan(8);
  await clickEmptyBoard(page);
  await pickEdge(page, short);
  expect(await tipOver(short), 'above the short line too').toBeGreaterThan(0);
  const bar = await box(toolbar(page, 'wire'));
  await expect(short.locator('.line-knob')).toHaveCount(2);
  for (const i of [0, 1]) {
    const knob = await box(short.locator('.line-knob').nth(i));
    const apart = knob.x >= bar.x + bar.width || knob.x + knob.width <= bar.x || knob.y >= bar.y + bar.height || knob.y + knob.height <= bar.y;
    expect(apart, `the bar does not cover the ${i ? 'end' : 'start'} dot`).toBe(true);
  }
  await test.info().attach('61-tip', { body: await page.screenshot(), contentType: 'image/png' });
});

test('61 · G7: the published diagram draws a cache line as round dots, as the board does', async ({ page }) => {
  const id = await seed(SEED);
  await openAt(page, { x: -30, y: -30 });
  const line = cacheEdge(page, id.W!, id.C!).locator('.cache-line');
  expect(await css(line, 'stroke-linecap')).toBe('round');
  expect(await css(line, 'stroke-dasharray')).toMatch(/^0(px)?, /);
  await selectWorkflowAlone(page, id.W!);
  await field(page, 'Name').fill('e2e-g61-w2');
  const svg = await captureDiagram(page, id.W!, () => save(page));
  const round = await page.evaluate((s) => [...new DOMParser().parseFromString(s, 'image/svg+xml').querySelectorAll('path')]
    .filter((p) => p.getAttribute('stroke-linecap') === 'round' && /^0[ ,]/.test(p.getAttribute('stroke-dasharray') ?? '')).length, svg);
  expect(round, 'one cache line, in dots').toBe(1);
});

test('61 · G8: a step point\'s grab zone reaches as far past the point at 30 % as at 100 %; the card still takes a press on its name', async ({ page }) => {
  const id = await seed({ steps: [{ key: 'A', name: 'e2e-g61-a', at: { x: 300, y: 300 } }], workflows: [{ key: 'W', name: 'e2e-g61-w', at: { x: 0, y: 0 }, entry: ['A'] }] });
  for (const zoom of [1, 0.5, 0.36, 0.3]) {
    await page.addInitScript(() => sessionStorage.removeItem('e2e.view'));
    await openAt(page, { x: 0, y: 0 }, zoom);
    const card = stNode(page, id.A!);
    await card.locator('.sn').hover();
    await page.waitForTimeout(300); // the points grow on hover (.12 s)
    // screen px from the bottom point's centre, sideways, that still grab it
    const r = await card.evaluate((e) => {
      const h = e.querySelector('.react-flow__handle[data-handleid="p1"]')!, b = h.getBoundingClientRect(), cx = b.x + b.width / 2, cy = b.y + b.height / 2;
      let side = 0;
      while (side < 40 && document.elementFromPoint(cx + side, cy) === h) side += 0.25;
      const n = e.querySelector('.sn')!.getBoundingClientRect(), on = document.elementFromPoint(n.x + n.width / 2, n.y + n.height / 2);
      return { side, radius: b.width / 2, name: !!on && !on.closest('.react-flow__handle') };
    });
    expect(r.side, `at ${zoom}: reach sideways, point radius ${r.radius}`).toBeGreaterThan(8);
    expect(r.side / r.radius, `at ${zoom}: about three times the point`).toBeGreaterThan(2.5);
    expect(r.name, `at ${zoom}: the name is the card's`).toBe(true);
  }
});
