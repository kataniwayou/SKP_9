import { execFileSync } from 'node:child_process';
import { resolve } from 'node:path';
import type { Page } from '@playwright/test';
import { test, expect } from '../fixtures';
import { NORMALIZER, openAt, out, runButton, selectWorkflowAlone, wfNode } from '../helpers';
import { seed, type SeedSpec } from '../seed';
import { ES, LOG_INDEX, getJson, stopAndWait, type LogRecord, type Row } from '../stack';

// Regression 24 (2026-12-02): the SK Normalizer names its whitelists by role. Its payload has no `cacheRoot` any more but
// `"whitelists": { "artist": <cache root>, "album": <cache root> }`; processor sk-normalizer points at config schema
// sk-normalizer-config-v5 5.0.0 (src/tests/BaseApi.Tests/Schemas/sknormalizer-config.json): roles artist/album only, roots
// non-empty with no ':', additionalProperties false (so `cacheRoot` is refused), and handler Acme requires both roles. Start's
// payloadConfigSchema gate refuses a payload that does not fit (Output: a red `Start refused` plus `Start problem` lines naming the
// payload, the step, the config schema and each error). Acme looks the artist up, then (only when listed) the album; its outcome
// verdicts are WhitelistVerdict Listed / ArtistUnlisted / AlbumUnlisted, each lookup logged with WhitelistRole/Root/Value/Verdict.
//
// 1 Acme with the artist role only: Start from the toolbar is refused; a Start problem line names `album`; nothing live.
// 2 a misspelled role (`artsit`) and the old `cacheRoot`: each Start is refused with a Start problem line; nothing live.
// 3 Acme with both roles and both caches linked: Start runs; L2 `roots` holds both roots, each key set's SCARD = itemCount.
// 4 Sample with no whitelists: Start runs (no role needed).
// 5 (SKP_FEED=1 only) the real chain, read-only: one approved feed cycle; Elasticsearch shows WhitelistVerdict outcomes (≥ 1
//   Listed, no old ArtistVerdict) and lookups by role on chain-artists / chain-albums, no more album lookups than listed artists.
//
// Live only (ACTO_E2E_LIVE=1; Redis through `kubectl -n skp exec redis-0`, Elasticsearch on SKP_ES_URL). Steps 1–4 run sk-normalizer
// with no cron (nothing fires). Everything is named e2e-r24-; each test stops its workflows and removes their L2 keys (incl.
// skp:starting:{id}), and the guard deletes the rows. Test 5 never stops, edits or starts the real chain.

test.skip(process.env.ACTO_E2E_LIVE !== '1', 'the live run: set ACTO_E2E_LIVE=1');
test.use({ actionTimeout: 60_000 });

const P = 'e2e-r24';
const CHAIN = '8cfdbcdb-a7e0-4a7d-9b4d-e4120ccacf02'; // filefetcher-archiveexpander-chain
const SKN = '4af50f2a-fdb2-489b-8931-63136e60ec6c'; // processor sk-normalizer
const CONFIG = 'sk-normalizer-config-v5';
const REPO = resolve(process.cwd(), '..', '..');

const kubectl = (...args: string[]) => execFileSync('kubectl', ['-n', 'skp', ...args], { encoding: 'utf8', maxBuffer: 1 << 26 });
const redis = (...args: string[]) => kubectl('exec', 'redis-0', '--', 'redis-cli', ...args).replace(/\r?\n$/, '');
const rootsOf = (wf: string): string[] => { const v = redis('hget', `skp:wf:${wf}`, 'roots'); return v ? (JSON.parse(v) as string[]) : []; };
const keySet = (wf: string, root: string) => `skp:wf:${wf}:cache:${root}::keys`;
const items = (tag: string, n: number) => Object.fromEntries(Array.from({ length: n }, (_, i) => [`${tag}-${i}`, `${tag} ${i}`]));
const live = () => getJson<string[]>('/orchestration/live');

/** Stops the workflow (waits until it left the live set), then removes its L2 keys, its starting marker and its steps' name keys. */
async function stopAndClean(wf: string, steps: string[]) {
  await stopAndWait(wf).catch(() => null);
  try {
    kubectl('exec', 'redis-0', '--', 'sh', '-c', `redis-cli --scan --pattern 'skp:wf:${wf}*' | xargs -n 1000 redis-cli unlink > /dev/null`);
  } catch { /* nothing left to remove */ }
  for (const k of [`skp:starting:${wf}`, ...steps.map((s) => `skp:step:${s}`)]) { try { redis('unlink', k); } catch { /* none */ } }
}

/**
 * One workflow whose only (entry) step runs sk-normalizer with `payload`, linking the given caches (root → items). `dx` shifts
 * the whole group right, so two seeded in one test do not overlap on the board (a triangle on top of another takes its click).
 */
function oneStep(tag: string, payload: string, caches: Record<string, Record<string, string>> = {}, dx = 0): SeedSpec {
  const roots = Object.keys(caches);
  return {
    steps: [{ key: 's', name: `${P}-${tag}-step`, at: { x: dx + 300, y: 0 }, processor: NORMALIZER }],
    caches: roots.map((root, i) => ({ key: `c${i}`, name: `${P}-${tag}-cache-${i}`, at: { x: dx + i * 240, y: 260 }, root, items: caches[root] })),
    payloads: [{ key: `${tag}-p`, step: 's', payload }],
    workflows: [{ key: 'w', name: `${P}-${tag}-wf`, at: { x: dx, y: 60 }, entry: ['s'], caches: roots.map((_, i) => `c${i}`), payloads: [`${tag}-p`] }],
  };
}

const status = (page: Page, wf: string, s: 'running' | 'stopped') => wfNode(page, wf).locator(`.tri-st[data-status="${s}"]`);
const log = (page: Page) => out(page).locator('[role="listitem"]');
const redLine = (page: Page, re: RegExp | string) => log(page).filter({ has: page.locator('.k-err', { hasText: re }) });

/** Selects the workflow on the board and presses ▶ Start on its toolbar. */
async function pressStart(page: Page, wf: string) {
  await openAt(page);
  await expect(status(page, wf, 'stopped')).toBeVisible({ timeout: 20_000 });
  await selectWorkflowAlone(page, wf);
  await expect(runButton(page)).toHaveText('▶ Start');
  await runButton(page).click();
}

/** A Start refused by the payload gate: one red Start refused, a Start problem on the payload naming the config schema and `mentions`. */
async function expectRefused(page: Page, wf: string, mentions: RegExp) {
  await expect(redLine(page, new RegExp(`^Start refused · .*\\[id ${wf}\\]`))).toHaveCount(1, { timeout: 60_000 });
  const problem = redLine(page, /^Start problem · .*does not fit the config /).filter({ hasText: CONFIG });
  await expect(problem, 'one payload problem naming the config schema').toHaveCount(1, { timeout: 30_000 });
  await expect(problem).toContainText(mentions);
  await expect(runButton(page)).toHaveText('▶ Start', { timeout: 30_000 });
  await expect(runButton(page)).toBeEnabled();
  expect(await live(), 'not live').not.toContain(wf);
  expect(Number(redis('exists', `skp:starting:${wf}`)), 'no starting marker left').toBe(0);
  await expect(status(page, wf, 'stopped')).toBeVisible();
}

async function expectRunning(page: Page, wf: string) {
  await expect(runButton(page)).toHaveText('■ Stop', { timeout: 60_000 });
  await expect(status(page, wf, 'running')).toBeVisible({ timeout: 30_000 });
  expect(await live(), 'live').toContain(wf);
  await expect(redLine(page, /^Start (refused|problem|failed) · /), 'no red Start line').toHaveCount(0);
}

test('1 Acme with the artist role only is refused at Start: a Start problem line names album; nothing live', async ({ page }) => {
  test.setTimeout(4 * 60_000);
  const artists = `${P}-artists-only`;
  const id = await seed(oneStep('noalbum', JSON.stringify({ handler: 'Acme', whitelists: { artist: artists } }), { [artists]: items('artist', 3) }));
  try {
    await pressStart(page, id.w!);
    await expectRefused(page, id.w!, /album/);
  } finally {
    await stopAndClean(id.w!, [id.s!]);
  }
});

test('2 a misspelled role and the old cacheRoot are each refused at Start with a Start problem line; nothing live', async ({ page }) => {
  test.setTimeout(5 * 60_000);
  const roots = { a: `${P}-typo-artists`, b: `${P}-typo-albums` };
  const typo = await seed(oneStep('typo', JSON.stringify({ handler: 'Acme', whitelists: { artsit: roots.a, album: roots.b } }), { [roots.a]: items('a', 2), [roots.b]: items('b', 2) }));
  const old = await seed(oneStep('old', JSON.stringify({ handler: 'Acme', cacheRoot: roots.a }), {}, 900));
  try {
    // a role the schema does not have (and Acme then misses its artist role)
    await pressStart(page, typo.w!);
    await expectRefused(page, typo.w!, /artsit|artist/);

    // the old payload: cacheRoot is no property any more, and Acme has no whitelists
    await pressStart(page, old.w!);
    await expectRefused(page, old.w!, /cacheRoot|whitelists/);
  } finally {
    await stopAndClean(typo.w!, [typo.s!]);
    await stopAndClean(old.w!, [old.s!]);
  }
});

test('3 Acme with both roles and both caches starts; L2 roots hold both, each key set as large as its cache', async ({ page }) => {
  test.setTimeout(4 * 60_000);
  const roots = { artist: `${P}-artists`, album: `${P}-albums` };
  const A = items('artist', 4);
  const B = items('album', 3);
  const id = await seed(oneStep('both', JSON.stringify({ handler: 'Acme', whitelists: roots }), { [roots.artist]: A, [roots.album]: B }));
  try {
    await pressStart(page, id.w!);
    await expectRunning(page, id.w!);
    expect([...rootsOf(id.w!)].sort(), 'L2 roots').toEqual([roots.album, roots.artist].sort());
    for (const [cache, root, n] of [[id.c0!, roots.artist, 4], [id.c1!, roots.album, 3]] as const) {
      const row = await getJson<Row>(`/caches/${cache}`);
      expect(row.itemCount, `${root}: itemCount`).toBe(n);
      expect(Number(redis('scard', keySet(id.w!, root))), `${root}: SCARD`).toBe(row.itemCount);
    }
  } finally {
    await stopAndClean(id.w!, [id.s!]);
  }
});

test('4 Sample with no whitelists starts (no role needed)', async ({ page }) => {
  test.setTimeout(4 * 60_000);
  const id = await seed(oneStep('sample', JSON.stringify({ handler: 'Sample' })));
  try {
    await pressStart(page, id.w!);
    await expectRunning(page, id.w!);
  } finally {
    await stopAndClean(id.w!, [id.s!]);
  }
});

// ---- 5: the real chain's records in Elasticsearch -------------------------------------------------------------------

/** Records since `from` of the chain's sk-normalizer, matching every term and having every field in `exists`. */
async function chainRecords(from: number, terms: Record<string, string>, exists: string[] = []): Promise<LogRecord[]> {
  const filter: unknown[] = [
    { term: { 'attributes.WorkflowId': CHAIN } },
    { term: { 'attributes.ProcessorId': SKN } },
    ...Object.entries(terms).map(([k, v]) => ({ term: { [k]: v } })),
    ...exists.map((field) => ({ exists: { field } })),
    { range: { '@timestamp': { gte: from, format: 'epoch_millis' } } },
  ];
  const r = await fetch(`${ES}/${LOG_INDEX}/_search`, {
    method: 'POST', headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ size: 10_000, sort: [{ '@timestamp': 'asc' }], query: { bool: { filter } } }),
  });
  const text = await r.text();
  if (!r.ok) throw new Error(`elasticsearch search answered ${r.status}: ${text.slice(0, 400)}`);
  return (JSON.parse(text) as { hits: { hits: { _source: Record<string, unknown> }[] } }).hits.hits.map(({ _source: s }) => ({
    at: Number(s['@timestamp']), attributes: (s.attributes ?? {}) as Record<string, string>,
    body: ((s.body as { text?: string } | undefined)?.text) ?? '', service: '', level: String(s.severity_text ?? ''), raw: s,
  }));
}

const tally = (rs: LogRecord[], k: string) => rs.reduce<Record<string, number>>((m, r) => { const v = r.attributes[k] ?? '(none)'; m[v] = (m[v] ?? 0) + 1; return m; }, {});

test('5 the real chain after one approved feed cycle: WhitelistVerdict outcomes, lookups by role, album only after a listed artist', async () => {
  test.skip(process.env.SKP_FEED !== '1', 'feeds the real chain one cycle of 30 files: set SKP_FEED=1');
  test.setTimeout(10 * 60_000);
  expect(await live(), 'the chain runs (this test never starts it)').toContain(CHAIN);
  const t0 = Date.now();
  execFileSync('python', ['tools/simulate-approved-feed.py', '--cycles', '1', '--no-wipe'], { cwd: REPO, stdio: 'inherit', timeout: 5 * 60_000 });

  // poll until the chain's cron has picked the files up and the outcomes are indexed, then once more until two reads agree
  const read = async () => ({
    outcomes: await chainRecords(t0, { 'attributes.VerdictKind': 'WhitelistVerdict' }),
    lookups: await chainRecords(t0, {}, ['attributes.WhitelistRole']),
  });
  const deadline = Date.now() + 4 * 60_000;
  let now = await read();
  while (Date.now() < deadline && !(now.outcomes.some((r) => r.attributes.Verdict === 'Listed') && now.lookups.some((r) => r.attributes.WhitelistRole === 'album'))) {
    await new Promise((r) => setTimeout(r, 10_000));
    now = await read();
  }
  for (let i = 0; i < 6; i++) {
    await new Promise((r) => setTimeout(r, 15_000));
    const next = await read();
    const same = next.outcomes.length === now.outcomes.length && next.lookups.length === now.lookups.length;
    now = next;
    if (same) break;
  }
  const { outcomes, lookups } = now;
  const artist = lookups.filter((r) => r.attributes.WhitelistRole === 'artist');
  const album = lookups.filter((r) => r.attributes.WhitelistRole === 'album');
  const summary = `verdicts ${JSON.stringify(tally(outcomes, 'Verdict'))}; artist ${JSON.stringify(tally(artist, 'WhitelistVerdict'))}; album ${JSON.stringify(tally(album, 'WhitelistVerdict'))}`;
  console.log(`[r24] since ${new Date(t0).toISOString()}: ${summary}`);

  expect(outcomes.filter((r) => r.attributes.Verdict === 'Listed').length, `≥ 1 Listed: ${summary}`).toBeGreaterThanOrEqual(1);
  for (const r of outcomes) expect(['Listed', 'ArtistUnlisted', 'AlbumUnlisted'], 'a WhitelistVerdict value').toContain(r.attributes.Verdict);
  expect((await chainRecords(t0, { 'attributes.VerdictKind': 'ArtistVerdict' })).length, 'no old ArtistVerdict').toBe(0);

  expect(artist.length, `artist lookups: ${summary}`).toBeGreaterThan(0);
  expect(album.length, `album lookups: ${summary}`).toBeGreaterThan(0);
  expect(new Set(artist.map((r) => r.attributes.WhitelistRoot)), 'artist root').toEqual(new Set(['chain-artists']));
  expect(new Set(album.map((r) => r.attributes.WhitelistRoot)), 'album root').toEqual(new Set(['chain-albums']));
  const listedArtists = artist.filter((r) => r.attributes.WhitelistVerdict === 'Listed').length;
  expect(album.length, `an album is looked up only after a listed artist: ${summary}`).toBeLessThanOrEqual(listedArtists);
});
