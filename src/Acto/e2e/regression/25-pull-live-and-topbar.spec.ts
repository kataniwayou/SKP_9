import type { Page, WebSocketRoute } from '@playwright/test';
import { test, expect } from '../fixtures';
import { clickEmptyBoard, field, heart, openAt, outLine, pickStep, save, saveButton, stNode, wfNode } from '../helpers';
import { seed } from '../seed';
import { apply, bodyOf, getJson, type Row } from '../stack';

// Regression 25 (user, 2026-12-03): "in acto pull action will retrieve from baseapi the state of workflow and processor
// healthness, it must reflect the actual states"; "need to fix the size appearance of the up right buttons"; "tests the logic
// except dark/light button". Pull reads GET /orchestration/live and GET /processors/liveness itself, hub connected or not, and
// the board then shows what BaseAPI says now, not what the hub last pushed. The top bar's buttons are one size, on one line,
// one gap apart. The hub is replaced by a fake one only where a test needs it to tell something the cluster is not doing;
// the GET endpoints are always the real BaseAPI. Nothing here starts or stops a workflow.

const P = 'e2e-pull25';
const SEP = '\x1e';

interface HubProcessor { processorId: string; live: boolean; healthy: number; replicas: number; reason: string | null }
interface HubSnapshot { sequence: number; known: boolean; runningWorkflowIds: string[]; processors: HubProcessor[] }

/**
 * A SignalR liveness hub that answers the handshake and every Snapshot() with `snapshot` and then says nothing more but pings:
 * a hub whose picture is stale. Acto stays connected to it, so its fallback poll does not run.
 */
async function staleHub(page: Page, snapshot: HubSnapshot) {
  await page.routeWebSocket('**/api/hubs/liveness', (ws: WebSocketRoute) => {
    const ping = setInterval(() => { try { ws.send(`{"type":6}${SEP}`); } catch { clearInterval(ping); } }, 10_000);
    ws.onClose(() => clearInterval(ping));
    ws.onMessage((message) => {
      for (const part of String(message).split(SEP).filter((p) => p.trim() !== '')) {
        const m = JSON.parse(part) as { protocol?: string; type?: number; target?: string; invocationId?: string };
        if (m.protocol !== undefined) { ws.send(`{}${SEP}`); continue; }
        if (m.type === 1 && m.target === 'Snapshot') ws.send(JSON.stringify({ type: 3, invocationId: m.invocationId, result: snapshot }) + SEP);
      }
    });
  });
}

/** What BaseAPI says now, through the same GET endpoints Pull reads. */
async function actual() {
  const running = new Set((await getJson<string[]>('/orchestration/live')).map((s) => s.toLowerCase()));
  const liveness = await getJson<{ processorId: string; live: boolean }[]>('/processors/liveness');
  return { running, live: new Map(liveness.map((p) => [p.processorId.toLowerCase(), p.live])) };
}

const pullButton = (page: Page) => page.getByRole('button', { name: 'Pull', exact: true });
const discardButton = (page: Page) => page.getByRole('button', { name: 'Discard', exact: true });
const takeStored = (page: Page) => page.getByRole('button', { name: /^Take stored · \d+$/ });
const keepMine = (page: Page) => page.getByRole('button', { name: /^Keep mine · \d+$/ });
const status = (page: Page, wf: string) => wfNode(page, wf).locator('.tri-st');

/** Presses Pull and waits for the whole pull: the button is disabled from the press until the merge and dry run are done. */
async function pull(page: Page) {
  const read = page.waitForResponse((r) => r.request().method() === 'GET' && new URL(r.url()).pathname === '/api/v1/processors/liveness');
  await pullButton(page).click();
  await read;
  await expect(pullButton(page)).toBeEnabled({ timeout: 30_000 });
}

/** A throwaway processor (no pod runs it, so BaseAPI says not live), a step on it, a stopped workflow, and a step on a live processor. */
async function seedLive() {
  return seed({
    processors: [{ key: 'proc', name: `${P}-proc`, sourceHash: 'e2e25'.padEnd(64, 'c') }],
    steps: [
      { key: 'dead', name: `${P}-dead`, at: { x: 300, y: 120 }, processor: 'proc' },
      { key: 'alive', name: `${P}-alive`, at: { x: 300, y: 300 } },
    ],
    workflows: [{ key: 'wf', name: `${P}-wf`, at: { x: 40, y: 120 }, entry: ['dead'] }],
  });
}

test('Pull shows the actual states over a stale hub: workflows that run and do not, processors live and not', async ({ page }) => {
  const id = await seedLive();
  const procs = await getJson<Row[]>('/processors');
  const aliveProc = (await getJson<Row & { processorId: string }>(`/steps/${id.alive!}`)).processorId;
  const before = await actual();
  const realRunning = [...before.running];
  expect(realRunning.length, 'the cluster runs at least one workflow (tools/dev-up-after-restart.ps1)').toBeGreaterThan(0);
  expect(before.live.get(aliveProc.toLowerCase()), 'archive-expander is live on the cluster').toBe(true);
  expect(before.live.get(id.proc!.toLowerCase()), 'a processor no pod runs is not live').toBe(false);

  // the stale hub says the opposite of everything: the e2e workflow runs, the real ones do not; every processor is the other way round
  await staleHub(page, {
    sequence: 1, known: true, runningWorkflowIds: [id.wf!],
    processors: procs.map((p) => {
      const live = !(before.live.get(p.id.toLowerCase()) ?? false);
      return { processorId: p.id, live, healthy: live ? 1 : 0, replicas: 1, reason: live ? null : 'stale hub' };
    }),
  });
  await openAt(page);
  await expect(status(page, id.wf!)).toHaveAttribute('data-status', 'running');
  for (const wf of realRunning) await expect(status(page, wf)).toHaveAttribute('data-status', 'stopped');
  await expect(heart(page, id.dead!)).toHaveAttribute('data-health', 'healthy');
  await expect(heart(page, id.alive!)).toHaveAttribute('data-health', 'unhealthy');

  await pull(page);
  const now = await actual();
  await expect(status(page, id.wf!)).toHaveAttribute('data-status', 'stopped');
  for (const wf of now.running) if (await wfNode(page, wf).count() > 0) await expect(status(page, wf)).toHaveAttribute('data-status', 'running');
  await expect(heart(page, id.dead!)).toHaveAttribute('data-health', 'unhealthy');
  await expect(heart(page, id.alive!)).toHaveAttribute('data-health', 'healthy');
  await expect(heart(page, id.dead!)).toHaveAttribute('title', /^not live · no healthy replica \(0 checked/);
  const liveCount = [...now.live.values()].filter(Boolean).length;
  await expect(outLine(page, `Live state read: ${now.running.size} workflow${now.running.size === 1 ? '' : 's'} running · ${liveCount} of ${now.live.size} processors live`)).toHaveCount(1);
  await expect(outLine(page, 'Pulled: nothing to push')).toHaveCount(1);
});

test('with the real hub, every triangle and heart on the board matches BaseAPI after Pull', async ({ page }) => {
  const id = await seedLive();
  await openAt(page);
  await pull(page);
  const now = await actual();
  const triangles = page.locator('.react-flow__node-workflow');
  const ids = await triangles.evaluateAll((els) => els.map((e) => (e.getAttribute('data-id') ?? '').replace(/^wf:/, '')));
  expect(ids.length).toBeGreaterThan(0);
  for (const wf of ids) await expect(status(page, wf)).toHaveAttribute('data-status', now.running.has(wf.toLowerCase()) ? 'running' : 'stopped');
  const steps = await getJson<(Row & { processorId: string | null })[]>('/steps');
  for (const s of steps) {
    if (await stNode(page, s.id).count() === 0 || !s.processorId) continue;
    const live = now.live.get(s.processorId.toLowerCase());
    await expect(heart(page, s.id), `${s.name}'s heart`).toHaveAttribute('data-health', live === undefined ? 'undetermined' : live ? 'healthy' : 'unhealthy');
  }
  await expect(heart(page, id.dead!)).toHaveAttribute('data-health', 'unhealthy');
});

test('a half BaseAPI does not answer keeps what was shown and says so in red; the other half is read', async ({ page }) => {
  const id = await seedLive();
  const procs = await getJson<Row[]>('/processors');
  await staleHub(page, {
    sequence: 1, known: true, runningWorkflowIds: [id.wf!],
    processors: procs.map((p) => ({ processorId: p.id, live: true, healthy: 1, replicas: 1, reason: null })),
  });
  await openAt(page);
  await expect(status(page, id.wf!)).toHaveAttribute('data-status', 'running');
  await expect(heart(page, id.dead!)).toHaveAttribute('data-health', 'healthy');

  await page.route('**/api/v1/orchestration/live', (route) => route.fulfill({ status: 503, body: 'down' }));
  await pull(page);
  await expect(outLine(page, /^Live state not read — BaseAPI did not say which workflows run; the board shows what was known before\. Fix: pull again once BaseAPI answers/)).toHaveCount(1);
  await expect(status(page, id.wf!), 'not read: kept').toHaveAttribute('data-status', 'running');
  await expect(heart(page, id.dead!), 'read: the actual health').toHaveAttribute('data-health', 'unhealthy');

  await page.unroute('**/api/v1/orchestration/live');
  await pull(page);
  await expect(status(page, id.wf!)).toHaveAttribute('data-status', 'stopped');
});

test('with the hub down (Acto polls), Pull still reads the live state and says so', async ({ page }) => {
  const id = await seedLive();
  await page.routeWebSocket('**/api/hubs/liveness', (ws) => { ws.close(); });
  await openAt(page);
  await pull(page);
  await expect(outLine(page, /^Live state read: \d+ workflows? running · \d+ of \d+ processors live$/)).toHaveCount(1);
  await expect(heart(page, id.dead!)).toHaveAttribute('data-health', 'unhealthy');
  await expect(status(page, id.wf!)).toHaveAttribute('data-status', 'stopped');
});

/**
 * Every top-bar button shown: one height, one font size, one vertical centre, 6 px apart, none wrapped onto another line.
 * Show ▾ and Board only come first [user, 2026-12-03]; Show's counts change with the cluster, so it is named `Show`.
 */
async function expectOneSize(page: Page, expected: string[]) {
  const boxes = await page.locator('.topbar-actions > button, .topbar-actions > .show-wrap > button').evaluateAll((els) => els.map((e) => {
    const r = e.getBoundingClientRect(); const cs = getComputedStyle(e);
    const text = e.classList.contains('show-menu') ? 'Show' : (e.textContent ?? '').trim();
    return { text, top: r.top, height: r.height, left: r.left, right: r.right, font: cs.fontSize, padding: cs.paddingLeft };
  }));
  expect(boxes.map((b) => b.text)).toEqual(['Show', 'Board only', ...expected]);
  for (const b of boxes) {
    expect(b, `${b.text}: height`).toMatchObject({ height: 26, font: '12.5px', padding: '12px' });
    expect(Math.abs(b.top - boxes[0]!.top), `${b.text}: same line`).toBeLessThan(0.5);
  }
  for (let i = 1; i < boxes.length; i++) expect(Math.round(boxes[i]!.left - boxes[i - 1]!.right), `gap before ${boxes[i]!.text}`).toBe(6);
  const bar = await page.locator('.topbar').boundingBox();
  const last = boxes.at(-1)!;
  expect(Math.round(bar!.x + bar!.width - last.right), 'flush right').toBeLessThanOrEqual(1);
}

async function changeElsewhere(id: string, patch: Record<string, unknown>) {
  const row = await getJson<Row>(`/steps/${id}`);
  const r = await apply([{ op: 'update', table: 'steps', id, row: { ...bodyOf(row), ...patch }, updatedAt: row.updatedAt as string }]);
  expect(r.applied, 'the change elsewhere is stored').toBe(true);
}
const storedName = async (id: string) => (await getJson<Row>(`/steps/${id}`)).name;
async function rename(page: Page, id: string, name: string) {
  await pickStep(page, id);
  await field(page, 'Name').fill(name);
  await clickEmptyBoard(page);
}

test('the top bar: every button one size in every state, and Discard · Pull · Push · Take stored · Keep mine do what they say', async ({ page }) => {
  const id = await seed({ steps: [{ key: 's', name: `${P}-bar`, at: { x: 300, y: 120 } }] });
  const s = id.s!;
  await openAt(page);
  const theme = await page.locator('.theme-toggle').innerText();

  // nothing changed: Discard and Push disabled, Pull usable
  await expectOneSize(page, ['Discard', 'Pull', 'Push', theme]);
  await expect(discardButton(page)).toBeDisabled();
  await expect(saveButton(page)).toBeDisabled();
  await expect(pullButton(page)).toBeEnabled();
  await pull(page);
  await expect(outLine(page, 'Pulled: nothing to push').last()).toBeVisible();

  // one unsaved change: Discard enabled, Push · 1 filled
  await rename(page, s, `${P}-bar-mine`);
  await expect(saveButton(page)).toHaveText('Push · 1');
  await expect(saveButton(page)).toHaveClass(/primary/);
  await expectOneSize(page, ['Discard', 'Pull', 'Push · 1', theme]);
  // Pull with an unsaved change keeps it and dry-runs it
  await pull(page);
  await expect(outLine(page, 'Pulled: a push would go through')).toHaveCount(1);
  await expect(stNode(page, s).locator('.sn')).toHaveText(`${P}-bar-mine`);
  // Discard drops it (nothing stored), Ctrl+Z brings it back
  await discardButton(page).click();
  await expect(stNode(page, s).locator('.sn')).toHaveText(`${P}-bar`);
  await expect(discardButton(page)).toBeDisabled();
  await expect(saveButton(page)).toHaveText('Push');
  await page.keyboard.press('Control+z');
  await expect(stNode(page, s).locator('.sn')).toHaveText(`${P}-bar-mine`);
  await expect(saveButton(page)).toHaveText('Push · 1');
  expect(await storedName(s), 'Discard and Pull store nothing').toBe(`${P}-bar`);

  // the same field changed elsewhere: Pull names the conflict, Take stored · 1 and Keep mine · 1 appear, the same size
  await changeElsewhere(s, { name: `${P}-bar-theirs` });
  await pull(page);
  await expect(takeStored(page)).toHaveText('Take stored · 1');
  await expect(keepMine(page)).toHaveText('Keep mine · 1');
  await expectOneSize(page, ['Discard', 'Pull', 'Push · 1', 'Take stored · 1', 'Keep mine · 1', theme]);
  // Keep mine: the buttons go, Push stores mine
  await keepMine(page).click();
  await expect(keepMine(page)).toHaveCount(0);
  await expect(takeStored(page)).toHaveCount(0);
  await expectOneSize(page, ['Discard', 'Pull', 'Push · 1', theme]);
  expect((await save(page)).applied).toBe(true);
  expect(await storedName(s)).toBe(`${P}-bar-mine`);
  await expect(saveButton(page)).toHaveText('Push');

  // again, and Take stored: theirs lands on the board, nothing left to push
  await rename(page, s, `${P}-bar-mine2`);
  await changeElsewhere(s, { name: `${P}-bar-theirs2` });
  await pull(page);
  await takeStored(page).click();
  await expect(takeStored(page)).toHaveCount(0);
  await expect(stNode(page, s).locator('.sn')).toHaveText(`${P}-bar-theirs2`);
  await expect(saveButton(page)).toHaveText('Push');
  expect(await storedName(s)).toBe(`${P}-bar-theirs2`);
});
