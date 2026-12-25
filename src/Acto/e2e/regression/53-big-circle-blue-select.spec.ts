import type { Locator, Page } from '@playwright/test';
import { test, expect } from '../fixtures';
import {
  caNode, clickEmptyBoard, openAt, pickCache, pickEdge, pickStep, pickWorkflow, selbar, selectWorkflowAlone, stNode, toolbar, wfNode, wireEdge,
} from '../helpers';
import { seed } from '../seed';

// Regression 53 (user, 2026-12-25): every UI change of the day, checked on the real board.
//  U1  the workflow circle is 120 px and the node is just the circle (mock https://claude.ai/artifact/P8RwnWsNsE8VprAK3bEpTU)
//  U2  its name and run state sit inside it, centred ("the text is center alignment"); "running" / "stopped", no glyph or pill
//  U3  stacked workflows: each label lies inside its own circle, never in the gap towards the next one
//  U4  a long name is cut with "…" inside 84 px, the tooltip holds it whole, and a right-hand entry chevron clears it
//  U5  the 12 points sit on the circle's ring
//  U6  running: a dashed ring that turns (tri-spin), green on dev, pink on prod ("for prod spinner is pink"); still under
//      reduced motion; a stopped workflow has none
//  U7  a picked step, cache and workflow: a 2 px blue outline and a soft blue halo, on dev and prod, light and dark
//  U8  the single toolbar and the multi-selection bar are blue on dev and prod
//  U9  the pick-order numbers on cards, the workflow and wires are blue on dev and prod
// Running is faked by the live read only (nothing is started); the fixtures' guard refuses every write but e2e- rows.

const SEED = {
  steps: [
    { key: 'S1', name: 'e2e-u53-s1', at: { x: 320, y: 30 }, next: ['S2'] },
    { key: 'S2', name: 'e2e-u53-s2', at: { x: 320, y: 300 } },
    { key: 'S3', name: 'e2e-u53-s3', at: { x: 320, y: 450 } },
  ],
  caches: [{ key: 'C', name: 'e2e-u53-cache', at: { x: 680, y: 60 } }],
  workflows: [
    { key: 'R', name: 'e2e-u53-run', at: { x: 0, y: 0 }, entry: ['S1'], caches: ['C'] },
    { key: 'P', name: 'e2e-u53-stop', at: { x: 0, y: 130 }, entry: ['S2'] },
    { key: 'L', name: 'e2e-u53-a-very-long-workflow-name', at: { x: 0, y: 260 }, entry: ['S3'] },
  ],
} as const;

type Env = 'dev' | 'prod';
type Theme = 'light' | 'dark';
const WHITE = 'rgb(255, 255, 255)';
const INK = 'rgb(11, 13, 18)';
const BLUE: Record<Theme, { c: string; soft: string; on: string }> = {
  light: { c: 'rgb(37, 99, 235)', soft: 'rgba(37, 99, 235, 0.16)', on: WHITE },
  dark: { c: 'rgb(96, 165, 250)', soft: 'rgba(96, 165, 250, 0.26)', on: INK },
};
/** The running ring and the "running" word, per env and theme (tokens.css: --ring-run, --on-paper-run). */
const RUN: Record<Env, Record<Theme, { ring: string; ink: string }>> = {
  dev: { light: { ring: 'rgb(34, 197, 94)', ink: 'rgb(21, 128, 61)' }, dark: { ring: 'rgb(34, 197, 94)', ink: 'rgb(74, 222, 128)' } },
  prod: { light: { ring: 'rgb(255, 0, 114)', ink: 'rgb(194, 0, 90)' }, dark: { ring: 'rgb(255, 111, 174)', ink: 'rgb(255, 141, 192)' } },
};

const style = (l: Locator, prop: string) => l.first().evaluate((e, p) => getComputedStyle(e).getPropertyValue(p), prop);
const box = async (l: Locator) => (await l.first().boundingBox())!;
const inside = (a: { x: number; y: number; width: number; height: number }, b: { x: number; y: number; width: number; height: number }) =>
  a.x >= b.x - 0.5 && a.y >= b.y - 0.5 && a.x + a.width <= b.x + b.width + 0.5 && a.y + a.height <= b.y + b.height + 0.5;
const meets = (a: { x: number; y: number; width: number; height: number }, b: { x: number; y: number; width: number; height: number }) =>
  a.x < b.x + b.width && b.x < a.x + a.width && a.y < b.y + b.height && b.y < a.y + a.height;

async function open(page: Page, env: Env, theme: Theme, running: string) {
  await page.route('**/env/config', (r) => r.fulfill({ json: { env } }));
  await page.addInitScript((t) => localStorage.setItem('acto.theme', t), theme);
  // "running" by the live read alone (a read stub: nothing is started), as spec 8 does
  await page.routeWebSocket('**/api/hubs/liveness', (ws) => { ws.close(); });
  await page.route('**/api/v1/orchestration/live', async (route) => {
    if (route.request().method() !== 'GET') return route.fallback();
    const answer = await route.fetch();
    const real = (await answer.json().catch(() => [])) as string[];
    return route.fulfill({ response: answer, json: [...real, running] });
  });
  await openAt(page, { x: -30, y: -30 }, 1);
  await expect(page.locator('html')).toHaveAttribute('data-env', env);
  await expect(page.locator('html')).toHaveAttribute('data-theme', theme);
}

test('53 · U1–U6: the 120 px circle holds its centred name and state; stacked labels stay home; long names, points, spinner', async ({ page }) => {
  const id = await seed(SEED);
  await open(page, 'dev', 'light', id.R!);
  const [R, P, L] = [wfNode(page, id.R!), wfNode(page, id.P!), wfNode(page, id.L!)];
  await expect(R.locator('.tri-ring')).toHaveCount(1, { timeout: 20_000 });

  // U1: the node is the circle, 120 × 120 at zoom 1; the body's ring has r = 56
  for (const n of [R, P, L]) {
    const b = await box(n);
    expect(Math.round(b.width), 'node width').toBe(120);
    expect(Math.round(b.height), 'node height').toBe(120);
    expect(await n.locator('.tri-body').getAttribute('r')).toBe('56');
  }

  // U2: name and state inside the circle, centred on it, the name above the state; plain words, no pill
  for (const [n, word] of [[R, 'running'], [P, 'stopped'], [L, 'stopped']] as const) {
    const c = await box(n.locator('.tri-shape'));
    const cx = c.x + c.width / 2;
    const nm = await box(n.locator('.tri-nm')), st = await box(n.locator('.tri-st'));
    expect(inside(nm, c), 'name inside the circle').toBe(true);
    expect(inside(st, c), 'state inside the circle').toBe(true);
    expect(Math.abs(nm.x + nm.width / 2 - cx), 'name centred').toBeLessThanOrEqual(1.5);
    expect(Math.abs(st.x + st.width / 2 - cx), 'state centred').toBeLessThanOrEqual(1.5);
    expect(nm.y + nm.height, 'name above state').toBeLessThanOrEqual(st.y + 0.5);
    await expect(n.locator('.tri-st')).toHaveText(word);
    expect(await style(n.locator('.tri-st'), 'background-color'), 'no pill').toBe('rgba(0, 0, 0, 0)');
    expect(await style(n.locator('.tri-nm'), 'text-align')).toBe('center');
  }

  // U3: stacked 130 apart, each label is nearer its own circle than the next: it ends above the next node's top
  for (const [a, b] of [[R, P], [P, L]] as const) {
    const st = await box(a.locator('.tri-st')), next = await box(b);
    expect(st.y + st.height, 'label ends inside its own circle, above the next one').toBeLessThan(next.y);
  }

  // U4: the long name is cut inside 84 px, its tooltip holds it whole, and its entry chevron (right) does not touch it
  const lnm = L.locator('.tri-nm');
  await expect(lnm).toHaveAttribute('title', 'e2e-u53-a-very-long-workflow-name');
  const [cw, sw] = await lnm.evaluate((e) => [e.clientWidth, e.scrollWidth]);
  expect(cw).toBeLessThanOrEqual(84);
  expect(sw, 'the name overflows, so it is cut').toBeGreaterThan(cw);
  expect(await style(lnm, 'text-overflow')).toBe('ellipsis');
  const chev = L.locator('.pt-mark.out');
  await expect(chev).toHaveCount(1);
  expect(meets(await box(chev), await box(lnm)), 'the entry chevron clears the name').toBe(false);

  // U5: the 12 points sit on the body's ring (r 56, CIRCLE_GAP -4), all round
  await P.hover();
  const c = await box(P.locator('.tri-shape'));
  const handles = P.locator('.react-flow__handle');
  await expect(handles).toHaveCount(12);
  for (let i = 0; i < 12; i++) {
    const h = await box(handles.nth(i));
    const d = Math.hypot(h.x + h.width / 2 - (c.x + c.width / 2), h.y + h.height / 2 - (c.y + c.height / 2));
    expect(Math.abs(d - 56), `point p${i} on the ring`).toBeLessThanOrEqual(1.5);
  }

  // U6: only the running workflow has the dashed ring, and it turns; reduced motion holds it still
  await expect(P.locator('.tri-ring')).toHaveCount(0);
  await expect(L.locator('.tri-ring')).toHaveCount(0);
  const ring = R.locator('.tri-ring');
  expect(await style(ring, 'stroke-dasharray')).toMatch(/^8(px)?,\s*5(px)?$/);
  expect(await style(ring, 'animation-name')).toBe('tri-spin');
  expect(await style(ring, 'fill')).toBe('none');
  await page.emulateMedia({ reducedMotion: 'reduce' });
  expect(await style(ring, 'animation-name'), 'reduced motion: still').toBe('none');
  await page.emulateMedia({ reducedMotion: 'no-preference' });

  await test.info().attach('53-circles', { body: await page.screenshot(), contentType: 'image/png' });
});

for (const env of ['dev', 'prod'] as const) {
  for (const theme of ['light', 'dark'] as const) {
    test(`53 · U6–U9 ${env} ${theme}: spinner colour; blue picked step, cache, workflow; blue toolbars and pick numbers`, async ({ page }) => {
      const id = await seed(SEED);
      await open(page, env, theme, id.R!);
      const blue = BLUE[theme], run = RUN[env][theme];
      const R = wfNode(page, id.R!), P = wfNode(page, id.P!);
      await expect(R.locator('.tri-ring')).toHaveCount(1, { timeout: 20_000 });

      // U6: the spinner and the "running" word in the env's run colour
      expect(await style(R.locator('.tri-ring'), 'stroke'), 'spinner colour').toBe(run.ring);
      expect(await style(R.locator('.tri-st'), 'color'), '"running" colour').toBe(run.ink);

      // the name reads on its circle, running or stopped [user, 2026-12-26: a stopped one's was light on light in the dark theme]
      const lum = (c: string) => { const [r, g, b] = c.match(/[\d.]+/g)!.map(Number); return 0.2126 * r! + 0.7152 * g! + 0.0722 * b!; };
      for (const [n, node] of [['running', R], ['stopped', P]] as const) {
        const ink = lum(await style(node.locator('.tri-nm'), 'color')), fill = lum(await style(node.locator('.tri-body'), 'fill'));
        expect(Math.abs(fill - ink), `the ${n} workflow's name stands out from its circle`).toBeGreaterThan(120);
      }

      // U7 + U8: a picked workflow: 2 px blue line and a soft blue halo; its toolbar blue
      await selectWorkflowAlone(page, id.P!);
      expect(await style(P.locator('.tri-body'), 'stroke'), 'picked workflow line').toBe(blue.c);
      expect(await style(P.locator('.tri-body'), 'stroke-width')).toBe('2px');
      expect(await style(P.locator('.tri-halo'), 'display'), 'picked workflow halo shows').not.toBe('none');
      expect(await style(P.locator('.tri-halo'), 'fill'), 'picked workflow halo').toBe(blue.soft);
      await expect(toolbar(page, 'workflow')).toBeVisible();
      expect(await style(toolbar(page, 'workflow'), 'border-top-color'), 'workflow toolbar').toBe(blue.c);
      expect(await style(page.locator('.toolbar-arrow'), 'border-right-color'), 'toolbar arrow').toBe(blue.c);

      // U7 + U8: a picked step and a picked cache: blue border, a 1 px blue ring and a 5 px soft blue halo; toolbars blue
      const ring = new RegExp(`^${blue.c.replace(/[()]/g, '\\$&')} 0px 0px 0px 1px, ${blue.soft.replace(/[().]/g, '\\$&')} 0px 0px 0px 5px`);
      await clickEmptyBoard(page);
      await pickStep(page, id.S1!);
      const st = stNode(page, id.S1!).locator('.node.sel');
      await expect(st).toHaveCount(1);
      await expect.poll(() => style(st, 'box-shadow'), { message: 'picked step outline + halo' }).toMatch(ring);
      expect(await style(st, 'border-top-color'), 'picked step border').toBe(blue.c);
      expect(await style(toolbar(page, 'step'), 'border-top-color'), 'step toolbar').toBe(blue.c);
      await clickEmptyBoard(page);
      await pickCache(page, id.C!);
      const ca = caNode(page, id.C!).locator('.cache-chip.sel');
      await expect(ca).toHaveCount(1);
      await expect.poll(() => style(ca, 'box-shadow'), { message: 'picked cache outline + halo' }).toMatch(ring);
      expect(await style(ca, 'border-top-color'), 'picked cache border').toBe(blue.c);
      expect(await style(toolbar(page, 'cache'), 'border-top-color'), 'cache toolbar').toBe(blue.c);

      // U8 + U9: many picks (a workflow, two steps, a wire; the workflow first, as rules.spec: a plain click on a circle keeps
      // picked steps but drops a picked wire): the bar, its pill and every pick number blue
      await clickEmptyBoard(page);
      await pickWorkflow(page, id.P!);
      await pickStep(page, id.S1!, true);
      await pickStep(page, id.S2!, true);
      await pickEdge(page, wireEdge(page, id.S1!, id.S2!), true);
      await expect(selbar(page)).toBeVisible();
      expect(await style(selbar(page), 'border-top-color'), 'selection bar').toBe(blue.c);
      const pill = selbar(page).locator('.selbar-pill');
      expect([await style(pill, 'background-color'), await style(pill, 'color')], 'selection pill').toEqual([blue.c, blue.on]);
      const nos = page.locator('.react-flow .pick-no');
      await expect(nos).toHaveCount(4);
      await expect(page.locator('.pick-wire .pick-no'), 'a number on the wire').toHaveCount(1);
      await expect(P.locator('.pick-no'), 'a number on the workflow').toHaveCount(1);
      for (let i = 0; i < 4; i++) {
        expect([await style(nos.nth(i), 'background-color'), await style(nos.nth(i), 'color')], `pick number ${i + 1}`).toEqual([blue.c, blue.on]);
      }
      await test.info().attach(`53-${env}-${theme}`, { body: await page.screenshot(), contentType: 'image/png' });
    });
  }
}
