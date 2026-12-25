import { execFileSync } from 'node:child_process';
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { resolve } from 'node:path';
import type { Locator, Page } from '@playwright/test';
import { test, expect } from '../fixtures';
import { openFitted } from '../helpers';

// Regression 52 (plan docs/superpowers/plans/2026-12-25-acto-cleanup-and-regression-since-12-17.md, Task 6): the deployed Acto
// pod (kubectl -n skp port-forward svc/acto 18083:80, or ACTO_DEPLOYED) is the build of this source, and shows the changes since
// 2026-12-17 on the real board. Read-only: it never seeds, and every write the page tries fails the test (beside the fixture guard).
//   A        the pod serves the bundle `vite build` makes from this source (and the same reader refuses a made-up bundle name)
//   B (C2)   the accent is dev green in light and dark from the pod's own /env/config (and reads pink when that answer says prod)
//   C (C1)   top-bar buttons are the narrow ones: 7 px side padding
//   D (C15, C16) cards wear the conic-gradient frame and the heart badge; used points are 5 px hollow rings, unused ones hidden
// Evidence: test-results/regression-52-evidence.json.

const POD = process.env.ACTO_DEPLOYED ?? 'http://localhost:18083';
test.use({ baseURL: POD });

const evidence: Record<string, unknown> = { pod: POD };
const writeEvidence = () => {
  const dir = resolve(process.cwd(), 'test-results');
  mkdirSync(dir, { recursive: true });
  writeFileSync(resolve(dir, 'regression-52-evidence.json'), JSON.stringify(evidence, null, 2));
};
test.afterAll(writeEvidence);

/** Any write the page tries against the pod: aborted and recorded (this spec writes nothing at all). */
async function readOnly(page: Page) {
  const writes: string[] = [];
  await page.route('**/*', (r) => {
    const m = r.request().method();
    if (m === 'GET' || m === 'HEAD' || m === 'OPTIONS') return r.fallback();
    writes.push(`${m} ${new URL(r.request().url()).pathname}`);
    return r.abort();
  });
  return writes;
}
const style = (l: Locator, prop: string) => l.first().evaluate((e, p) => getComputedStyle(e).getPropertyValue(p), prop);
const bundleOf = (html: string) => /src="\/assets\/(index-[\w-]+\.js)"/.exec(html)?.[1] ?? null;

const GREEN = { light: 'rgb(5, 135, 95)', dark: 'rgb(62, 224, 166)' } as const;
const PINK = { light: 'rgb(255, 0, 114)', dark: 'rgb(255, 111, 174)' } as const;

test.describe('52 · the deployed pod', () => {
  test('A · the pod serves the bundle built from this source', async ({ request }, info) => {
    const served = bundleOf(await (await request.get(`${POD}/`)).text());
    expect(served, 'the pod names a bundle').not.toBeNull();
    const out = info.outputPath('build');
    execFileSync(process.execPath, [resolve('node_modules/vite/bin/vite.js'), 'build', '--outDir', out, '--emptyOutDir', '--logLevel', 'error'],
      { cwd: process.cwd(), stdio: 'pipe' });
    const built = bundleOf(readFileSync(resolve(out, 'index.html'), 'utf8'));
    evidence.bundle = { served, built };
    expect(built, 'the deployed bundle is the one this source builds (redeploy if not)').toBe(served);
    const js = await request.get(`${POD}/assets/${served}`);
    expect(js.status()).toBe(200);
    expect(js.headers()['content-type'] ?? '', 'the bundle is served as JavaScript').toMatch(/javascript/);
    // false positive: a made-up name is not served as JavaScript (an SPA fallback would answer HTML)
    const fake = await request.get(`${POD}/assets/index-NOTABUILD.js`);
    evidence.fakeBundle = { status: fake.status(), type: fake.headers()['content-type'] ?? null };
    expect(fake.status() === 200 && /javascript/.test(fake.headers()['content-type'] ?? ''), 'a made-up bundle is refused').toBe(false);
  });

  for (const theme of ['light', 'dark'] as const) {
    test(`B · the accent is dev green (${theme}) from the pod's own environment; pink when it says prod`, async ({ page }) => {
      const writes = await readOnly(page);
      await page.addInitScript((t) => localStorage.setItem('acto.theme', t), theme);
      await openFitted(page);
      await expect(page.locator('html')).toHaveAttribute('data-theme', theme);
      await expect(page.locator('html')).toHaveAttribute('data-env', 'dev');
      const brand = await style(page.locator('.brand span'), 'color');
      const tag = (await page.locator('.env-tag').textContent())?.trim();
      expect(brand, 'the o in Acto').toBe(GREEN[theme]);
      expect(tag?.toLowerCase()).toBe('dev');
      // false positive: the same reader on the same pod says pink once the environment answer says prod
      await page.unroute('**/*');
      const w2 = await readOnly(page);
      await page.route('**/env/config', (r) => r.fulfill({ json: { env: 'prod' } }));
      await page.reload();
      await expect(page.locator('html')).toHaveAttribute('data-env', 'prod');
      const prodBrand = await style(page.locator('.brand span'), 'color');
      expect(prodBrand, 'the reader can say no').toBe(PINK[theme]);
      evidence[`accent-${theme}`] = { dev: brand, tag, fakedProd: prodBrand };
      expect([...writes, ...w2], 'writes tried against the pod').toEqual([]);
    });
  }

  test('C · the top bar\'s buttons are the narrow ones (7 px side padding)', async ({ page }) => {
    const writes = await readOnly(page);
    await openFitted(page);
    const buttons = page.locator('.topbar .tb-b:not(.changes-menu)');
    const n = await buttons.count();
    expect(n, 'top-bar buttons found').toBeGreaterThanOrEqual(3);
    const pads = await buttons.evaluateAll((els) => els.map((e) => {
      const s = getComputedStyle(e); return `${s.paddingLeft} ${s.paddingRight}`;
    }));
    evidence.topbarPadding = pads;
    for (const p of pads) expect(p, 'was 10 px before 12-20').toBe('7px 7px');
    expect(writes).toEqual([]);
  });

  test('D · cards: React Flow thin border, heart badge; used points 5 px hollow rings, unused hidden', async ({ page }, info) => {
    const writes = await readOnly(page);
    await openFitted(page);
    await page.mouse.move(2, 2);          // nothing hovered: points at rest
    await page.waitForTimeout(300);
    const cards = page.locator('.board .react-flow__node .node');
    const nCards = await cards.count();
    expect(nCards, 'step cards on the real board').toBeGreaterThanOrEqual(3);
    // the React Flow card style since 12-25 (8ee94cd0): a 1 px border (0.8 px under 125 % display scaling) in the step colour, no gradient frame
    const frames = await cards.evaluateAll((els) => els.map((e) => { const s = getComputedStyle(e); return `${s.backgroundImage}|${s.borderTopStyle}|${parseFloat(s.borderTopWidth) > 0 && parseFloat(s.borderTopWidth) <= 1 ? 'thin' : s.borderTopWidth}`; }));
    expect(frames.filter((f) => f.includes('conic-gradient') || !f.endsWith('|solid|thin')), 'every card has the thin border, no gradient frame').toEqual([]);
    const hearts = await page.locator('.board .node .heart-badge .health-dot').count();
    expect(hearts, 'every card carries its heart badge').toBe(nCards);

    const used = page.locator('.board .react-flow__node .react-flow__handle.port.used');
    const nUsed = await used.count();
    expect(nUsed, 'used points on the real board (lines end on them)').toBeGreaterThanOrEqual(3);
    const rings = await used.evaluateAll((els) => els.map((e) => {
      const s = getComputedStyle(e);
      // the ring is an SVG circle (PointRing) since 2026-12-25: a CSS border rendered flat-sided at these sizes
      const c = e.querySelector('.pt-ring circle'); const cs = c ? getComputedStyle(c) : null;
      const b = e.getBoundingClientRect();
      return { sw: b.width, sh: b.height, w: s.width, h: s.height, op: s.opacity, radius: s.borderTopLeftRadius, border: `${cs ? 'solid' : 'none'} ${cs?.strokeWidth ?? '0'}`, bg: cs?.fill ?? '', line: cs?.stroke ?? '' };
    }));
    const paper = await page.evaluate(() => getComputedStyle(document.querySelector('.board')!).getPropertyValue('--paper').trim());
    for (const r of rings) {
      // on screen: 5 px on a cache or circle, 6 px on a step (6 px / zoom, clamped 6–18 board px, since 12-25), so 6 px or less far out
      expect(r.sw, 'a used point is small on screen').toBeGreaterThan(1);
      expect(r.sw, 'a used point is small on screen').toBeLessThanOrEqual(6.5);
      expect(Math.abs(r.sw - r.sh), 'round').toBeLessThan(0.5);
      expect(r.op, 'a used point shows at rest').toBe('1');
      expect(r.radius).toBe('50%');
      // the circle's stroke, --pt-bw in board.css (1 px; a step's 1 → 2.4 px with the zoom)
      const [bs, bw] = r.border.split(' ');
      expect(bs, 'a ring, not a filled dot').toBe('solid');
      expect(parseFloat(bw!), 'a thin ring').toBeGreaterThan(0.5);
      expect(parseFloat(bw!), 'a thin ring').toBeLessThanOrEqual(2.4);
      expect(r.line, 'the ring is in another colour than its fill').not.toBe(r.bg);
    }
    // false positive: the same reader finds hidden points, the unused ones
    const unused = page.locator('.board .node').locator('xpath=..').locator('.react-flow__handle.port:not(.used)');
    const hidden = await unused.evaluateAll((els) => els.filter((e) => getComputedStyle(e).opacity === '0').length);
    expect(hidden, 'unused points are hidden at rest').toBeGreaterThan(0);
    evidence.look = { cards: nCards, frames: frames.slice(0, 3), hearts, usedPoints: nUsed, hiddenUnused: hidden, paper, sample: rings.slice(0, 3) };
    await page.screenshot({ path: info.outputPath('pod-board.png') });
    expect(writes).toEqual([]);
  });
});
