import { execFile, execFileSync } from 'node:child_process';
import { promisify } from 'node:util';
import type { Page } from '@playwright/test';
import { test, expect } from '../fixtures';
import { NORMALIZER, openAt, out, runButton, selectWorkflowAlone, wfNode } from '../helpers';
import { seed } from '../seed';
import { appendItems, getJson, stopAndWait, type Row } from '../stack';

// Regression 27 (2026-12-03): Start a workflow whose SK Normalizer reads two whitelists by role, one of them 1,000,000 rows.
// The artist whitelist holds 1M short names (appended in 20 batches of 50,000), the album whitelist 3. Pressing ▶ Start in Acto
// runs BaseApi's paged cache upload (2026-12-03) into L2, then the start; the test waits for the workflow to be live and checks:
//   - no red Start line; the workflow is in /orchestration/live; no starting marker left;
//   - L2 `roots` holds both roots, and each key set's SCARD equals the cache's itemCount (1,000,000 and 3);
//   - two sampled entries (first and last key) read back from L2 with their stored values.
// It logs the time from the click to live, and BaseApi's and Redis's memory before, at the peak while starting, and after.
//
// Opt-in only: ACTO_E2E_LIVE=1 and SKP_BIG=1. The dev Redis (192Mi, maxmemory 144mb, noeviction) cannot hold 1M entries, so the
// run needs Redis raised first (e.g. limit 1Gi, --maxmemory 800mb) and put back afterwards; see README. Everything is named
// e2e-r27-; the test stops its workflow and unlinks its L2 keys, and the guard deletes the rows (the 1M cache included).

test.skip(process.env.ACTO_E2E_LIVE !== '1' || process.env.SKP_BIG !== '1', 'opt-in: ACTO_E2E_LIVE=1 SKP_BIG=1 with Redis raised');
test.use({ actionTimeout: 60_000 });

const P = 'e2e-r27';
const N = 1_000_000;
const BATCH = 50_000;
const kubectl = (...args: string[]) => execFileSync('kubectl', ['-n', 'skp', ...args], { encoding: 'utf8', maxBuffer: 1 << 26 });
const redis = (...args: string[]) => kubectl('exec', 'redis-0', '--', 'redis-cli', ...args).replace(/\r?\n$/, '');
const key = (i: number) => `artist-${String(i).padStart(7, '0')}`;
const value = (i: number) => `Artist ${i}`;

/** Bytes in use: BaseApi's container (cgroup) and Redis (used_memory). */
function baseApiBytes(): number {
  const pod = kubectl('get', 'pod', '-l', 'app=baseapi-service', '-o', 'jsonpath={.items[0].metadata.name}').trim();
  return Number(kubectl('exec', pod, '--', 'cat', '/sys/fs/cgroup/memory.current').trim());
}
const redisBytes = () => Number(/used_memory:(\d+)/.exec(redis('info', 'memory'))?.[1] ?? 0);
const run = promisify(execFile);
/** The same two readings without blocking the test (the sampler runs while the page is driven). */
async function sampleBytes(): Promise<{ api: number; redis: number }> {
  const k = (...a: string[]) => run('kubectl', ['-n', 'skp', ...a], { encoding: 'utf8' }).then((r) => r.stdout);
  const pod = (await k('get', 'pod', '-l', 'app=baseapi-service', '-o', 'jsonpath={.items[0].metadata.name}')).trim();
  const [api, info] = await Promise.all([k('exec', pod, '--', 'cat', '/sys/fs/cgroup/memory.current'), k('exec', 'redis-0', '--', 'redis-cli', 'info', 'memory')]);
  return { api: Number(api.trim()), redis: Number(/used_memory:(\d+)/.exec(info)?.[1] ?? 0) };
}
const mb = (b: number) => `${(b / 1048576).toFixed(1)} MB`;

const status = (page: Page, wf: string, s: 'running' | 'stopped') => wfNode(page, wf).locator(`.tri-st[data-status="${s}"]`);
const redLines = (page: Page) => out(page).locator('[role="listitem"]').filter({ has: page.locator('.k-err', { hasText: /^Start (refused|problem|failed) · / }) });

test('1M-row artist whitelist + 3-row album whitelist: Start goes live, L2 holds both whitelists in full', async ({ page }) => {
  test.setTimeout(15 * 60_000);
  const roots = { artist: `${P}-artists`, album: `${P}-albums` };
  const id = await seed({
    steps: [{ key: 's', name: `${P}-step`, at: { x: 300, y: 0 }, processor: NORMALIZER }],
    caches: [
      { key: 'ca', name: `${P}-artists`, at: { x: 0, y: 260 }, root: roots.artist },
      { key: 'cb', name: `${P}-albums`, at: { x: 240, y: 260 }, root: roots.album, items: { 'album-1': 'Album 1', 'album-2': 'Album 2', 'album-3': 'Album 3' } },
    ],
    payloads: [{ key: 'p', step: 's', payload: JSON.stringify({ handler: 'Acme', whitelists: roots }) }],
    workflows: [{ key: 'w', name: `${P}-wf`, at: { x: 0, y: 60 }, entry: ['s'], caches: ['ca', 'cb'], payloads: ['p'] }],
  });
  const wf = id.w!;
  try {
    const t0 = Date.now();
    for (let from = 0; from < N; from += BATCH) {
      const items: Record<string, string> = {};
      for (let i = from; i < Math.min(N, from + BATCH); i++) items[key(i)] = value(i);
      await appendItems(id.ca!, items);
    }
    expect((await getJson<Row>(`/caches/${id.ca}`)).itemCount, 'artist cache holds 1M rows').toBe(N);
    console.log(`[r27] seeded ${N} artist rows in ${((Date.now() - t0) / 1000).toFixed(1)} s`);

    const before = { api: baseApiBytes(), redis: redisBytes() };
    await openAt(page);
    await expect(status(page, wf, 'stopped')).toBeVisible({ timeout: 30_000 });
    await selectWorkflowAlone(page, wf);
    await expect(runButton(page)).toHaveText('▶ Start');

    // sample memory while it starts, asynchronously (a blocking exec here would starve the page and never click)
    let peak = { ...before };
    let sampling = true;
    const sampler = (async () => {
      while (sampling) {
        try { const now = await sampleBytes(); peak = { api: Math.max(peak.api, now.api), redis: Math.max(peak.redis, now.redis) }; } catch { /* a missed sample */ }
        await new Promise((r) => setTimeout(r, 200));
      }
    })();

    const clicked = Date.now();
    await runButton(page).click();
    await expect(runButton(page)).toHaveText('■ Stop', { timeout: 120_000 });
    await expect.poll(async () => (await getJson<string[]>('/orchestration/live')).includes(wf), { timeout: 120_000, intervals: [250] }).toBe(true);
    const liveAfter = Date.now() - clicked;
    sampling = false;
    await sampler;

    await expect(status(page, wf, 'running')).toBeVisible({ timeout: 30_000 });
    await expect(redLines(page), 'no red Start line').toHaveCount(0);
    expect(Number(redis('exists', `skp:starting:${wf}`)), 'no starting marker left').toBe(0);

    const v = redis('hget', `skp:wf:${wf}`, 'roots');
    expect((v ? (JSON.parse(v) as string[]) : []).sort(), 'L2 roots').toEqual([roots.album, roots.artist].sort());
    expect(Number(redis('scard', `skp:wf:${wf}:cache:${roots.artist}::keys`)), 'artist SCARD').toBe(N);
    expect(Number(redis('scard', `skp:wf:${wf}:cache:${roots.album}::keys`)), 'album SCARD').toBe(3);
    for (const i of [0, N - 1]) {
      expect(redis('get', `skp:wf:${wf}:cache:${roots.artist}:${key(i)}`), `L2 entry ${key(i)}`).toBe(value(i));
    }

    const after = { api: baseApiBytes(), redis: redisBytes() };
    console.log(`[r27] click → live ${(liveAfter / 1000).toFixed(1)} s`);
    console.log(`[r27] BaseApi ${mb(before.api)} → peak ${mb(peak.api)} → after ${mb(after.api)}`);
    console.log(`[r27] Redis   ${mb(before.redis)} → peak ${mb(peak.redis)} → after ${mb(after.redis)}`);
  } finally {
    await stopAndWait(wf).catch(() => null);
    try { kubectl('exec', 'redis-0', '--', 'sh', '-c', `redis-cli --scan --pattern 'skp:wf:${wf}*' | xargs -n 1000 redis-cli unlink > /dev/null`); } catch { /* none left */ }
    for (const k of [`skp:starting:${wf}`, `skp:step:${id.s}`]) { try { redis('unlink', k); } catch { /* none */ } }
  }
});
