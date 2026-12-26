import { mkdirSync, writeFileSync } from 'node:fs';
import { resolve } from 'node:path';
import type { Page } from '@playwright/test';
import { test, expect } from '../fixtures';
import {
  CRON, buildComplex, centreOf, expectEvidence, maxGap, expectRouteFollowsConditions, lineOnPoints, near, pt, routeOf, type Complex,
} from '../complex';
import {
  cacheEdge, caNode, clickEmptyBoard, entryEdge, openAt, outLine, pickEdge, pickStep, pickWorkflow, save, selbar, selectWorkflowAlone, stNode,
  toolbar, waitLoaded, wfNode, wireEdge,
} from '../helpers';
import { metricsTab, nextBoardPoll, openMetricsTab, stickyFor, stickyOf, stickyOrder, stickyText } from '../metrics';
import { oracle, promAt } from '../prom';
import { ES, getJson, readAll, realDifferences, settledLogs, stopAndWait, type Row } from '../stack';

// Regression 50 (plan docs/superpowers/plans/2026-12-25-acto-cleanup-and-regression-since-12-17.md, Task 3) [user, 2026-12-24: "ui in
// head e2e regression tests that include all the modifications. verify by es logs for real workflows and playwright for ui, also
// the workflows must be complex"]. The complex graph of e2e/complex.ts is drawn with the mouse, pushed, reloaded and run for real:
//   G  points and lines on their points, built, stored and reloaded; each used point steady on hover (C8, C9, C16)
//   E  ES: each line taken exactly when its target's condition accepts the source's result; the shared entry fires for both
//   L  the look follows the truth: green rings and running frames only while live; hover glow and picked halo; cards keep the press
//   S  sticky entries match Prometheus during the run; M the Memory row's "full in" rule (C1, C4)
//   R  Remove refused while running; after Stop, Remove of a workflow that ran leaves nothing scheduled (C3)
//   Z  real workflows undisturbed (ES) and no real row changed beyond its place
// Live only (ACTO_E2E_LIVE=1): starts and stops only its own e2e-r50 workflows. Evidence: test-results/regression-50-evidence.json.

test.skip(process.env.ACTO_E2E_LIVE !== '1', 'the live run: set ACTO_E2E_LIVE=1');
test.use({ actionTimeout: 60_000 });

const P = 'e2e-r50';
const ZOOM = 0.6;
const PERIOD_MS = 10_000;
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
const evidence: Record<string, unknown> = {};
const writeEvidence = () => {
  const dir = resolve(process.cwd(), 'test-results');
  mkdirSync(dir, { recursive: true });
  writeFileSync(resolve(dir, 'regression-50-evidence.json'), JSON.stringify(evidence, null, 2));
};
const live = () => getJson<string[]>('/orchestration/live');

/** The next fire of a sec-min-hour cron with wildcard day fields strictly after `from`, or null (spec 29). */
function nextFire(cron: string, from: number): number | null {
  const f = cron.trim().split(/\s+/);
  if (f.length < 6 || f.slice(3, 6).some((x) => x !== '*' && x !== '?')) return null;
  const ok = (field: string, v: number, max: number) => field.split(',').some((part) => {
    const [range, stepS] = part.split('/');
    const step = stepS ? Number(stepS) : 1;
    let lo: number, hi: number;
    if (range === '*' || range === '?') { lo = 0; hi = max; } else if (range!.includes('-')) { [lo, hi] = range!.split('-').map(Number) as [number, number]; } else { lo = Number(range); hi = stepS ? max : lo; }
    return v >= lo && v <= hi && (v - lo) % step === 0;
  });
  for (let t = Math.floor(from / 1000) * 1000 + 1000; t <= from + 86_400_000; t += 1000) {
    const d = new Date(t);
    if (ok(f[0]!, d.getUTCSeconds(), 59) && ok(f[1]!, d.getUTCMinutes(), 59) && ok(f[2]!, d.getUTCHours(), 23)) return t;
  }
  return null;
}
/** A workflow's shortest entry period in ms (from its crons), or null when none can be read. */
function periodOf(w: Row): number | null {
  const ps = Object.values((w.entryCrons ?? {}) as Record<string, string>).map((c) => {
    const a = nextFire(c, Date.now()); const b = a === null ? null : nextFire(c, a);
    return a !== null && b !== null ? b - a : null;
  }).filter((v): v is number => v !== null);
  return ps.length ? Math.min(...ps) : null;
}

/** 1+3: every line of the graph runs from its source point to its target point; every point has its size at this zoom. */
async function checkGeometry(page: Page, g: Complex, ids: Record<string, string>, when: string) {
  await page.mouse.move(5, 5);
  await page.waitForTimeout(250);
  const wf = (k: string) => wfNode(page, ids[k]!), st = (k: string) => stNode(page, ids[k]!), ca = (k: string) => caNode(page, ids[k]!);
  for (const e of g.entries) await lineOnPoints(entryEdge(page, ids[e.from]!, ids[e.to]!), wf(e.from), e.fromPt, st(e.to), e.toPt);
  for (const w of g.wires) await lineOnPoints(wireEdge(page, ids[w.from]!, ids[w.to]!), st(w.from), w.fromPt, st(w.to), w.toPt);
  for (const l of g.cacheLines) await lineOnPoints(cacheEdge(page, ids[l.from]!, ids[l.to]!), wf(l.from), l.fromPt, ca(l.to), l.toPt);
  // a step's points hold 6 px on screen from 100 % down to 33 % [user, 2026-12-25]; a workflow's and a cache's are 5 board px
  const sizes = await page.locator('.react-flow__handle.port.used').evaluateAll((hs, z) => hs.map((h) => ({ is: h.getBoundingClientRect().width, want: h.closest('.node') ? 6 : 5 * z })), ZOOM);
  expectEvidence(sizes, `${when}: used points`, g.entries.length + g.wires.length);
  for (const s of sizes) expect(Math.abs(s.is - s.want), `${when}: a used point is ${s.want} screen px at zoom ${ZOOM}`).toBeLessThan(0.6);
}

/** The stored points of a line, or the classic ones when the row names none. */
const storedOr = (list: unknown, key: string, id: string, classic: [number, number]) => {
  const p = ((list ?? []) as Array<Record<string, unknown>>).find((x) => x[key] === id);
  return [p?.from ?? classic[0], p?.to ?? classic[1]];
};

test('50 · the complex graph, built, pushed, reloaded and run: ES follows the conditions, the board follows ES', async ({ page }) => {
  test.setTimeout(20 * 60_000);
  // preconditions
  const realLive = await live();
  expect(realLive.length, 'the cluster runs a real workflow (tools/dev-up-after-restart.ps1)').toBeGreaterThan(0);
  expect((await fetch(ES)).ok, `Elasticsearch answers on ${ES}`).toBe(true);
  const before = await readAll();
  const t0 = Date.now();

  await openAt(page, { x: 0, y: 0 }, ZOOM);
  const g = await buildComplex(page, P);
  await checkGeometry(page, g, g.ids, 'built');

  // ── G: Push, the stored points, reload ───────────────────────────────────────────────────────────────────────────────
  const answer = await save(page);
  expect(answer.applied, 'the complex graph pushes').toBe(true);
  const ids = Object.fromEntries(Object.entries(g.ids).map(([k, v]) => [k, answer.made?.[v] ?? v]));
  evidence.ids = ids;
  const [wfs, steps] = await Promise.all([getJson<Row[]>('/workflows'), getJson<Row[]>('/steps')]);
  const row = (rows: Row[], k: string) => rows.find((r) => r.id === ids[k])!;
  for (const e of g.entries) expect(storedOr(row(wfs, e.from).entryPoints, 'stepId', ids[e.to]!, [0, 2]), `stored entry ${e.from}→${e.to}`).toEqual([e.fromPt, e.toPt]);
  for (const w of g.wires) expect(storedOr(row(steps, w.from).wirePoints, 'nextStepId', ids[w.to]!, [0, 2]), `stored wire ${w.from}→${w.to}`).toEqual([w.fromPt, w.toPt]);
  for (const l of g.cacheLines) expect(storedOr(row(wfs, l.from).cachePoints, 'cacheId', ids[l.to]!, [6, 3]), `stored cache line ${l.from}→${l.to}`).toEqual([l.fromPt, l.toPt]);
  for (const k of ['C', 'RF', 'RA', 'XC', 'XF', 'RN']) expect(row(steps, k).entryCondition, `${k}'s condition stored`).toBe(g.wires.find((w) => w.to === k)!.cond);
  for (const e of g.entries) expect((row(wfs, e.from).entryCrons as Record<string, string>)[ids[e.to]!], `${e.from}'s cron`).toBe(CRON);
  const svg = await fetch(`${process.env.SKP_API ?? 'http://localhost:18080'}/api/v1/workflows/${ids.W1}.svg`);
  expect(svg.ok, "W1's stored diagram").toBe(true);
  const svgText = await svg.text();
  for (const k of ['E', 'C', 'RF', 'RA']) expect(svgText, `the diagram draws ${k}`).toContain(g.names[k]!);
  await page.reload();
  await waitLoaded(page);
  await checkGeometry(page, g, ids, 'reloaded');
  // C16: each used point keeps its centre when its card is hovered
  for (const k of ['E', 'X', 'XC', 'RA']) {
    const card = stNode(page, ids[k]!);
    for (const n of [0, 1, 2, 3]) {
      const h = pt(card, n);
      if (!(await h.evaluate((e) => e.classList.contains('used')))) continue;
      await page.mouse.move(5, 5); await page.waitForTimeout(200);
      const rest = await centreOf(h);
      const c = await centreOf(card.locator('.node'));
      await page.mouse.move(c.x, c.y); await page.waitForTimeout(250);
      expect(near(await centreOf(h), rest), `${k} p${n} keeps its centre on hover`).toBeLessThan(0.2);
    }
  }

  // ── E + L + S + M: run W1, W2, W3 ───────────────────────────────────────────────────────────────────────────────────
  const runIds = [ids.W1!, ids.W2!, ids.W3!];
  let tStart = 0, tStop = 0;
  try {
    for (const k of ['W1', 'W2', 'W3']) {
      await selectWorkflowAlone(page, ids[k]!);
      await toolbar(page, 'workflow').getByRole('button', { name: '▶ Start' }).click();
      await expect(outLine(page, `${g.names[k]}: Start requested`)).toHaveCount(1);
    }
    await expect.poll(async () => { const l = await live(); return runIds.every((i) => l.includes(i)); }, { timeout: 60_000 }).toBe(true);
    tStart = Date.now();

    // R (part 1): Remove is refused while W2 runs
    await selectWorkflowAlone(page, ids.W2!);
    const remove = toolbar(page, 'workflow').getByRole('button', { name: 'Remove' });
    await expect(remove).toBeDisabled();
    await expect(remove).toHaveAttribute('title', 'Stop the workflow first');
    await clickEmptyBoard(page);

    // L: green rings and running frames while live
    for (const k of ['W1', 'W2', 'W3']) await expect(wfNode(page, ids[k]!).locator('.tri.running'), `${k} wears the running ring`).toHaveCount(1, { timeout: 15_000 });
    for (const k of ['E', 'X']) await expect(stNode(page, ids[k]!).locator('.node.running'), `${k} wears the running frame`).toHaveCount(1, { timeout: 15_000 });
    // L: every card keeps the press: at each card's centre the topmost element is the card's, never a line over it
    for (const k of ['E', 'C', 'RF', 'RA', 'X', 'XC', 'XF', 'RN']) {
      const c = await centreOf(stNode(page, ids[k]!).locator('.node'));
      const inCard = await page.evaluate(({ x, y }) => !!document.elementFromPoint(x, y)?.closest('.react-flow__node'), c);
      expect(inCard, `${k}'s middle is the card's, not a line's`).toBe(true);
    }
    // L: a line glows on hover and keeps its colour, over a neutral halo, when picked
    for (const [from, to] of [['E', 'RF'], ['X', 'XC'], ['XC', 'RN']] as const) {
      const edge = wireEdge(page, ids[from]!, ids[to]!);
      const colour = await edge.locator('path.wire').evaluate((p) => getComputedStyle(p).stroke);
      const hit = await edge.locator('path.wire-hit').evaluate((el) => {
        const p = el as SVGPathElement, m = p.getScreenCTM()!, q = p.getPointAtLength(p.getTotalLength() * 0.5);
        return { x: q.x * m.a + q.y * m.c + m.e, y: q.x * m.b + q.y * m.d + m.f };
      });
      await page.mouse.move(hit.x, hit.y); await page.waitForTimeout(250);
      expect(await edge.locator('path.wire').evaluate((p) => getComputedStyle(p).filter), `${from}→${to} glows on hover`).toContain('drop-shadow');
      await pickEdge(page, edge);
      expect(await edge.locator('path.wire').evaluate((p) => getComputedStyle(p).stroke), `${from}→${to} keeps its colour when picked`).toBe(colour);
      expect(await edge.locator('path.line-halo.inner').evaluate((p) => getComputedStyle(p).stroke), `${from}→${to} has its halo`).not.toBe('transparent');
      await clickEmptyBoard(page);
    }

    // S: the expander and the recorder stuck to the top bar, reordered by drag; they match Prometheus during the run
    const pid = (k: string) => steps.find((s) => s.id === ids[k])!.processorId as string;
    const [pE, pX] = [pid('E'), pid('X')];
    const tick = () => metricsTab(page).getByRole('checkbox', { name: 'Sticky on the top bar' });
    await page.evaluate(() => localStorage.setItem('acto.layers', JSON.stringify({ metrics: true, intervalS: 5 })));
    await page.reload(); await waitLoaded(page);
    for (const k of ['E', 'X']) { await openMetricsTab(page, ids[k]!); if (!(await tick().isChecked())) await tick().check(); }
    await expect.poll(() => stickyOrder(page)).toEqual(expect.arrayContaining([pE, pX]));
    const a = (await stickyOf(page, pE).boundingBox())!, b = (await stickyOf(page, pX).boundingBox())!;
    const first = a.x < b.x ? pE : pX, [fa, sb] = a.x < b.x ? [a, b] : [b, a];
    await page.mouse.move(sb.x + sb.width / 2, sb.y + sb.height / 2); await page.mouse.down();
    await page.mouse.move(fa.x + 4, fa.y + fa.height / 2, { steps: 8 }); await page.mouse.up();
    await expect.poll(async () => (await stickyOrder(page)).indexOf(first) > (await stickyOrder(page)).indexOf(first === pE ? pX : pE)).toBe(true);
    const tries: unknown[] = []; const pending = new Set([pE, pX]);
    for (let poll = 1; poll <= 4 && pending.size > 0; poll++) {
      const t = await nextBoardPoll(page);
      for (const p of [...pending]) {
        const [got, o] = await Promise.all([stickyText(page, p), oracle(p, t)]);
        tries.push({ p, t, got, want: stickyFor(o) });
        if (JSON.stringify(got) === JSON.stringify(stickyFor(o))) pending.delete(p);
      }
    }
    evidence.sticky = tries;
    expect([...pending], `sticky entries that matched Prometheus on no poll: ${JSON.stringify(tries)}`).toEqual([]);

    // M: the Memory row says "full in" only when the 15-min trend would fill the limit within 24 h
    const memTries: unknown[] = [];
    for (const k of ['E', 'X']) {
      await openMetricsTab(page, ids[k]!);
      let ok = false;
      for (let poll = 1; poll <= 3 && !ok; poll++) {
        const t = await nextBoardPoll(page);
        const P2 = `processorId="${pid(k)}"`;
        const [mem, lim, trend] = await Promise.all([
          promAt(`max(pipeline_container_memory_bytes{${P2}})`, t), promAt(`max(pipeline_container_memory_limit_bytes{${P2}})`, t),
          promAt(`max(deriv(pipeline_container_memory_bytes{${P2}}[15m]))`, t),
        ]).then((rs) => rs.map((r) => r[0]?.value ?? NaN));
        const fullSoon = trend! > 0 && (lim! - mem!) / trend! < 86_400;
        const text = (await metricsTab(page).locator('.mt-row[data-row="memory"] .mt-value').textContent()) ?? '';
        memTries.push({ k, t, mem, lim, trend, fullSoon, text });
        ok = fullSoon ? /full in/.test(text) : /steady/.test(text);
      }
      expect(ok, `${k}'s Memory row follows the 24 h rule: ${JSON.stringify(memTries)}`).toBe(true);
    }
    evidence.memory = memTries;

    // E: let each entry fire at least 3 times
    await sleep(Math.max(0, tStart + 3.5 * PERIOD_MS - Date.now()));
    const now = Date.now();
    const routes: Record<string, unknown> = {};
    for (const k of ['W1', 'W2', 'W3']) {
      const route = await routeOf(ids[k]!, tStart - 5_000, now);
      expectEvidence(route.dispatched, `${k}'s entry dispatches`, 2);
      const mine = k === 'W1' ? g.wires.filter((w) => w.from === 'E') : g.wires.filter((w) => w.from !== 'E');
      routes[k] = expectRouteFollowsConditions(route, mine, ids);
      // the results are what the probe found: the expander fails (no envelope), the recorders complete
      for (const [s, want] of Object.entries(g.expected)) {
        const got = route.results.get(ids[s]!) ?? [];
        if (got.length) expect(new Set(got), `${k}: ${s} reports ${want}`).toEqual(new Set([want]));
      }
      if (k !== 'W1') expect(route.dispatched.every((d) => d.attributes.StepId === ids.X), `${k} enters the shared step X`).toBe(true);
    }
    // the hand-offs that must happen did, in some workflow (positive evidence, not only "nothing wrong")
    evidence.routes = routes;
    expect(JSON.stringify(routes)).toContain('taken ×');
    expect(JSON.stringify(routes)).toContain('refused ×0');
  } finally {
    for (const i of runIds) if ((await live()).includes(i)) await stopAndWait(i).catch(() => null);
    tStop = Date.now();
    writeEvidence();
  }

  // L: after Stop the rings go out; ES: nothing dispatches for them after the stop has settled
  for (const k of ['W1', 'W2', 'W3']) await expect(wfNode(page, ids[k]!).locator('.tri.running'), `${k}'s ring goes out`).toHaveCount(0, { timeout: 15_000 });
  await sleep(3 * PERIOD_MS);
  for (const k of ['W1', 'W2', 'W3']) {
    const after = (await settledLogs({ 'attributes.WorkflowId': ids[k]! }, tStop + 5_000, Date.now(), { settleOnEmpty: true }))
      .filter((r) => r.attributes['{OriginalFormat}'] === 'dispatched an entry step');
    expect(after, `${k} fires no more after Stop`).toHaveLength(0);
  }

  // ── R: Remove W2, XF and RN together, after a real run ──────────────────────────────────────────────────────────────
  await clickEmptyBoard(page);
  await pickWorkflow(page, ids.W2!);
  await pickStep(page, ids.XF!, true);
  await pickStep(page, ids.RN!, true);
  const bar = selbar(page);
  await bar.getByRole('button', { name: 'Remove' }).click();
  await expect(bar.locator('.selbar-ask')).toContainText('Remove these 3 items from BaseAPI now');
  await bar.getByRole('button', { name: 'Remove' }).click();
  await expect(outLine(page, /^Removed .* from BaseAPI/)).toBeVisible();
  const tRemoved = Date.now();
  for (const [table, k] of [['workflows', 'W2'], ['steps', 'XF'], ['steps', 'RN']] as const) {
    const r = await fetch(`${process.env.SKP_API ?? 'http://localhost:18080'}/api/v1/${table}/${ids[k]}`);
    expect(r.status, `${k} is gone from BaseAPI`).toBe(404);
  }
  await expect(page.locator('.react-flow__node.ghost'), 'Remove leaves no ghost').toHaveCount(0);
  await sleep(3 * PERIOD_MS);
  const w2After = await settledLogs({ 'attributes.WorkflowId': ids.W2! }, tRemoved, Date.now(), { settleOnEmpty: true });
  expect(w2After.filter((r) => r.attributes['{OriginalFormat}'] === 'dispatched an entry step'), 'the removed W2 never fires again').toHaveLength(0);

  // ── Z: the real workflows ran undisturbed, and no real row changed beyond its place ────────────────────────────────
  const tEnd = Date.now();
  const undisturbed: Record<string, unknown> = {};
  for (const w of wfs.filter((x) => realLive.includes(x.id) && !x.name.startsWith('e2e-'))) {
    const period = periodOf(w);
    // filtered in Elasticsearch: a busy chain logs more than one read holds (5000), and a cut read looked like a silence
    const read = await settledLogs({ 'attributes.WorkflowId': w.id, 'attributes.{OriginalFormat}': 'dispatched an entry step' }, t0, tEnd, { settleOnEmpty: true });
    expect(read.length, `${w.name}: the read was not cut at its cap`).toBeLessThan(5000);
    const d = read.map((r) => r.at).sort((x, y) => x - y);
    expect(await live(), `${w.name} still live`).toContain(w.id);
    if (period === null || period * 3 > tEnd - t0) {
      // a slow cron: its dispatches in the window are exactly its own fire times (none missed, none extra), each within 5 s
      const fires: number[] = [];
      for (const c of Object.values((w.entryCrons ?? {}) as Record<string, string>)) {
        for (let t = nextFire(c, t0); t !== null && t < tEnd - 15_000; t = nextFire(c, t)) fires.push(t);
      }
      undisturbed[w.name] = { period, fires: fires.map((t) => new Date(t).toISOString()), dispatched: d.map((t) => new Date(t).toISOString()) };
      for (const f of fires) expect(d.some((t) => Math.abs(t - f) < 5_000), `${w.name} fired at ${new Date(f).toISOString()} as its cron says`).toBe(true);
      for (const t of d) expect(fires.some((f) => Math.abs(t - f) < 5_000) || t > tEnd - 15_000, `${w.name} dispatched only on its cron (${new Date(t).toISOString()})`).toBe(true);
      continue;
    }
    expectEvidence(d, `${w.name}'s dispatches while the spec ran`, 2);
    const gap = maxGap(d, tEnd);
    undisturbed[w.name] = { period, count: d.length, maxGap: gap };
    expect(gap, `${w.name}: no silence over 2 periods, to the end of the window`).toBeLessThanOrEqual(2 * period + 2_000);
  }
  evidence.undisturbed = undisturbed;
  writeEvidence();
  expect(realDifferences(before, await readAll())).toEqual([]);
});

