import type { Locator, Page } from '@playwright/test';
import { test, expect } from '../fixtures';
import {
  clickEmptyBoard, field, inspector, openAt, pickStep, saveButton, selbar, selectWorkflowAlone, stNode, tab, wfNode,
} from '../helpers';
import { seed } from '../seed';
import { openShow, closeShow, setShown, showButton, showPop } from '../showMenu';
import { openLayers, closeLayers, metricsTick } from '../layersMenu';
import { changeLine, closeChanges, openChanges } from '../changesMenu';

// Regression 35 (user, 2026-12-17; mock https://claude.ai/artifact/JDHkxyDwDu77xWSRzw6He5): the accent follows the
// deployment (ACTO_ENV via /env/config, faked here): emerald on dev, pink on prod, pink with none (the Vite server). Dark mode
// has stronger page tints and dark words on the bright accent fills. Every pane is checked on its real items, in the six
// environment × theme combinations; a screenshot of each is attached to the result.

const SEED = {
  steps: [
    { key: 'S1', name: 'e2e-env-s1', at: { x: 100, y: 40 } },
    { key: 'S2', name: 'e2e-env-s2', at: { x: 400, y: 40 } },
  ],
  workflows: [{ key: 'W', name: 'e2e-env-wf', at: { x: 250, y: 260 }, entry: ['S1'] }],
} as const;

const WHITE = 'rgb(255, 255, 255)';
const INK = 'rgb(11, 13, 18)';
/** A picked card, cache or workflow and the toolbars: one blue on dev, prod and no env [user, 2026-12-25]. */
const BLUE: Record<Theme, { c: string; on: string }> = { light: { c: 'rgb(37, 99, 235)', on: WHITE }, dark: { c: 'rgb(96, 165, 250)', on: INK } };
type Env = 'dev' | 'prod' | null;
type Theme = 'light' | 'dark';
interface Look { page: string; accent: string; solid: string; soft: string; onAccent: string; tag: string | null; tagBg?: string }
const LOOKS: Record<string, Look> = {
  'dev light': { page: 'rgb(227, 239, 233)', accent: 'rgb(5, 135, 95)', solid: 'rgb(4, 104, 74)', soft: 'rgba(5, 135, 95, 0.14)', onAccent: WHITE, tag: 'rgb(30, 107, 79)' },
  // dark: stronger tints, the tag filled with the accent under dark letters [user, 2026-12-20, option A]
  'dev dark': { page: 'rgb(36, 86, 65)', accent: 'rgb(62, 224, 166)', solid: 'rgb(4, 120, 87)', soft: 'rgba(62, 224, 166, 0.24)', onAccent: INK, tag: 'rgb(6, 40, 27)', tagBg: 'rgb(62, 224, 166)' },
  'prod light': { page: 'rgb(246, 226, 228)', accent: 'rgb(255, 0, 114)', solid: 'rgb(229, 0, 106)', soft: 'rgba(255, 0, 114, 0.14)', onAccent: WHITE, tag: 'rgb(163, 24, 46)' },
  'prod dark': { page: 'rgb(99, 41, 70)', accent: 'rgb(255, 111, 174)', solid: 'rgb(214, 0, 95)', soft: 'rgba(255, 111, 174, 0.26)', onAccent: INK, tag: 'rgb(42, 7, 22)', tagBg: 'rgb(255, 111, 174)' },
  'none light': { page: 'rgb(243, 244, 247)', accent: 'rgb(255, 0, 114)', solid: 'rgb(229, 0, 106)', soft: 'rgba(255, 0, 114, 0.14)', onAccent: WHITE, tag: null },
  'none dark': { page: 'rgb(39, 43, 52)', accent: 'rgb(255, 77, 154)', solid: 'rgb(214, 0, 95)', soft: 'rgba(255, 77, 154, 0.18)', onAccent: WHITE, tag: null },
};

const style = (l: Locator, prop: string, pseudo?: string) =>
  l.first().evaluate((e, [p, ps]) => getComputedStyle(e, ps ?? null).getPropertyValue(p!), [prop, pseudo] as const);
const fill = async (l: Locator) => ({ bg: await style(l, 'background-color'), fg: await style(l, 'color') });

async function open(page: Page, env: Env, theme: Theme) {
  await page.route('**/env/config', (r) => (env ? r.fulfill({ json: { env } }) : r.fulfill({ status: 404, body: '' })));
  await page.addInitScript((t) => localStorage.setItem('acto.theme', t), theme);
  await openAt(page, { x: 0, y: 0 }, 0.8);
  await expect(page.locator('html')).toHaveAttribute('data-theme', theme);
  if (env) await expect(page.locator('html')).toHaveAttribute('data-env', env);
  else await expect(page.locator('html')).not.toHaveAttribute('data-env', /./);
}

for (const env of ['dev', 'prod', null] as const) {
  for (const theme of ['light', 'dark'] as const) {
    const name = `${env ?? 'none'} ${theme}`;
    test(`35 · ${name}: every pane's accent items in the environment's colour`, async ({ page }) => {
      const look = LOOKS[name]!;
      const id = await seed(SEED);
      await open(page, env, theme);

      // page and top bar: the tint, the tag, the o in Acto
      expect(await style(page.locator('body'), 'background-color'), 'page tint').toBe(look.page);
      if (look.tag) expect(await style(page.locator('.env-tag'), 'color'), 'environment tag').toBe(look.tag);
      else await expect(page.locator('.env-tag')).toHaveCount(0);
      if (look.tagBg) expect(await style(page.locator('.env-tag'), 'background-color'), 'environment tag fill').toBe(look.tagBg);
      expect(await style(page.locator('.brand span'), 'color'), 'the o in Acto').toBe(look.accent);

      // menus: Show ▾ and Layers ▾ checkboxes and links; Show ▾ tinted once something is hidden
      await openShow(page);
      expect(await style(showPop(page).locator('input[type=checkbox]'), 'accent-color'), 'Show ▾ checkbox').toBe(look.accent);
      expect(await style(showPop(page).locator('.link'), 'color'), 'Show ▾ link').toBe(look.accent);
      await closeShow(page);
      await openLayers(page);
      expect(await style(metricsTick(page), 'accent-color'), 'Layers ▾ checkbox').toBe(look.accent);
      await closeLayers(page);

      // toolbox: the Workflow tool is its circle since 12-24 (be80af28); hovered, the ring turns the accent
      const wfTool = page.locator('[data-panel="toolbox"] .wf-tool');
      await wfTool.hover();
      await expect.poll(() => style(wfTool.locator('.tri-body'), 'stroke'), { message: 'toolbox Workflow circle, hovered' }).toBe(look.accent);
      await page.mouse.move(5, 5);

      // board: a picked step, two picks (badges, the bar and its pill), the first workflow's hue
      await pickStep(page, id.S1!);
      // a picked card wears the blue outline and halo since 12-25, the same on every env, never the accent
      const picked = stNode(page, id.S1!).locator('.node.sel');
      await expect.poll(() => style(picked, 'box-shadow'), { message: 'picked step: a 1 px blue ring outside its border (after the hover transition)' }).toMatch(/0px 0px 0px 1px/);
      const band = /^(rgba?\([^)]*\)) 0px 0px 0px 1px/.exec(await style(picked, 'box-shadow'))?.[1] ?? '';
      const rgbOf = (c: string) => c.replace(/^rgba?\(/, '').split(',').slice(0, 3).map((x) => x.trim()).join(',');
      expect(band, 'picked step: the halo band is read').not.toBe('');
      expect(rgbOf(band), 'picked step: the halo is not the accent').not.toBe(rgbOf(look.accent));
      expect(band, 'picked step: the ring is the blue').toBe(BLUE[theme].c);
      await pickStep(page, id.S2!, true);
      await expect(selbar(page)).toBeVisible();
      expect(await style(selbar(page), 'border-top-color'), 'selection bar: the blue').toBe(BLUE[theme].c);
      expect(await fill(selbar(page).locator('.selbar-pill')), 'selection pill: the blue').toEqual({ bg: BLUE[theme].c, fg: BLUE[theme].on });
      expect(await fill(page.locator('.pick-no')), 'pick badge: the blue').toEqual({ bg: BLUE[theme].c, fg: BLUE[theme].on });
      await selectWorkflowAlone(page, id.W!);
      expect(await style(wfNode(page, id.W!).locator('.tri-body'), 'stroke'), 'picked workflow: the blue').toBe(BLUE[theme].c);

      // Inspector: a chosen sub-tab, the show-all link, a field's focus ring
      await clickEmptyBoard(page);
      await pickStep(page, id.S2!);
      await tab(page, 'Processor').click();
      const sub = inspector(page).locator('.ins-subtab').first();
      await sub.click();
      expect(await style(inspector(page).locator('.ins-subtab.on'), 'background-color'), 'Inspector sub-tab').toBe(look.soft);
      await tab(page, 'Step').click();
      expect(await style(inspector(page).locator('.link'), 'color'), 'Inspector link').toBe(look.accent);
      await field(page, 'Name').fill('e2e-env-s2-renamed');
      expect(await style(field(page, 'Name'), 'outline-color'), 'field focus ring').toBe(look.accent);

      // top bar: Push in the solid accent; the Changes list's "changed" row in the accent
      await clickEmptyBoard(page);
      await expect(saveButton(page)).toBeEnabled();
      expect(await fill(saveButton(page)), 'Push').toEqual({ bg: look.solid, fg: WHITE });
      await openChanges(page);
      expect(await style(changeLine(page, `step:${id.S2}`).locator('.chg-op.changed'), 'color'), 'Changes list').toBe(look.accent);
      await closeChanges(page);

      // chat: the input's focus ring and your bubble (the darker accent under white words; probed with its own classes)
      // (the e2e stack has no chat model, so the input is disabled: enabled for the probe, then put back)
      const ring = await page.locator('.chat-input').evaluate((el) => {
        const t = el as HTMLTextAreaElement; const was = t.disabled;
        t.disabled = false; t.focus();
        const c = document.activeElement === t ? getComputedStyle(t).outlineColor : 'not focused';
        t.blur(); t.disabled = was; return c;
      });
      expect(ring, 'chat input focus').toBe(look.accent);
      const bubble = await page.locator('[data-panel="chat"]').evaluate((pane) => {
        const d = document.createElement('div'); d.className = 'chat-e chat-user msg me'; d.textContent = 'probe';
        pane.appendChild(d);
        const s = getComputedStyle(d); const out = { bg: s.backgroundColor, fg: s.color }; d.remove(); return out;
      });
      expect(bubble, 'chat bubble').toEqual({ bg: look.solid, fg: WHITE });

      // panels: a splitter's hover line
      const split = page.locator('.split.col').first();
      await split.hover();
      await expect.poll(() => style(split, 'background-color', '::after'), { message: 'splitter hover' }).toBe(look.accent);

      await test.info().attach(`${name}.png`, { body: await page.screenshot({ path: test.info().outputPath(`${name.replace(' ', '-')}.png`) }), contentType: 'image/png' });

      // Show ▾ tinted while a workflow is hidden
      await setShown(page, 'e2e-env-wf', false);
      expect(await style(showButton(page), 'background-color'), 'Show ▾ with something hidden').toBe(look.soft);
      await setShown(page, 'e2e-env-wf', true);
    });
  }
}
