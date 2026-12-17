// The Metrics overlay's live regression (specs 30 and 31), headed, with real traffic:
//   node scripts/e2e-metrics.mjs [--preflight] [--no-feed] [--no-model] [--warm <s>] [playwright test arguments]
// The conclusion's model: KIMI_* from this environment, else from the acto pod (never printed or written); --no-model: none.
// 1. Preflight: BaseAPI and Prometheus forwards, the two real workflows running, skp-kafka up, Python for the feed.
// 2. tools/simulate-endless-feed.py in the background, 5 files every 7.5 s (40/min; the chain imports at most 50/min),
//    --no-wipe so the run deletes nothing on the node. Through scripts/feed-shim.py when App Control blocks confluent_kafka.
// 3. A warm-up, then a check that Prometheus sees messages consumed; then Playwright headed with ACTO_E2E_LIVE=1.
// 4. The feed is stopped whatever happens. Its output: <temp>/acto-e2e-feed.log (Playwright empties test-results/ as it starts).
// Plan: docs/superpowers/plans/2026-12-14-acto-metrics-e2e.md (Task 2).
import { spawn, spawnSync } from 'node:child_process';
import { createWriteStream, readFileSync, unlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const ACTO = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const REPO = resolve(ACTO, '..', '..');
const API = `${process.env.SKP_API ?? 'http://localhost:18080'}/api/v1`;
const PROM = process.env.SKP_PROM ?? 'http://localhost:19090';
const CHAIN = '8cfdbcdb-a7e0-4a7d-9b4d-e4120ccacf02';
const SPECS = ['e2e/regression/30-metrics-live.spec.ts', 'e2e/regression/31-metrics-design-live.spec.ts', 'e2e/regression/32-metrics-drag-live.spec.ts'];

const args = process.argv.slice(2);
const flag = (f) => { const i = args.indexOf(f); if (i < 0) return false; args.splice(i, 1); return true; };
const value = (f, d) => { const i = args.indexOf(f); if (i < 0) return d; const v = args[i + 1]; args.splice(i, 2); return v; };
const preflightOnly = flag('--preflight');
const noFeed = flag('--no-feed');
const noModel = flag('--no-model');
const warmS = Number(value('--warm', '90'));

const say = (m) => console.log(`[e2e:metrics] ${m}`);
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const getJson = async (url) => { const r = await fetch(url); if (!r.ok) throw new Error(`${url} answered ${r.status}`); return r.json(); };
const python = process.platform === 'win32' ? 'python' : 'python3';

/** Which way the feed runs: the tool itself, or through the shim, or null when Python can't run it at all. */
function feedCommand() {
  const tool = resolve(REPO, 'tools', 'simulate-endless-feed.py');
  if (spawnSync(python, ['-c', 'import confluent_kafka'], { stdio: 'ignore' }).status === 0) return [tool];
  if (spawnSync(python, ['--version'], { stdio: 'ignore' }).status === 0) return [resolve(ACTO, 'scripts', 'feed-shim.py')];
  return null;
}

async function preflight() {
  const checks = [];
  const check = async (name, fn, fix) => {
    try { const note = await fn(); checks.push(true); say(`ok   ${name}${note ? ` (${note})` : ''}`); } catch (e) { checks.push(false); say(`FAIL ${name}: ${e.message} -> ${fix}`); }
  };
  await check('BaseAPI and the real workflows', async () => {
    const live = await getJson(`${API}/orchestration/live`);
    const wfs = await getJson(`${API}/workflows`);
    const napole = wfs.find((w) => /napole/i.test(w.name) && live.includes(w.id));
    if (!live.includes(CHAIN)) throw new Error('the chain 8cfdbcdb… is not running');
    if (!napole) throw new Error('no napole workflow is running');
    return `chain and ${napole.name} running`;
  }, 'run tools/dev-up-after-restart.ps1');
  await check('Prometheus', async () => { const r = await fetch(`${PROM}/-/ready`); if (r.status !== 200) throw new Error(`ready answered ${r.status}`); }, `port-forward svc/prometheus to ${PROM}`);
  await check('skp-kafka', async () => {
    const r = spawnSync('docker', ['inspect', '-f', '{{.State.Running}}', 'skp-kafka'], { encoding: 'utf8' });
    if (r.stdout.trim() !== 'true') throw new Error('not running');
  }, 'docker start skp-kafka (never -Up: it wipes data)');
  if (!noFeed) await check('the feed', async () => {
    const cmd = feedCommand();
    if (!cmd) throw new Error(`${python} does not run`);
    return cmd[0].endsWith('feed-shim.py') ? 'confluent_kafka blocked: through scripts/feed-shim.py' : 'confluent_kafka';
  }, 'install Python 3, or run the feed yourself and pass --no-feed');
  return checks.every(Boolean);
}

/** Messages consumed per second over every processor, now. */
async function consumedRate() {
  const q = encodeURIComponent('sum(rate(pipeline_messages_consumed_total[1m]))');
  const body = await getJson(`${PROM}/api/v1/query?query=${q}`);
  return Number(body.data.result[0]?.value[1] ?? 0);
}

/** Where the running feed's pid is kept, so a run killed too hard to clean up is cleaned up by the next one's preflight. */
const PID_FILE = resolve(tmpdir(), 'acto-e2e-feed.pid');
function killTree(pid) {
  if (process.platform === 'win32') spawnSync('taskkill', ['/PID', String(pid), '/T', '/F'], { stdio: 'ignore' });
  else try { process.kill(pid, 'SIGINT'); } catch { /* gone */ }
}
function stop(child) {
  if (child && child.exitCode === null && child.signalCode === null) killTree(child.pid);
  try { unlinkSync(PID_FILE); } catch { /* none */ }
}
/** A feed a previous run left behind (the runner was killed outright): stopped before this run starts its own. */
function stopLeftover() {
  let pid;
  try { pid = Number(readFileSync(PID_FILE, 'utf8').trim()); } catch { return; }
  try { process.kill(pid, 0); say(`stopping a feed a previous run left running (pid ${pid})`); killTree(pid); } catch { /* not running */ }
  try { unlinkSync(PID_FILE); } catch { /* none */ }
}

stopLeftover();
const ok = await preflight();
if (preflightOnly || !ok) process.exit(ok ? 0 : 1);

let feed = null;
const cleanUp = () => { stop(feed); feed = null; };
for (const sig of ['SIGINT', 'SIGTERM', 'SIGBREAK', 'SIGHUP']) process.on(sig, () => { cleanUp(); process.exit(130); });
process.on('exit', cleanUp);

if (!noFeed) {
  const logPath = resolve(tmpdir(), 'acto-e2e-feed.log');
  const log = createWriteStream(logPath, { flags: 'a' });
  // a serial of its own each run: the importer reads a re-seeded path as the same lineage and absorbs it
  const serial = String(100000 + (Math.floor(Date.now() / 1000) % 900000));
  feed = spawn(python, [...feedCommand(), '--interval', '7.5', '--no-wipe', '--start-serial', serial], { cwd: REPO, stdio: ['ignore', 'pipe', 'pipe'] });
  feed.stdout.pipe(log); feed.stderr.pipe(log);
  writeFileSync(PID_FILE, String(feed.pid));
  feed.on('exit', (code) => say(`the feed stopped (${code})`));
  say(`the feed runs (pid ${feed.pid}, serial ${serial}, log ${logPath}); warming up ${warmS}s`);
  await sleep(warmS * 1000);
}
let rate = await consumedRate();
for (let waited = 0; rate <= 0 && waited < 120; waited += 10) { await sleep(10_000); rate = await consumedRate(); }
if (rate <= 0) { say('FAIL: nothing is consumed (sum of pipeline_messages_consumed_total rates is 0)'); cleanUp(); process.exit(1); }
say(`consumed ${rate.toFixed(2)}/s over every processor; running the specs`);

/**
 * The chat model's settings for the Metrics conclusion (spec §6.4): the environment's when set, else the acto pod's (as spec
 * 21 takes them), handed to Vite's /ai proxy through the child's environment only: never printed, never written.
 */
function modelEnv() {
  const names = ['KIMI_API_KEY', 'KIMI_BASE_URL', 'KIMI_MODEL_ID'];
  if (noModel) { say('model: off (--no-model); the conclusion asserts "not configured"'); return Object.fromEntries(names.map((n) => [n, ''])); }
  if (names.every((n) => process.env[n])) { say('model: from this environment'); return {}; }
  const got = {};
  for (const n of names) {
    const r = spawnSync('kubectl', ['-n', 'skp', 'exec', 'deploy/acto', '--', 'printenv', n], { encoding: 'utf8', timeout: 20_000 });
    if (r.status !== 0 || !r.stdout.trim()) { say('model: not configured (the acto pod has no KIMI_*); the conclusion asserts "not configured"'); return {}; }
    got[n] = r.stdout.trim();
  }
  say('model: from the acto pod');
  return got;
}

const env = { ...process.env, ...modelEnv(), ACTO_E2E_LIVE: '1', ACTO_SLOWMO: process.env.ACTO_SLOWMO ?? '350', ...(feed ? { ACTO_FEED: '1' } : {}) };
const files = args.some((a) => a.endsWith('.spec.ts')) ? [] : SPECS;
// on Windows npx runs through cmd, so an argument with a space or | (-g "M4|M5") is quoted for it
const win = process.platform === 'win32';
const quote = (a) => (win && /[\s|&<>^"]/.test(a) ? `"${a.replace(/"/g, '\\"')}"` : a);
const pw = spawn('npx', ['playwright', 'test', '--headed', ...files, ...args].map(quote), { cwd: ACTO, stdio: 'inherit', env, shell: win });
pw.on('exit', (code, signal) => { cleanUp(); process.exit(signal ? 1 : code ?? 1); });
