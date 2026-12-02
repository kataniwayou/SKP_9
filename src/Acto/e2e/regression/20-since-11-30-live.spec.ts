import { mkdirSync, writeFileSync } from 'node:fs';
import { resolve } from 'node:path';
import type { Page, Route } from '@playwright/test';
import { test, expect } from '../fixtures';
import { chatPanel } from '../chatTurn';
import { cacheEdge, clickEmptyBoard, entryEdge, escapeRe, field, openAt, out, pickStep, save, selectWorkflowAlone, toolbar, wfNode, NORMALIZER } from '../helpers';
import { seed } from '../seed';
import { ENTRY_DISPATCHED, HANDED_OFF, apply, bodyOf, getJson, orchestrate, settledLogs, type LogRecord, type Row } from '../stack';

// Regression 20 (user, 2026-12-01): "gather all the modifications from yesterday up to now and plan ui in head e2e regression tests
// that include all the modifications. verify by es logs for real workflows and playwright for ui".
// Plan: docs/superpowers/plans/2026-12-01-acto-regression-since-11-30.md. One real workflow carries every change since 11-30 through
// the UI — a bent cache line (A) merged with a change made elsewhere by Push (E), a refused Start whose line names the step, the
// processor, its config schema and the required field with ids (D) sent to the chat with Ask chat (C), whose push waits for the
// user's button; a real run whose firing entry arrows show no cron (B); a conflict on the running workflow resolved through the
// chat's Keep mine (E) — and Elasticsearch must show the orchestrator firing both entries on their */10 marks, handing E off to R
// under each fire, and nothing after the stop. Live only (ACTO_E2E_LIVE=1); the cleanup stops the workflow before the rows go.
//
//    W ──▶ E (outcome-recorder, */10) ──▶ R (outcome-recorder)
//      ──▶ N (sk-normalizer, */10; its config schema requires handler, no payload until the chat adds one)
//      - - C (cache, the line bent)

test.skip(process.env.ACTO_E2E_LIVE !== '1', 'the live run: set ACTO_E2E_LIVE=1');
test.use({ actionTimeout: 60_000 });

const P = 'e2e-r20';
const RECORDER = 'outcome-recorder';
const CRON = '*/10 * * * * *';
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
const hhmmss = (ms: number) => new Date(ms).toISOString().slice(11, 23);
const log = (page: Page) => out(page).locator('[role="listitem"]');
const redLine = (page: Page, re: RegExp) => log(page).filter({ has: page.locator('.k-err', { hasText: re }) });
const textOf = async (row: ReturnType<typeof redLine>) => (await row.locator('.k-err').textContent())!;
const okLine = (page: Page, text: string) => log(page).filter({ has: page.locator('.k-ok', { hasText: text }) });
const ref = (kind: string, name: string, id: string) => `${kind} ${name} 1.0.0 [id ${id}]`;

/** A model that answers each completion with the next scripted stream (tool calls or text); records what each request sent. */
async function scriptModel(page: Page, answers: object[][]) {
  const sent: { messages: { role: string; content: string | null }[] }[] = [];
  await page.unroute('**/ai/chat/completions').catch(() => undefined);
  await page.route('**/ai/config', (r: Route) => r.fulfill({ status: 200, json: { model: 'scripted' } }));
  await page.route('**/ai/chat/completions', async (r: Route) => {
    sent.push(r.request().postDataJSON() as (typeof sent)[number]);
    const deltas = answers.shift() ?? [{ content: 'Done.' }];
    const body = [...deltas.map((d) => `data: ${JSON.stringify({ choices: [{ delta: d }] })}\n\n`), 'data: [DONE]\n\n'].join('');
    await r.fulfill({ status: 200, headers: { 'content-type': 'text/event-stream' }, body });
  });
  return sent;
}
const call = (id: string, name: string, args: object = {}) => ({ tool_calls: [{ index: 0, id, type: 'function', function: { name, arguments: JSON.stringify(args) } }] });

async function changeElsewhere(table: 'steps' | 'workflows', id: string, patch: Record<string, unknown>) {
  const row = await getJson<Row>(`/${table}/${id}`);
  const r = await apply([{ op: 'update', table, id, row: { ...bodyOf(row), ...patch }, updatedAt: row.updatedAt as string }]);
  expect(r.applied, `the change elsewhere to ${table}/${id} is stored`).toBe(true);
}

/** Drags the middle of W's dashed line to C by (dx, dy) screen pixels. */
async function bendCacheLine(page: Page, wf: string, c: string, dx: number, dy: number) {
  const at = await cacheEdge(page, wf, c).locator('path.cache-line').evaluate((el) => {
    const p = el as SVGPathElement;
    const q = p.getPointAtLength(p.getTotalLength() * 0.5);
    const m = p.getScreenCTM()!;
    return { x: q.x * m.a + q.y * m.c + m.e, y: q.x * m.b + q.y * m.d + m.f };
  });
  await page.mouse.move(at.x, at.y);
  await page.mouse.down();
  await page.mouse.move(at.x + dx, at.y + dy, { steps: 12 });
  await page.mouse.up();
}

test('every change since 11-30 on one real workflow: bent line merged by Push, a precise Start refusal fixed by the chat, a firing run with no cron labels, a conflict kept as mine through the chat; Elasticsearch shows the fires', async ({ page }) => {
  test.setTimeout(12 * 60_000);
  const id = await seed({
    steps: [
      { key: 'E', name: `${P}-E`, at: { x: 300, y: 40 }, processor: RECORDER, next: ['R'] },
      { key: 'R', name: `${P}-R`, at: { x: 600, y: 40 }, processor: RECORDER },
      { key: 'N', name: `${P}-N`, at: { x: 300, y: 260 }, processor: NORMALIZER },
    ],
    caches: [{ key: 'C', name: `${P}-C`, root: `${P}-C`, at: { x: 0, y: 420 } }],
    workflows: [{ key: 'W', name: `${P}-wf`, at: { x: 0, y: 130 }, entry: ['E', 'N'], caches: ['C'], entryCrons: { E: CRON, N: CRON } }],
  });
  const { W, E, R, N, C } = id as Record<'W' | 'E' | 'R' | 'N' | 'C', string>;
  const evidence: Record<string, unknown> = { ids: id };
  let started = false;
  try {
    await openAt(page);
    await expect(cacheEdge(page, W, C)).toHaveCount(1);

    // ── A + E: a bent cache line, a description changed elsewhere; Push pulls it in and stores both ─────────────────────────
    await bendCacheLine(page, W, C, -60, 50);
    await clickEmptyBoard(page);
    await changeElsewhere('workflows', W, { description: 'changed elsewhere' });
    expect((await save(page)).applied, 'the push went through').toBe(true);
    await expect(okLine(page, 'Pulled 1 change made elsewhere')).toHaveCount(1);
    const wf1 = await getJson<Row>(`/workflows/${W}`);
    expect(wf1.description, 'theirs, pulled in').toBe('changed elsewhere');
    expect((wf1.cacheBends as unknown[]).length, 'mine, the bend').toBe(1);
    evidence.bend = wf1.cacheBends;

    // ── D: Start is refused; the line names the step, its processor, the config schema and the required field, each with its id ─
    await selectWorkflowAlone(page, W);
    await toolbar(page, 'workflow').getByRole('button', { name: '▶ Start' }).click();
    const problem = redLine(page, /^Start problem · /);
    await expect(problem).toHaveCount(1);
    const line = await textOf(problem);
    expect(line).toMatch(new RegExp(`^${escapeRe(`Start problem · ${ref('workflow', `${P}-wf`, W)} — ${ref('step', `${P}-N`, N)} has no payload in this workflow, but the config schema `)}\\S+ \\S+ \\[id [^\\]]+\\] of processor ${escapeRe(NORMALIZER)} \\S+ \\[id [^\\]]+\\] requires: handler${escapeRe(`. Fix: add a payload on ${ref('step', `${P}-N`, N)} in this workflow with handler; push, then start the workflow again`)}$`));
    expect(line, 'no generic title').not.toMatch(/Step has no payload its config schema requires/);
    evidence.startProblem = line;

    // ── C: Ask chat; the chat sets the payload and pushes, the push waits for the user's button ──────────────────────────────
    const sent = await scriptModel(page, [
      [call('t1', 'set_payload', { workflow_id: W, step_id: N, payload: '{"handler": "Acme", "whitelists": {"artist": "e2e-artist-root", "album": "e2e-album-root"}}' })],
      [call('t2', 'push')],
      [{ content: 'Added the handler payload on the step and pushed.' }],
    ]);
    await problem.getByRole('button', { name: 'Ask chat' }).click();
    await expect(chatPanel(page).locator('.chat-user').last()).toHaveText(line);
    const q = chatPanel(page).getByRole('group', { name: 'Question' });
    await expect(q.getByRole('button', { name: 'Push' }), 'the push is the user\'s to approve').toBeVisible();
    expect((await getJson<Row>(`/workflows/${W}`)).assignmentIds as string[], 'nothing pushed before the button').toEqual([]);
    await q.getByRole('button', { name: 'Push' }).click();
    await expect(chatPanel(page).locator('.chat-model').last()).toHaveText('Added the handler payload on the step and pushed.');
    expect(sent[0]!.messages.at(-1)).toEqual({ role: 'user', content: line });
    const links = (await getJson<Row>(`/workflows/${W}`)).assignmentIds as string[];
    expect(links).toHaveLength(1);
    expect(JSON.parse((await getJson<Row>(`/assignments/${links[0]}`)).payload as string)).toEqual({ handler: 'Acme', whitelists: { artist: 'e2e-artist-root', album: 'e2e-album-root' } });

    // ── B: Start; the arrows fire and show no cron label ────────────────────────────────────────────────────────────────────
    await selectWorkflowAlone(page, W);
    const tStart = Date.now();
    await toolbar(page, 'workflow').getByRole('button', { name: '▶ Start' }).click();
    started = true;
    await expect(wfNode(page, W).locator('.tri-st[data-status="running"]')).toBeVisible({ timeout: 30_000 });
    for (const s of [E, N]) await expect(entryEdge(page, W, s).locator('.entry-cron'), 'a firing arrow shows no cron').toHaveCount(0);

    // ── E: a conflict on the running workflow; the chat's Keep mine waits for the user; Push stores mine; the run goes on ─────
    await pickStep(page, R);
    await field(page, 'Name').fill(`${P}-R-mine`);
    await clickEmptyBoard(page);
    await changeElsewhere('steps', R, { name: `${P}-R-theirs` });
    expect((await save(page)).sent, 'the push stops on the conflict').toBe(false);
    const conflict = redLine(page, /changed elsewhere in the same field/);
    await expect(conflict).toHaveCount(1);
    const cline = await textOf(conflict);
    expect(cline).toBe(`Push refused · ${ref('step', `${P}-R-mine`, R)} — changed elsewhere in the same field: name is "${P}-R-theirs" there, "${P}-R-mine" here. Fix: take the stored version of those fields, or keep yours (it overwrites theirs), then push`);
    evidence.conflict = cline;
    await scriptModel(page, [[call('t3', 'keep_mine', { ids: [R] })], [{ content: 'Kept yours.' }]]);
    await conflict.getByRole('button', { name: 'Ask chat' }).click();
    await expect(q.getByRole('button', { name: 'Keep mine' })).toBeVisible();
    await q.getByRole('button', { name: 'Keep mine' }).click();
    await expect(chatPanel(page).locator('.chat-model').last()).toHaveText('Kept yours.');
    await expect(page.locator('button.keep-mine')).toHaveCount(0);
    expect((await save(page)).applied).toBe(true);
    expect((await getJson<Row>(`/steps/${R}`)).name).toBe(`${P}-R-mine`);
    await expect(wfNode(page, W).locator('.tri-st[data-status="running"]'), 'editing never stops the run').toBeVisible();

    // ── the run: ~35 s, then Stop ─────────────────────────────────────────────────────────────────────────────────────────
    const runFor = 35_000 - (Date.now() - tStart);
    if (runFor > 0) await sleep(runFor);
    await selectWorkflowAlone(page, W);
    const tStop = Date.now();
    await toolbar(page, 'workflow').getByRole('button', { name: '■ Stop' }).click();
    await expect(wfNode(page, W).locator('.tri-st[data-status="stopped"]')).toBeVisible({ timeout: 30_000 });
    started = false;
    await sleep(15_000); // a quiet tail: nothing may fire after the stop

    // ── Elasticsearch: the orchestrator's own records ─────────────────────────────────────────────────────────────────────
    const all = await settledLogs({ 'attributes.WorkflowId': W }, tStart, Date.now(), { floorMs: 15_000 });
    const fmt = (d: LogRecord) => d.attributes['{OriginalFormat}'];
    const dispatched = all.filter((d) => fmt(d) === ENTRY_DISPATCHED);
    const handed = all.filter((d) => fmt(d) === HANDED_OFF);
    const name: Record<string, string> = { [E]: 'E', [R]: 'R', [N]: 'N' };
    evidence.dispatched = dispatched.map((d) => `${hhmmss(d.at)} ${name[d.attributes.StepId!] ?? d.attributes.StepId} ${d.attributes.CorrelationId}`);
    evidence.handedOff = handed.map((d) => `${hhmmss(d.at)} ${name[d.attributes.StepId!] ?? d.attributes.StepId} -> ${name[d.attributes.NextStepId!] ?? d.attributes.NextStepId} ${d.attributes.CorrelationId}`);
    const during = dispatched.filter((d) => d.at <= tStop + 2_000);
    const ofE = during.filter((d) => d.attributes.StepId === E), ofN = during.filter((d) => d.attributes.StepId === N);
    expect(ofE.length, 'E fired on its */10 marks while running').toBeGreaterThanOrEqual(2);
    expect(ofN.length, 'N fired with E (one cron group)').toBe(ofE.length);
    for (const d of ofE) {
      expect(ofN.some((n) => n.attributes.CorrelationId === d.attributes.CorrelationId), `N shares E's fire ${d.attributes.CorrelationId}`).toBe(true);
      expect(new Date(d.at).getUTCSeconds() % 10, `on a */10 mark (${hhmmss(d.at)})`).toBeLessThanOrEqual(2);
    }
    const eToR = handed.filter((d) => d.attributes.StepId === E && d.attributes.NextStepId === R);
    for (const d of ofE.slice(0, -1)) {
      expect(eToR.some((h) => h.attributes.CorrelationId === d.attributes.CorrelationId), `E handed off to R under ${d.attributes.CorrelationId}`).toBe(true);
    }
    expect(dispatched.filter((d) => d.at > tStop + 2_000), 'nothing fires after the stop').toEqual([]);
  } finally {
    if (started) await orchestrate('stop', W);
    const dir = resolve(process.cwd(), 'test-results');
    mkdirSync(dir, { recursive: true });
    writeFileSync(resolve(dir, 'regression-20-evidence.json'), JSON.stringify(evidence, null, 2));
  }
});
