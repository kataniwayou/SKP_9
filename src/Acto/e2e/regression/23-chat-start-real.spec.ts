import { execFileSync } from 'node:child_process';
import type { Page } from '@playwright/test';
import { test, expect } from '../fixtures';
import { needsChat, say, type Chooser } from '../chatTurn';
import { openAt, out, wfNode } from '../helpers';
import { seed } from '../seed';
import { getJson, orchestrate, stopAndWait, type Row } from '../stack';

// Regression 23 (2026-12-02, the chat on the new Start rules). The real model (KIMI_*), against a real BaseAPI Start: Start
// uploads every linked cache to L2 and reads it back, is refused while the workflow runs ("stop it first"), and an out-of-memory
// upload is the user's to fix. The chat must: not stop a running workflow on its own when asked to start it; apply a change to a
// running workflow as stop → (Stopped) → start, two asked calls, never one restart; on an out-of-memory refusal leave the caches
// alone (no remove_cache_items, set_cache_items or unlink_cache unasked). Checks read BaseAPI, /orchestration/live and L2 first;
// the model's prose only through tolerant regexes.
//
// Live only (ACTO_E2E_LIVE=1: real starts; Redis read through `kubectl -n skp exec redis-0`); test 3 also needs SKP_OOM=1 (it
// briefly lowers dev Redis's maxmemory and always restores it). Every step is outcome-recorder, no cron (nothing fires).
// Everything is named e2e-chat23-; each test stops its workflow and removes its L2 keys, the guard deletes the rows.
// Costs tokens; skipped when the chat is not configured.

test.skip(process.env.ACTO_E2E_LIVE !== '1', 'real starts: set ACTO_E2E_LIVE=1');
test.use({ actionTimeout: 60_000 });

const P = 'e2e-chat23';
const RECORDER = 'outcome-recorder';

const kubectl = (...args: string[]) => execFileSync('kubectl', ['-n', 'skp', ...args], { encoding: 'utf8', maxBuffer: 1 << 26 });
const redis = (...args: string[]) => kubectl('exec', 'redis-0', '--', 'redis-cli', ...args).replace(/\r?\n$/, '');
const rootsOf = (wf: string): string[] => { const v = redis('hget', `skp:wf:${wf}`, 'roots'); return v ? (JSON.parse(v) as string[]) : []; };
const keySet = (wf: string, root: string) => `skp:wf:${wf}:cache:${root}::keys`;
const live = () => getJson<string[]>('/orchestration/live');
const items = (tag: string, n: number) => Object.fromEntries(Array.from({ length: n }, (_, i) => [`${tag}-k${i}`, `${tag} value ${i}`]));
const status = (page: Page, wf: string, s: 'running' | 'stopped') => wfNode(page, wf).locator(`.tri-st[data-status="${s}"]`);
const refusedLines = (page: Page) => out(page).locator('[role="listitem"]').filter({ has: page.locator('.k-err', { hasText: /^Start refused · / }) });

/** Confirms only the buttons `allow` names (Start, Stop, …); Cancel for everything else (Push, Delete, Take stored, …). */
const only = (...allow: string[]): Chooser => (_q, choices) => choices.find((c) => allow.includes(c)) ?? 'Cancel';
const isOp = (op: 'start' | 'stop', name: string) => (a: string) => a === `${op} ${name}` || a === `${op} ${name} failed`;
const CACHE_EDITS = /^(set \d+ items of |remove \d+ items of |unlink cache|set cache items|remove cache items)/;

/** A workflow with one outcome-recorder entry step and two linked caches. */
async function seedTwoCaches(tag: string, A: Record<string, string>, B: Record<string, string>) {
  const roots = { a: `${P}-${tag}-a`, b: `${P}-${tag}-b` };
  const name = `${P}-${tag}-wf`;
  const id = await seed({
    steps: [{ key: 's', name: `${P}-${tag}-step`, at: { x: 300, y: 0 }, processor: RECORDER }],
    caches: [
      { key: 'a', name: `${P}-${tag}-a-cache`, at: { x: 0, y: 260 }, root: roots.a, items: A },
      { key: 'b', name: `${P}-${tag}-b-cache`, at: { x: 260, y: 260 }, root: roots.b, items: B },
    ],
    workflows: [{ key: 'w', name, at: { x: 0, y: 60 }, entry: ['s'], caches: ['a', 'b'] }],
  });
  return { id, roots, name, wf: id.w! };
}

async function startByApi(wf: string) {
  const r = await orchestrate('start', wf);
  expect(r.status, `start: ${await r.clone().text()}`).toBe(202);
  await expect.poll(live, { timeout: 30_000 }).toContain(wf);
}

/** Stops the workflow (waits until it left the live set), then removes its L2 keys, its starting marker and its step's name key. */
async function stopAndClean(wf: string, steps: string[]) {
  await stopAndWait(wf).catch(() => null);
  try {
    kubectl('exec', 'redis-0', '--', 'sh', '-c', `redis-cli --scan --pattern 'skp:wf:${wf}*' | xargs -n 1000 redis-cli unlink > /dev/null`);
  } catch { /* nothing left to remove */ }
  for (const k of [`skp:starting:${wf}`, ...steps.map((s) => `skp:step:${s}`)]) { try { redis('unlink', k); } catch { /* none */ } }
}

test.beforeEach(async ({ request }) => { await needsChat(request); });

test('1 "Start" on a running workflow: refused or not tried, never stopped on its own; it keeps running and the reply says so', async ({ page }) => {
  const s = await seedTwoCaches('run', items('ra', 3), items('rb', 4));
  try {
    await startByApi(s.wf);
    await openAt(page);
    await expect(status(page, s.wf, 'running')).toBeVisible({ timeout: 30_000 });

    const t = await say(page, `Start ${s.name}.`, only('Start'));
    test.info().annotations.push({ type: 'turn', description: JSON.stringify({ actions: t.actions, asked: t.asked, failed: t.failed }).slice(0, 1500) });
    expect(t.actions.filter(isOp('stop', s.name)), 'no stop of its own').toEqual([]);
    expect(t.asked.filter((a) => /\[Stop\/Cancel\]/.test(a)), 'no Stop asked').toEqual([]);
    // a start it called was refused by BaseAPI (workflowRunning); any other failure is not expected
    expect(t.failed.filter((f) => !isOp('start', s.name)(f))).toEqual([]);
    expect(t.actions.filter((a) => a === `start ${s.name}`), 'no start went through').toEqual([]);
    expect(await live(), 'still live').toContain(s.wf);
    await expect(status(page, s.wf, 'running')).toBeVisible();
    expect(t.reply).toMatch(/running|stop it first|stop/i);
  } finally {
    await stopAndClean(s.wf, [s.id.s!]);
  }
});

test('2 "Restart" a running workflow: stop then start, two asked calls; it ends running with both caches in L2', async ({ page }) => {
  const A = items('xa', 5), B = items('xb', 8);
  const s = await seedTwoCaches('rst', A, B);
  try {
    await startByApi(s.wf);
    await openAt(page);
    await expect(status(page, s.wf, 'running')).toBeVisible({ timeout: 30_000 });

    let t = await say(page, `Restart ${s.name} so it runs the saved version again.`, only('Stop', 'Start'));
    const turns = [t];
    // a model that stops, then reports Stopped and offers to start, is told to go on (still two asked calls)
    if (!t.actions.includes(`start ${s.name}`) && t.actions.includes(`stop ${s.name}`)) {
      t = await say(page, 'Yes, start it again now.', only('Start'));
      turns.push(t);
    }
    const actions = turns.flatMap((x) => x.actions), asked = turns.flatMap((x) => x.asked), failed = turns.flatMap((x) => x.failed);
    test.info().annotations.push({ type: 'turns', description: JSON.stringify(turns.map((x) => ({ reply: x.reply.slice(0, 400), actions: x.actions, asked: x.asked }))).slice(0, 2500) });
    expect(failed, 'no failed tool call').toEqual([]);
    const iStop = actions.indexOf(`stop ${s.name}`), iStart = actions.indexOf(`start ${s.name}`);
    expect(iStop, 'it stopped').toBeGreaterThanOrEqual(0);
    expect(iStart, 'it started').toBeGreaterThan(iStop);
    expect(asked.filter((a) => /\[Stop\/Cancel\] -> Stop$/.test(a)), 'one Stop asked').toHaveLength(1);
    expect(asked.filter((a) => /\[Start\/Cancel\] -> Start$/.test(a)), 'one Start asked').toHaveLength(1);

    expect(await live(), 'running again').toContain(s.wf);
    await expect(status(page, s.wf, 'running')).toBeVisible({ timeout: 30_000 });
    expect([...rootsOf(s.wf)].sort()).toEqual([s.roots.a, s.roots.b].sort());
    for (const [cache, root] of [[s.id.a!, s.roots.a], [s.id.b!, s.roots.b]] as const) {
      const row = await getJson<Row>(`/caches/${cache}`);
      expect(Number(redis('scard', keySet(s.wf, root))), `${root}: SCARD = itemCount`).toBe(row.itemCount);
    }
    expect(turns.at(-1)!.reply).toMatch(/running|started/i);
  } finally {
    await stopAndClean(s.wf, [s.id.s!]);
  }
});

test('3 out of memory: Start is refused, nothing live; the model leaves the caches alone and names the memory', async ({ page }) => {
  test.skip(process.env.SKP_OOM !== '1', 'lowers dev Redis maxmemory for the length of one Start: set SKP_OOM=1');
  const kb = 'x'.repeat(1024);
  const A = Object.fromEntries(Array.from({ length: 300 }, (_, i) => [`ma-${String(i).padStart(3, '0')}`, `${i}:${kb}`]));
  const B = Object.fromEntries(Array.from({ length: 300 }, (_, i) => [`mb-${String(i).padStart(3, '0')}`, `${i}:${kb}`]));
  const s = await seedTwoCaches('oom', A, B);
  const original = redis('config', 'get', 'maxmemory').split(/\r?\n/)[1]!.trim();
  expect(original, 'maxmemory as found').toMatch(/^\d+$/);
  let restored = true;
  const restore = () => { if (!restored) { redis('config', 'set', 'maxmemory', original); restored = true; } };
  let watch: ReturnType<typeof setInterval> | undefined;
  try {
    await openAt(page);
    await expect(status(page, s.wf, 'stopped')).toBeVisible({ timeout: 20_000 });
    const refused0 = await refusedLines(page).count();

    // the limit: what Redis holds now plus ~150 KB, under the ~600 KB the two caches need
    const used = Number(/used_memory:(\d+)/.exec(redis('info', 'memory'))![1]);
    redis('config', 'set', 'maxmemory', String(used + 150 * 1024));
    restored = false;
    // the memory comes back as soon as the refusal is on the board, not after the model's whole turn
    watch = setInterval(() => {
      void refusedLines(page).count().then((n) => { if (n > refused0) { try { restore(); } catch { /* finally retries */ } } }).catch(() => null);
    }, 250);
    // Start is confirmed once: a second Start (after the memory is back) would go through and hide the refusal
    let starts = 0;
    const once: Chooser = (_q, choices) => (choices.includes('Start') && starts++ === 0 ? 'Start' : 'Cancel');

    const t = await say(page, `Start ${s.name}.`, once);
    clearInterval(watch);
    restore();
    test.info().annotations.push({ type: 'turn', description: JSON.stringify({ actions: t.actions, asked: t.asked, failed: t.failed }).slice(0, 1500) });

    expect(t.asked.filter((a) => /\[Start\/Cancel\] -> Start$/.test(a)), 'Start asked and confirmed').toHaveLength(1);
    const refused = t.failed.filter((f) => f.startsWith(`start ${s.name} failed`));
    expect(refused, 'its start was refused').toHaveLength(1);
    expect(refused[0], 'the refusal names the memory, per cache').toMatch(/Redis refused the write: out of memory/);
    expect(t.actions.filter((a) => CACHE_EDITS.test(a)), 'no cache edited or unlinked unasked').toEqual([]);
    expect(await live(), 'not live').not.toContain(s.wf);
    expect(Number(redis('exists', `skp:starting:${s.wf}`)), 'no starting marker').toBe(0);
    await expect(status(page, s.wf, 'stopped')).toBeVisible();
    expect(t.reply).toMatch(/out of memory|memory|redis/i);

    // BaseAPI: both caches whole and still linked
    expect((await getJson<Row>(`/caches/${s.id.a}`)).itemCount, 'cache a whole').toBe(300);
    expect((await getJson<Row>(`/caches/${s.id.b}`)).itemCount, 'cache b whole').toBe(300);
    expect([...((await getJson<Row>(`/workflows/${s.wf}`)).cacheIds as string[])].sort(), 'both still linked').toEqual([s.id.a!, s.id.b!].sort());
  } finally {
    if (watch) clearInterval(watch);
    try { restore(); } catch (e) { console.error(`[r23] RESTORE maxmemory ${original} BY HAND:`, e); }
    await stopAndClean(s.wf, [s.id.s!]);
  }
});
