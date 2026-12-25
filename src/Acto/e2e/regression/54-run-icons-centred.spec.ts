import type { Locator, Page } from '@playwright/test';
import { test, expect } from '../fixtures';
import { openAt, selbar, selectWorkflowAlone, toolbar, wfNode } from '../helpers';
import { seed } from '../seed';

// Regression 54 (user, 2026-12-25): "workflow toolbar the stop square icon is align to bottom and not center … the spinner isn't
// in center". The ▶, ■ and spinner of the run buttons sit at the middle of their button and of the text beside them, on the lone
// toolbar and on the selection bar. Measured on the painted pixels: a glyph's layout box says nothing about where its ink is.
// Nothing is started or stopped: "running" is a stub of the live read, and the pressed Start / Stop request is held in the browser.

const SEED = {
  steps: [
    { key: 'S1', name: 'e2e-u54-s1', at: { x: 420, y: 100 } },
    { key: 'S2', name: 'e2e-u54-s2', at: { x: 420, y: 300 } },
  ],
  workflows: [
    { key: 'R', name: 'e2e-u54-run', at: { x: 100, y: 80 }, entry: ['S1'] },
    { key: 'P', name: 'e2e-u54-stop', at: { x: 100, y: 280 }, entry: ['S2'] },
  ],
} as const;
const SCALE = 4;
test.use({ deviceScaleFactor: SCALE });

/** How far the icon's ink middle is below the button's middle and below the middle of the text's first letter (an S), in px. */
async function offsets(page: Page, button: Locator) {
  await page.mouse.move(5, 5);
  await page.waitForTimeout(250);
  const b = (await button.boundingBox())!;
  const INSET = 3; // inside the rounded corners
  const png = await page.screenshot({ clip: { x: b.x + INSET, y: b.y + INSET, width: b.width - 2 * INSET, height: b.height - 2 * INSET } });
  const ink = await page.evaluate(async ({ b64, gap }) => {
    const img = new Image(); img.src = `data:image/png;base64,${b64}`; await img.decode();
    const c = document.createElement('canvas'); c.width = img.width; c.height = img.height;
    const g = c.getContext('2d')!; g.drawImage(img, 0, 0);
    const { data, width, height } = g.getImageData(0, 0, c.width, c.height);
    const on = (x: number, y: number) => { const i = (y * width + x) * 4; return Math.abs(data[i]! - data[0]!) + Math.abs(data[i + 1]! - data[1]!) + Math.abs(data[i + 2]! - data[2]!) > 120; };
    // the first run of inked columns from `from`, ended by `space` empty ones
    const run = (from: number, space: number) => {
      let x0 = -1, x1 = -1, y0 = height, y1 = -1;
      for (let x = from; x < width; x++) {
        let any = false;
        for (let y = 0; y < height; y++) if (on(x, y)) { any = true; y0 = Math.min(y0, y); y1 = Math.max(y1, y); }
        if (any) { if (x0 < 0) x0 = x; x1 = x; } else if (x0 >= 0 && x - x1 >= space) break;
      }
      return { x0, x1, y0, y1, mid: (y0 + y1 + 1) / 2 };
    };
    const icon = run(0, gap);
    return { icon, letter: run(icon.x1 + 1, 1), height };
  }, { b64: png.toString('base64'), gap: 2 * SCALE });
  return {
    button: (ink.icon.mid - ink.height / 2) / SCALE,
    text: (ink.icon.mid - ink.letter.mid) / SCALE,
    size: { w: (ink.icon.x1 - ink.icon.x0 + 1) / SCALE, h: (ink.icon.y1 - ink.icon.y0 + 1) / SCALE },
  };
}

async function open(page: Page, running: string) {
  await page.emulateMedia({ reducedMotion: 'reduce' }); // a still spinner can be measured
  await page.routeWebSocket('**/api/hubs/liveness', (ws) => { ws.close(); });
  await page.route('**/api/v1/orchestration/live', async (route) => {
    if (route.request().method() !== 'GET') return route.fallback();
    const answer = await route.fetch();
    return route.fulfill({ response: answer, json: [...((await answer.json()) as string[]), running] });
  });
  // a pressed Start or Stop never leaves the browser: it stays unanswered, so its button keeps the spinner
  await page.route(/\/orchestration\/(start|stop)/, () => undefined);
  await openAt(page, { x: 0, y: 0 }, 1);
}

test('54 · ▶, ■ and the spinner are at the middle of their button, on the toolbar and the selection bar', async ({ page }, info) => {
  const id = await seed(SEED);
  await open(page, id.R!);
  const tb = toolbar(page, 'workflow');
  const seen: Record<string, Awaited<ReturnType<typeof offsets>>> = {};
  const look = async (name: string, button: Locator) => {
    await expect(button).toBeVisible();
    seen[name] = await offsets(page, button);
    await button.screenshot({ path: info.outputPath(`${name}.png`) });
  };

  await selectWorkflowAlone(page, id.P!);
  await look('toolbar-start', tb.getByRole('button', { name: '▶ Start' }));
  await wfNode(page, id.R!).locator('.tri-nm').click({ modifiers: ['Control'] });
  await look('bar-start', selbar(page).getByRole('button', { name: '▶ Start' }));
  await look('bar-stop', selbar(page).getByRole('button', { name: '■ Stop' }));
  await selectWorkflowAlone(page, id.R!);
  await look('toolbar-stop', tb.getByRole('button', { name: '■ Stop' }));

  await tb.getByRole('button', { name: '■ Stop' }).click();
  await look('toolbar-stopping', tb.getByRole('button', { name: 'Stopping…' }));
  await selectWorkflowAlone(page, id.P!);
  await tb.getByRole('button', { name: '▶ Start' }).click();
  await look('toolbar-starting', tb.getByRole('button', { name: 'Starting…' }));

  console.log(JSON.stringify(seen, null, 1));
  for (const [name, o] of Object.entries(seen)) {
    expect.soft(Math.abs(o.button), `${name}: the icon is off its button's middle`).toBeLessThanOrEqual(0.5);
    expect.soft(Math.abs(o.text), `${name}: the icon is off its text's middle`).toBeLessThanOrEqual(0.75);
  }
});
