import { mkdirSync, writeFileSync } from 'node:fs';
import { resolve } from 'node:path';
import type { Locator, Page } from '@playwright/test';
import { test, expect } from '../fixtures';
import { EXPANDER, dragBy, field, flowPos, openAt, outLine, save, saveButton, selectWorkflowAlone, stNode, toolbar, waitLoaded, wfNode } from '../helpers';
import { seed } from '../seed';
import { closeShow, openShow, showPop, showRow } from '../showMenu';
import { allLines, changeLine, changesHead, closeChanges, openChanges, section } from '../changesMenu';
import {
  ENTRY_COMPLETED, ENTRY_DISPATCHED, ES, HANDED_OFF, apply, bodyOf, getJson, readAll, realDifferences, settledLogs, stopAndWait,
  type LogRecord, type Row,
} from '../stack';

// Regression 29 (user, 2026-12-13): "verify by es logs for real workflows and playwright". The changes list says a push is
// layout only; this proves it from the orchestrator's own records in Elasticsearch:
//   L1. the REAL running workflows: their entry step cards are moved in the UI, the list says 0 workflow changes, Push; every
//       real row is as it was beyond location, and each real workflow dispatches after the push and that fire finishes.
//   L2. an e2e- workflow: a payload change through the key label (a workflow change) and a move (layout); Push, Start; it
//       dispatches and finishes; while it runs a layout-only push changes nothing in its rhythm; Stop, and it goes quiet.
// Evidence: test-results/regression-29-evidence.json. Live only (ACTO_E2E_LIVE=1). Start/Stop only of the e2e- workflow.
// Plan: docs/superpowers/plans/2026-12-13-acto-regression-12-13.md (Task 3).

test.skip(process.env.ACTO_E2E_LIVE !== '1', 'the live run: set ACTO_E2E_LIVE=1');
test.use({ actionTimeout: 60_000 });
test.describe.configure({ mode: 'serial' });

const P = 'e2e-r29';
const CRON = '*/10 * * * * *';
const BUDGET_MS = 6 * 60_000;
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
const iso = (ms: number) => new Date(ms).toISOString();
const evidence: Record<string, unknown> = {};
const labels = (page: Page, step: string) => stNode(page, step).locator('button.key-chip');
const writeEvidence = () => {
  const dir = resolve(process.cwd(), 'test-results');
  mkdirSync(dir, { recursive: true });
  writeFileSync(resolve(dir, 'regression-29-evidence.json'), JSON.stringify(evidence, null, 2));
};

/** The next fire of a sec-min-hour cron with wildcard day fields strictly after `from`, or null (as spec 14). */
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
const nextOf = (w: Row, from: number) => Object.values((w.entryCrons ?? {}) as Record<string, string>)
  .map((c) => nextFire(c, from)).filter((v): v is number => v !== null).sort((a, b) => a - b)[0] ?? null;

/** Puts the card at screen (400, 220) of the board (zoom 1) through the remembered view and a reload. */
async function lookAt(page: Page, card: Locator) {
  const at = await flowPos(card);
  await page.evaluate((v) => localStorage.setItem('acto.view', JSON.stringify(v)), { x: 400 - at.x, y: 220 - at.y, zoom: 1, selection: null });
  await page.reload();
  await waitLoaded(page);
  await expect(card).toBeVisible();
}
/** Same board spot: a fractional location read back from the card's transform or a push may differ in the last digits. */
const near = (a: unknown, b: unknown) => Math.abs((a as number) - (b as number)) < 0.01;
/** Drags a card by exactly (dx, dy) at zoom 1: React Flow starts a drag only past the 6 px click slop and counts the
 *  move from there, so a 7 px nudge starts it first and the rest of the move is counted in full. */
async function dragExact(page: Page, card: Locator, dx: number, dy: number) {
  const b = (await card.boundingBox())!;
  const x = b.x + 30, y = b.y + 15, nudge = dx >= 0 ? 7 : -7;
  await page.mouse.move(x, y);
  await page.mouse.down();
  await page.mouse.move(x + nudge, y);
  await page.mouse.move(x + nudge + dx, y + dy, { steps: 10 });
  await page.mouse.up();
}
/** The workflow's dispatches in [from, to], and which of them finished (completed or handed off), by correlation id. */
async function firesOf(workflowId: string, from: number, to: number) {
  const recs = await settledLogs({ 'attributes.WorkflowId': workflowId }, from, to, { floorMs: 15_000 });
  const fmt = (r: LogRecord) => r.attributes['{OriginalFormat}'];
  const dispatched = recs.filter((r) => fmt(r) === ENTRY_DISPATCHED);
  const done = new Set(recs.filter((r) => fmt(r) === ENTRY_COMPLETED || fmt(r) === HANDED_OFF).map((r) => r.attributes.CorrelationId));
  return { dispatched, finished: dispatched.filter((d) => done.has(d.attributes.CorrelationId)) };
}

test('29 · L1 real workflows: a layout-only push changes nothing they run (ES)', async ({ page }) => {
  test.setTimeout(BUDGET_MS + 6 * 60_000);
  const live = await getJson<string[]>('/orchestration/live');
  expect(live.length, 'the cluster runs a real workflow (tools/dev-up-after-restart.ps1)').toBeGreaterThan(0);
  expect((await fetch(ES)).ok, `Elasticsearch answers on ${ES}`).toBe(true);
  const workflows = (await getJson<Row[]>('/workflows')).filter((w) => live.includes(w.id) && !w.name.startsWith('e2e-'));
  const before = await readAll();
  const t0 = Date.now();

  // in the UI: each running real workflow's first entry step card moved 80 px; a real cache hidden in Show ▾ (a view only)
  await page.goto('/');
  await waitLoaded(page);
  const moved = [...new Set(workflows.map((w) => (w.entryStepIds as string[])[0]!))];
  let cacheName: string | null = null;
  try {
  for (const s of moved) {
    await lookAt(page, stNode(page, s));
    const was = await flowPos(stNode(page, s));
    await dragBy(page, stNode(page, s), 80, 0, { x: 30, y: 15 });
    await expect.poll(async () => (await flowPos(stNode(page, s))).x).not.toBe(was.x);
  }
  await openShow(page);
  const cacheRow = showPop(page).locator('label.show-it', { has: page.locator('svg ellipse') }).first();
  cacheName = (await cacheRow.locator('.nm').innerText()).trim();
  await showRow(page, cacheName).uncheck();
  await closeShow(page);

  await openChanges(page);
  const head = await changesHead(page);
  evidence.l1List = { head, lines: await allLines(page).allInnerTexts() };
  expect(head).toMatch(new RegExp(`^${moved.length} unsaved rows? · 0 workflow changes · ${moved.length} layout only$`));
  for (const s of moved) await expect(section(page, 'layout').locator(`.chg-it[data-key="step:${s}"] .what`)).toHaveText('moved');
  await closeChanges(page);
  await save(page);
  const t1 = Date.now();
  expect(realDifferences(before, await readAll()), 'every real row as it was, location aside').toEqual([]);

  // each running real workflow: a dispatch after t1 that finishes (waited up to its next fire + 120 s, the fire at most BUDGET_MS)
  const l1: Record<string, unknown> = {};
  for (const w of workflows) {
    const n1 = nextOf(w, t1);
    if (n1 === null || n1 - t1 > BUDGET_MS) { l1[w.name] = { awaited: false, nextFireAfterT1: n1 ? iso(n1) : null }; continue; }
    // 120 s: the logs reach Elasticsearch in batches, a minute late at times
    const end = n1 + 120_000;
    let fires = await firesOf(w.id, t1, Math.min(Date.now(), end));
    while (fires.finished.length === 0 && Date.now() < end) { await sleep(5_000); fires = await firesOf(w.id, t1, Date.now()); }
    l1[w.name] = {
      awaited: true, nextFireAfterT1: iso(n1),
      dispatched: fires.dispatched.map((d) => `${iso(d.at)} ${d.attributes.StepId} ${d.attributes.CorrelationId}`),
      finished: fires.finished.map((d) => d.attributes.CorrelationId),
    };
    expect(fires.finished.length, `${w.name} dispatched after the push and that fire finished`).toBeGreaterThan(0);
    expect(await getJson<string[]>('/orchestration/live'), `${w.name} still runs`).toContain(w.id);
  }
  evidence.l1 = { t0: iso(t0), t1: iso(t1), workflows: l1 };
  writeEvidence();

  } finally {
    // the layout put back as it was through the UI, so the push republishes each real workflow's Kibana diagram too; a card
    // that did not land exactly is put back by a location-only apply (its diagram then stays as moved) and the test fails
    const trail: unknown[] = [];
    for (const s of moved) {
      await lookAt(page, stNode(page, s));
      const was = before.steps.find((x) => x.id === s)!;
      for (let tries = 0; tries < 3; tries++) {
        const at = await flowPos(stNode(page, s));
        const dx = (was.boardX as number) - at.x, dy = (was.boardY as number) - at.y;
        if (Math.abs(dx) < 0.01 && Math.abs(dy) < 0.01) break;
        await dragExact(page, stNode(page, s), dx, dy);
      }
      trail.push({ id: s, was: [was.boardX, was.boardY], card: await flowPos(stNode(page, s)) });
    }
    if (await saveButton(page).isEnabled()) await save(page);
    const rows = await getJson<Row[]>('/steps');
    const off = moved.filter((s) => { const r = rows.find((x) => x.id === s)!, was = before.steps.find((x) => x.id === s)!; return !near(r.boardX, was.boardX) || !near(r.boardY, was.boardY); });
    if (off.length) {
      await apply(off.map((s) => {
        const was = before.steps.find((r) => r.id === s)!, now = rows.find((r) => r.id === s)!;
        return { op: 'update' as const, table: 'steps', id: s, row: { ...bodyOf(now), boardX: was.boardX, boardY: was.boardY }, updatedAt: now.updatedAt as string };
      }));
    }
    if (cacheName) { await openShow(page); await showRow(page, cacheName).check(); await closeShow(page); }
    evidence.l1Restore = { throughUi: off.length === 0, putBackByApply: off, trail, rowsAfterPush: moved.map((s) => { const r = rows.find((x) => x.id === s)!; return [s, r.boardX, r.boardY]; }) };
    writeEvidence();
    expect(off, 'every moved card put back exactly through the UI (its diagram republished)').toEqual([]);
  }
});

test('29 · L2 an e2e- workflow: a workflow change, then a layout-only push while it runs (ES)', async ({ page }) => {
  test.setTimeout(6 * 60_000);
  const id = await seed({
    steps: [{ key: 's1', name: `${P}-s1`, at: { x: 300, y: 60 }, processor: EXPANDER }],
    payloads: [{ key: 'p1', step: 's1', payload: '{"maxDepth": 2}' }],
    workflows: [{ key: 'wf', name: `${P}-wf`, at: { x: 40, y: 60 }, entry: ['s1'], payloads: ['p1'], entryCrons: { s1: CRON } }],
  });
  await openAt(page);

  // a workflow change through the key label, and a layout change
  await selectWorkflowAlone(page, id.wf!);
  await labels(page, id.s1!).nth(0).click();
  await field(page, 'Payload').fill('{"maxDepth": 3}');
  await dragBy(page, wfNode(page, id.wf!).locator('.tri'), 0, 40);
  await openChanges(page);
  expect(await changesHead(page), (await allLines(page).allInnerTexts()).join(' | ')).toBe('3 unsaved rows · 1 workflow change · 2 layout only');
  await expect(changeLine(page, `assignment:${id.p1}`)).toContainText(`@ ${P}-wf`);
  // the triangle and the step were both picked (the key label keeps the triangle), so the drag moved both
  await expect(section(page, 'layout').locator(`.chg-it[data-key="workflow:${id.wf}"] .what`)).toHaveText('moved');
  await expect(section(page, 'layout').locator(`.chg-it[data-key="step:${id.s1}"] .what`)).toHaveText('moved');
  evidence.l2ListBeforeStart = await allLines(page).allInnerTexts();
  await closeChanges(page);
  await save(page);
  expect(JSON.parse((await getJson<Row & { payload: string }>(`/assignments/${id.p1}`)).payload)).toEqual({ maxDepth: 3 });

  // Start in the UI: it dispatches every 10 s and each fire finishes
  await selectWorkflowAlone(page, id.wf!);
  await toolbar(page, 'workflow').getByRole('button', { name: '▶ Start' }).click();
  const tStart = Date.now();
  await expect(outLine(page, `${P}-wf: Start requested`)).toHaveCount(1);
  let fires = await firesOf(id.wf!, tStart, Date.now());
  while (fires.finished.length < 3 && Date.now() < tStart + 60_000) { await sleep(5_000); fires = await firesOf(id.wf!, tStart, Date.now()); }
  expect(fires.finished.length, '3 fires finished within 60 s of Start').toBeGreaterThanOrEqual(3);

  // while it runs: a layout-only push
  await dragBy(page, stNode(page, id.s1!), 0, 60);
  await openChanges(page);
  expect(await changesHead(page)).toBe('1 unsaved row · 0 workflow changes · 1 layout only');
  await closeChanges(page);
  await save(page);
  const t1 = Date.now();
  await sleep(45_000);
  const around = await firesOf(id.wf!, t1 - 30_000, t1 + 40_000);
  const stamps = around.dispatched.map((d) => d.at);
  const gaps = stamps.slice(1).map((t, i) => t - stamps[i]!);
  expect(stamps.filter((t) => t > t1).length, 'it dispatches after the layout push').toBeGreaterThanOrEqual(3);
  expect(Math.max(...gaps), 'no gap of more than 2 periods around the layout push').toBeLessThanOrEqual(22_000);
  expect(await getJson<string[]>('/orchestration/live')).toContain(id.wf);

  // Stop, and it goes quiet; the real workflows still run
  await stopAndWait(id.wf!);
  const tStop = Date.now();
  await sleep(25_000);
  const after = await firesOf(id.wf!, tStop + 2_000, Date.now());
  expect(after.dispatched.length, 'nothing dispatched after Stop').toBe(0);
  const live = await getJson<string[]>('/orchestration/live');
  expect(live.filter((w) => !w.startsWith(id.wf!)).length, 'the real workflows still run').toBeGreaterThan(0);
  evidence.l2 = {
    start: iso(tStart), layoutPush: iso(t1), stop: iso(tStop),
    dispatchedAroundLayoutPush: around.dispatched.map((d) => `${iso(d.at)} ${d.attributes.CorrelationId}`),
    gapsMs: gaps, finishedAfterStart: fires.finished.length,
  };
  writeEvidence();
});
