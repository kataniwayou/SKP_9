import { execFileSync } from 'node:child_process';
import type { Page } from '@playwright/test';
import { test, expect } from '../fixtures';
import { openAt, out, runButton, selectWorkflowAlone, wfNode } from '../helpers';
import { seed } from '../seed';
import { appendItems, getJson, orchestrate, removeItems, stopAndWait, type Row } from '../stack';

// Regression 22 (spec docs/superpowers/specs/2026-12-02-start-cache-upload-validation-design.md): Start validates the cache upload.
// `POST /orchestration/start` refuses a running or being-started workflow (422, gate workflowRunning), uploads every cache the
// workflow binds to L2 and reads each back (marker present, SCARD of the key set = the row's itemCount) before it sends the start,
// and answers 202. On the board the triangle's run button shows a busy, disabled `Starting…` / `Stopping…` until the board confirms.
//
// 1 one cache: Start from the toolbar; L2 holds the root, its marker, the key set and every entry.
// 2 three caches (two with items, one empty): all three roots, markers and key sets in L2; sampled entries match.
// 3 a running workflow: a direct Start is refused with workflowRunning and it stays running; Stop → Start from the toolbar works.
// 4 stopped, an item appended and one removed through the API, started again: L2 follows the edits.
// 5 (SKP_OOM=1 only: it briefly lowers dev Redis's maxmemory) Redis out of memory: the Start is refused, one red line per cache,
//   nothing live, no starting marker; with the memory restored the next Start goes through.
//
// Live only (ACTO_E2E_LIVE=1; reads Redis through `kubectl -n skp exec redis-0`). Every step is outcome-recorder, no cron (nothing
// fires). Everything is named e2e-r22-; each test stops its workflow and removes its L2 keys (the product never removes a deleted
// workflow's keys), and the guard deletes the rows.

test.skip(process.env.ACTO_E2E_LIVE !== '1', 'the live run: set ACTO_E2E_LIVE=1');
test.use({ actionTimeout: 60_000 });

const P = 'e2e-r22';
const RECORDER = 'outcome-recorder';

const kubectl = (...args: string[]) => execFileSync('kubectl', ['-n', 'skp', ...args], { encoding: 'utf8', maxBuffer: 1 << 26 });
const redis = (...args: string[]) => kubectl('exec', 'redis-0', '--', 'redis-cli', ...args).replace(/\r?\n$/, '');
const rootsOf = (wf: string): string[] => { const v = redis('hget', `skp:wf:${wf}`, 'roots'); return v ? (JSON.parse(v) as string[]) : []; };
const marker = (wf: string, root: string) => `skp:wf:${wf}:cache:${root}`;
const keySet = (wf: string, root: string) => `${marker(wf, root)}::keys`;
const entryKey = (wf: string, root: string, k: string) => `${marker(wf, root)}:${k}`;
const card = (k: string) => Number(redis('scard', k));
const exists = (k: string) => Number(redis('exists', k)) === 1;

const items = (tag: string, n: number) => Object.fromEntries(Array.from({ length: n }, (_, i) => [`${tag}-k${i}`, `${tag} value ${i}`]));

/** The cache as L2 must hold it for workflow `wf`: the root listed, its marker, a key set of itemCount members, the entries. */
async function expectInL2(wf: string, cache: string, root: string, stored: Record<string, string>, sample = Infinity) {
  const row = await getJson<Row>(`/caches/${cache}`);
  expect(row.itemCount, `${root}: BaseApi's itemCount`).toBe(Object.keys(stored).length);
  expect(rootsOf(wf), `${root} in roots`).toContain(root);
  expect(exists(marker(wf, root)), `${root}: the root marker`).toBe(true);
  expect(card(keySet(wf, root)), `${root}: SCARD of the key set`).toBe(row.itemCount);
  for (const [k, v] of Object.entries(stored).slice(0, sample)) expect(redis('get', entryKey(wf, root, k)), `${root}: entry ${k}`).toBe(v);
}

/** Stops the workflow (waits until it left the live set), then removes its L2 keys and its steps' name keys. */
async function stopAndClean(wf: string, steps: string[]) {
  await stopAndWait(wf).catch(() => null);
  try {
    kubectl('exec', 'redis-0', '--', 'sh', '-c', `redis-cli --scan --pattern 'skp:wf:${wf}*' | xargs -n 1000 redis-cli unlink > /dev/null`);
  } catch { /* nothing left to remove */ }
  for (const k of [`skp:starting:${wf}`, ...steps.map((s) => `skp:step:${s}`)]) { try { redis('unlink', k); } catch { /* none */ } }
}

const status = (page: Page, wf: string, s: 'running' | 'stopped') => wfNode(page, wf).locator(`.tri-st[data-status="${s}"]`);

/**
 * Presses the run button and checks what it shows right after: the busy label (disabled, aria-busy) or, if the board confirmed at
 * once, the settled one; then waits for the settled label. Read in one evaluate so the label and the state are from one moment.
 */
async function press(page: Page, from: '▶ Start' | '■ Stop') {
  const [busy, settled] = from === '▶ Start' ? ['Starting…', '■ Stop'] : ['Stopping…', '▶ Start'];
  await expect(runButton(page)).toHaveText(from);
  await runButton(page).click();
  const now = await runButton(page).evaluate((b) => ({ text: (b.textContent ?? '').replace('◌', '').trim(), disabled: (b as HTMLButtonElement).disabled, busy: b.getAttribute('aria-busy') }));
  expect([busy, settled], `right after ${from}`).toContain(now.text);
  if (now.text === busy) expect(now, `${busy} is disabled and busy`).toEqual({ text: busy, disabled: true, busy: 'true' });
  await expect(runButton(page)).toHaveText(settled, { timeout: 60_000 });
  await expect(runButton(page)).toBeEnabled();
  await expect(runButton(page)).not.toHaveAttribute('aria-busy', /.*/);
}

async function startFromBoard(page: Page, wf: string) {
  await openAt(page);
  await expect(status(page, wf, 'stopped')).toBeVisible({ timeout: 20_000 });
  await selectWorkflowAlone(page, wf);
  await press(page, '▶ Start');
  await expect(status(page, wf, 'running')).toBeVisible({ timeout: 30_000 });
  expect(await getJson<string[]>('/orchestration/live'), 'live').toContain(wf);
}

async function startByApi(wf: string) {
  const r = await orchestrate('start', wf);
  expect(r.status, `start: ${await r.clone().text()}`).toBe(202);
  for (let i = 0; i < 60 && !(await getJson<string[]>('/orchestration/live')).includes(wf); i++) await new Promise((x) => setTimeout(x, 500));
  expect(await getJson<string[]>('/orchestration/live'), 'live').toContain(wf);
}

test('1 one cache: Start from the toolbar shows Starting…, then Stop; L2 holds the root, its marker, every key and entry', async ({ page }) => {
  test.setTimeout(4 * 60_000);
  const root = `${P}-one`;
  const stored = items('one', 5);
  const id = await seed({
    steps: [{ key: 's', name: `${P}-one-step`, at: { x: 300, y: 0 }, processor: RECORDER }],
    caches: [{ key: 'c', name: `${P}-one-cache`, at: { x: 0, y: 260 }, root, items: stored }],
    workflows: [{ key: 'w', name: `${P}-one-wf`, at: { x: 0, y: 60 }, entry: ['s'], caches: ['c'] }],
  });
  try {
    await startFromBoard(page, id.w!);
    await expectInL2(id.w!, id.c!, root, stored);
    expect(rootsOf(id.w!)).toEqual([root]);
  } finally {
    await stopAndClean(id.w!, [id.s!]);
  }
});

test('2 three caches, one empty: Start from the toolbar uploads all three; roots, markers, key-set sizes and sampled entries match', async ({ page }) => {
  test.setTimeout(4 * 60_000);
  const roots = { a: `${P}-a`, b: `${P}-b`, e: `${P}-empty` };
  const A = items('a', 7);
  const B = items('b', 40);
  const id = await seed({
    steps: [{ key: 's', name: `${P}-three-step`, at: { x: 300, y: 0 }, processor: RECORDER }],
    caches: [
      { key: 'a', name: `${P}-a-cache`, at: { x: 0, y: 260 }, root: roots.a, items: A },
      { key: 'b', name: `${P}-b-cache`, at: { x: 220, y: 260 }, root: roots.b, items: B },
      { key: 'e', name: `${P}-empty-cache`, at: { x: 440, y: 260 }, root: roots.e },
    ],
    workflows: [{ key: 'w', name: `${P}-three-wf`, at: { x: 0, y: 60 }, entry: ['s'], caches: ['a', 'b', 'e'] }],
  });
  try {
    await startFromBoard(page, id.w!);
    expect([...rootsOf(id.w!)].sort()).toEqual(Object.values(roots).sort());
    await expectInL2(id.w!, id.a!, roots.a, A);
    await expectInL2(id.w!, id.b!, roots.b, B, 10);
    expect(redis('get', entryKey(id.w!, roots.b, 'b-k39')), 'the last of b').toBe('b value 39');
    await expectInL2(id.w!, id.e!, roots.e, {});
  } finally {
    await stopAndClean(id.w!, [id.s!]);
  }
});

test('3 a running workflow: a direct Start is refused with workflowRunning and it keeps running; Stop then Start from the toolbar', async ({ page }) => {
  test.setTimeout(5 * 60_000);
  const root = `${P}-run`;
  const stored = items('run', 3);
  const id = await seed({
    steps: [{ key: 's', name: `${P}-run-step`, at: { x: 300, y: 0 }, processor: RECORDER }],
    caches: [{ key: 'c', name: `${P}-run-cache`, at: { x: 0, y: 260 }, root, items: stored }],
    workflows: [{ key: 'w', name: `${P}-run-wf`, at: { x: 0, y: 60 }, entry: ['s'], caches: ['c'] }],
  });
  const wf = id.w!;
  try {
    await startFromBoard(page, wf);

    const r = await orchestrate('start', wf);
    const body = await r.json().catch(() => ({})) as { errors?: { gate?: string; offending?: { workflowId?: string } } };
    expect(r.status, `the second start: ${JSON.stringify(body)}`).toBe(422);
    expect(body.errors?.gate).toBe('workflowRunning');
    expect(body.errors?.offending?.workflowId).toBe(wf);
    expect(await getJson<string[]>('/orchestration/live'), 'still live').toContain(wf);
    await expect(status(page, wf, 'running')).toBeVisible();
    await expectInL2(wf, id.c!, root, stored);

    // Stop → Start, two presses on the toolbar
    await press(page, '■ Stop');
    await expect(status(page, wf, 'stopped')).toBeVisible({ timeout: 30_000 });
    expect(await getJson<string[]>('/orchestration/live'), 'not live').not.toContain(wf);
    await press(page, '▶ Start');
    await expect(status(page, wf, 'running')).toBeVisible({ timeout: 30_000 });
    expect(await getJson<string[]>('/orchestration/live'), 'live again').toContain(wf);
    await expectInL2(wf, id.c!, root, stored);
  } finally {
    await stopAndClean(wf, [id.s!]);
  }
});

test('4 a restart picks up item edits: one appended and one removed while stopped are in L2 after the next Start', async () => {
  test.setTimeout(4 * 60_000);
  const root = `${P}-edit`;
  const stored = items('edit', 4);
  const id = await seed({
    steps: [{ key: 's', name: `${P}-edit-step`, at: { x: 300, y: 0 }, processor: RECORDER }],
    caches: [{ key: 'c', name: `${P}-edit-cache`, at: { x: 0, y: 260 }, root, items: stored }],
    workflows: [{ key: 'w', name: `${P}-edit-wf`, at: { x: 0, y: 60 }, entry: ['s'], caches: ['c'] }],
  });
  const wf = id.w!;
  try {
    await startByApi(wf);
    await expectInL2(wf, id.c!, root, stored);

    await stopAndWait(wf);
    await appendItems(id.c!, { 'edit-new': 'added while stopped' });
    await removeItems(id.c!, ['edit-k1']);
    const now: Record<string, string> = { ...stored, 'edit-new': 'added while stopped' };
    delete now['edit-k1'];

    await startByApi(wf);
    await expectInL2(wf, id.c!, root, now);
    expect(redis('get', entryKey(wf, root, 'edit-k1')), 'the removed item is gone').toBe('');
    expect(Number(redis('sismember', keySet(wf, root), 'edit-k1')), 'the removed key left the key set').toBe(0);
    expect(card(keySet(wf, root))).toBe(4);
  } finally {
    await stopAndClean(wf, [id.s!]);
  }
});

const log = (page: Page) => out(page).locator('[role="listitem"]');
const redLine = (page: Page, re: RegExp | string) => log(page).filter({ has: page.locator('.k-err', { hasText: re }) });

test('5 out of memory: the Start is refused with a line per cache, nothing starts; with the memory back the next Start runs', async ({ page }) => {
  test.skip(process.env.SKP_OOM !== '1', 'lowers dev Redis maxmemory for a few seconds: set SKP_OOM=1');
  test.setTimeout(5 * 60_000);
  const kb = 'x'.repeat(1024);
  const roots = { a: `${P}-oom-a`, b: `${P}-oom-b` };
  const A = Object.fromEntries(Array.from({ length: 300 }, (_, i) => [`oa-${String(i).padStart(3, '0')}`, `${i}:${kb}`]));
  const B = Object.fromEntries(Array.from({ length: 300 }, (_, i) => [`ob-${String(i).padStart(3, '0')}`, `${i}:${kb}`]));
  const names = { a: `${P}-oom-a-cache`, b: `${P}-oom-b-cache` };
  const id = await seed({
    steps: [{ key: 's', name: `${P}-oom-step`, at: { x: 300, y: 0 }, processor: RECORDER }],
    caches: [
      { key: 'a', name: names.a, at: { x: 0, y: 260 }, root: roots.a, items: A },
      { key: 'b', name: names.b, at: { x: 260, y: 260 }, root: roots.b, items: B },
    ],
    workflows: [{ key: 'w', name: `${P}-oom-wf`, at: { x: 0, y: 60 }, entry: ['s'], caches: ['a', 'b'] }],
  });
  const wf = id.w!;
  const original = redis('config', 'get', 'maxmemory').split(/\r?\n/)[1]!.trim();
  expect(original, 'maxmemory as found').toMatch(/^\d+$/);
  let restored = false;
  const restore = () => { if (!restored) { redis('config', 'set', 'maxmemory', original); restored = true; } };
  try {
    await openAt(page);
    await expect(status(page, wf, 'stopped')).toBeVisible({ timeout: 20_000 });
    await selectWorkflowAlone(page, wf);
    await expect(runButton(page)).toHaveText('▶ Start');

    // the limit: what Redis holds now plus ~150 KB, under the ~600 KB the two caches need
    const used = Number(/used_memory:(\d+)/.exec(redis('info', 'memory'))![1]);
    redis('config', 'set', 'maxmemory', String(used + 150 * 1024));
    let sawStop = false;
    const watch = setInterval(() => { void runButton(page).textContent().then((t) => { if (t?.includes('■ Stop')) sawStop = true; }).catch(() => null); }, 100);
    try {
      await runButton(page).click();
      await expect(redLine(page, /^Start refused · /)).toHaveCount(1, { timeout: 60_000 });
      for (const n of [names.a, names.b]) {
        const line = redLine(page, new RegExp(`^Start problem · .*${n}`));
        await expect(line, `the line for ${n}`).toHaveCount(1);
        await expect(line).toContainText('did not upload to L2');
        await expect(line).toContainText('Redis refused the write: out of memory');
      }
      await expect(redLine(page, /^Start problem · /)).toHaveCount(2);
      restore();
      await expect(runButton(page)).toHaveText('▶ Start', { timeout: 30_000 });
      await expect(runButton(page)).toBeEnabled();
    } finally {
      clearInterval(watch);
      restore();
    }
    expect(sawStop, 'the button never showed ■ Stop').toBe(false);
    expect(await getJson<string[]>('/orchestration/live'), 'not live').not.toContain(wf);
    expect(Number(redis('exists', `skp:starting:${wf}`)), 'no starting marker left').toBe(0);
    await expect(status(page, wf, 'stopped')).toBeVisible();

    // the memory back: the same Start goes through and both caches are complete in L2
    await press(page, '▶ Start');
    await expect(status(page, wf, 'running')).toBeVisible({ timeout: 30_000 });
    await expectInL2(wf, id.a!, roots.a, A, 5);
    await expectInL2(wf, id.b!, roots.b, B, 5);
  } finally {
    try { restore(); } catch (e) { console.error(`[r22] RESTORE maxmemory ${original} BY HAND:`, e); }
    await stopAndClean(wf, [id.s!]);
  }
});
