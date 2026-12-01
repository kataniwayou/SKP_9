import type { Page, Route } from '@playwright/test';
import { test, expect } from '../fixtures';
import { clickEmptyBoard, escapeRe, field, openAt, out, pickStep, save, selectWorkflowAlone, toolbar, validateStored } from '../helpers';
import { chatPanel, needsChat, say } from '../chatTurn';
import { query } from '../db';
import { seed } from '../seed';
import { apply, bodyOf, getJson, type Row } from '../stack';

// Regression 18 (user, 2026-12-01): "can you phrase the message that it can be paste as is on chat panel and it will be resolved",
// then: "the chat can save and stop/start by user final approval", "the id is must for user too, but you can collapse it",
// "optional ask chat is approved".
// Every red Output line reads "<what failed> · <kind> <name> <version> [id <id>] — <reason>. Fix: <fix>", and a fix only the user can
// do says "(yours: the chat cannot do this)". The id is the row's own (read here from Postgres), shown collapsed and whole on a click;
// a copied line carries it whole. Ask chat on a red line opens the chat and sends the line exactly as it would be pasted; the chat's
// fix that ends in Save, Start, Stop or Take stored waits for the user's buttons. The model is scripted here (page.route) so the path
// is checked whatever the provider's state; the last test asks the real model, when it is configured.

const P = 'e2e-fail18';
const log = (page: Page) => out(page).locator('[role="listitem"]');
/** The red line whose text matches, and its text as the page holds it (what a copy carries). */
const redLine = (page: Page, re: RegExp) => log(page).filter({ has: page.locator('.k-err', { hasText: re }) });
const textOf = async (row: ReturnType<typeof redLine>) => (await row.locator('.k-err').textContent())!;

async function changeElsewhere(table: 'steps', id: string, patch: Record<string, unknown>) {
  const row = await getJson<Row>(`/${table}/${id}`);
  await apply([{ op: 'update', table, id, row: { ...bodyOf(row), ...patch }, updatedAt: row.updatedAt as string }]);
}

/** A model that answers each completion with the next scripted stream; records what each request sent. */
async function scriptModel(page: Page, ...answers: object[][]) {
  const sent: { messages: { role: string; content: string | null }[] }[] = [];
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

/** A step saved, then renamed here while another writer renames it too: the push stops on the conflict (the same field both sides). */
async function staleSave(page: Page, tag: string) {
  const id = await seed({ steps: [{ key: 's', name: `${P}-${tag}`, at: { x: 300, y: 120 } }] });
  await openAt(page);
  await pickStep(page, id.s!);
  await field(page, 'Name').fill(`${P}-${tag}-mine`);
  await clickEmptyBoard(page);
  await changeElsewhere('steps', id.s!, { name: `${P}-${tag}-theirs` });
  expect((await save(page)).applied, 'refused').toBe(false);
  return id.s!;
}

test('a refused Save\'s red line: the step by kind, name, version and its Postgres id, the reason and the fix; the id collapsed, whole on a click, whole in a copy', async ({ page }) => {
  const s = await staleSave(page, 'form');
  expect(query(`select id from steps where id = '${s}'`), 'the id in the line is the row\'s own').toEqual([[s]]);
  const row = redLine(page, /changed elsewhere in the same field/);
  await expect(row).toHaveCount(1);
  expect(await textOf(row)).toBe(`Push refused · step ${P}-form-mine 1.0.0 [id ${s}] — changed elsewhere in the same field: name is "${P}-form-theirs" there, "${P}-form-mine" here. Fix: take the stored version of those fields, or keep yours (it overwrites theirs), then push`);
  const oid = row.locator('.oid');
  const collapsed = (await oid.boundingBox())!.width;
  const whole = await oid.evaluate((el) => el.scrollWidth);
  expect(collapsed, 'collapsed to its start').toBeLessThan(whole - 40);
  await expect(oid).toHaveAttribute('aria-expanded', 'false');
  await oid.click();
  await expect(oid).toHaveAttribute('aria-expanded', 'true');
  expect((await oid.boundingBox())!.width, 'whole on a click').toBeGreaterThanOrEqual(whole - 1);
  await oid.click();
  // a copy of the collapsed line carries the whole id: select the line's text and read the selection
  const copied = await row.locator('.k-err').evaluate((el) => {
    const r = document.createRange(); r.selectNodeContents(el);
    const sel = window.getSelection()!; sel.removeAllRanges(); sel.addRange(r);
    return sel.toString();
  });
  expect(copied).toContain(`[id ${s}]`);
  await expect(row.getByRole('button', { name: 'Ask chat' })).toBeEnabled();
  await expect(log(page).filter({ has: page.locator('.k-ok') }).getByRole('button', { name: 'Ask chat' }), 'no Ask chat on a green line').toHaveCount(0);
});

test('Ask chat sends the red line as it would be pasted and shows the hidden chat; the chat\'s Take stored waits for the user, and the stored step is taken', async ({ page }) => {
  const sent = await scriptModel(page, [call('t1', 'take_stored')], [{ content: 'Took the stored step.' }]);
  const s = await staleSave(page, 'ask');
  const row = redLine(page, /changed elsewhere in the same field/);
  const line = await textOf(row);
  await page.getByRole('button', { name: 'Hide chat' }).click();
  await expect(chatPanel(page)).toBeHidden();
  await row.getByRole('button', { name: 'Ask chat' }).click();
  await expect(chatPanel(page)).toBeVisible();
  await expect(chatPanel(page).locator('.chat-user').last()).toHaveText(line);
  const q = chatPanel(page).getByRole('group', { name: 'Question' });
  await expect(q.getByRole('button', { name: 'Take stored' }), 'the final approval is the user\'s').toBeVisible();
  expect(sent[0]!.messages.at(-1)).toEqual({ role: 'user', content: line });
  expect(sent[0]!.messages[0]!.content).toContain('# Output failure lines');
  await expect(row.getByRole('button', { name: 'Ask chat' }), 'held while the chat asks').toBeDisabled();
  expect((await getJson<Row>(`/steps/${s}`)).name, 'nothing is pushed before the user answers').toBe(`${P}-ask-theirs`);
  await q.getByRole('button', { name: 'Take stored' }).click();
  await expect(chatPanel(page).locator('.chat-model').last()).toHaveText('Took the stored step.');
  await expect(page.locator('button.take-stored')).toHaveCount(0);
  await pickStep(page, s);
  await expect(field(page, 'Name'), 'the board took the stored step').toHaveValue(`${P}-ask-theirs`);
  expect(query(`select name from steps where id = '${s}'`)).toEqual([[`${P}-ask-theirs`]]);
});

test('a refused Start: the refusal and each problem a red line naming the workflow by its Postgres id; pasted into the chat as is, the model gets exactly that line', async ({ page }) => {
  const sent = await scriptModel(page, [{ content: 'The workflow has a cycle.' }]);
  const id = await seed({
    steps: [
      { key: 'a', name: `${P}-start-a`, at: { x: 300, y: 120 }, next: ['b'] },
      { key: 'b', name: `${P}-start-b`, at: { x: 600, y: 120 }, next: ['a'] },
    ],
    workflows: [{ key: 'w', name: `${P}-start-wf`, at: { x: 0, y: 60 }, entry: ['a'] }],
  });
  const w = id.w!;
  // a later route wins over the guard's: BaseAPI never sees a start
  await page.route('**/api/v1/orchestration/start', (r) => r.fulfill({ status: 422, contentType: 'application/problem+json', json: { title: 'Workflow contains a cycle', detail: 'Workflow contains a cycle', status: 422 } }));
  await openAt(page);
  await selectWorkflowAlone(page, w);
  await toolbar(page, 'workflow').getByRole('button', { name: '▶ Start' }).click();
  const ref = `workflow ${P}-start-wf 1.0.0 [id ${w}]`;
  expect(query(`select id from workflows where id = '${w}'`)).toEqual([[w]]);
  const refused = redLine(page, new RegExp(`^${escapeRe(`Start refused · ${ref} — `)}`));
  await expect(refused).toHaveCount(1);
  expect(await textOf(refused)).toBe(`Start refused · ${ref} — Workflow contains a cycle. Fix: correct every problem the workflow's check lists, push, then start it again`);
  const truth = (await validateStored(w)).problems;
  await expect(redLine(page, new RegExp(`^${escapeRe(`Start problem · ${ref} — `)}`))).toHaveCount(truth.length);
  const line = await textOf(redLine(page, new RegExp(`^${escapeRe(`Start problem · ${ref} — `)}`)).first());
  // pasted as is: the box takes the copied text, and the model gets exactly it
  const box = chatPanel(page).getByRole('textbox', { name: 'Message' });
  await box.fill(line);
  await box.press('Enter');
  await expect(chatPanel(page).locator('.chat-model').last()).toHaveText('The workflow has a cycle.');
  expect(sent[0]!.messages.at(-1)).toEqual({ role: 'user', content: line });
});

test('a failure only the user can fix says so, in red, with Ask chat: the board that could not load', async ({ page }) => {
  await page.route((u) => u.pathname === '/api/v1/workflows', (r) => (r.request().method() === 'GET' ? r.fulfill({ status: 503, contentType: 'application/problem+json', json: { title: 'unavailable', detail: 'unavailable', status: 503 } }) : r.fallback()));
  await page.goto('/');
  const row = redLine(page, /^Could not load the board — /);
  await expect(row).toHaveCount(1);
  expect(await textOf(row)).toMatch(/^Could not load the board — 503: .+\. Fix: reload the page once BaseAPI answers \(yours: the chat cannot do this\)$/);
  await expect(row.getByRole('button', { name: 'Ask chat' })).toBeVisible();
});

test('the real model, pasted a conflict line, names theirs and mine and asks which (it never picks); told "take the stored one", Take stored waits for the button [user, 2026-12-01]', async ({ page, request }) => {
  await needsChat(request);
  const s = await staleSave(page, 'real');
  const line = await textOf(redLine(page, /changed elsewhere in the same field/));
  const first = await say(page, line, () => 'Cancel');
  test.info().annotations.push({ type: 'chat', description: JSON.stringify({ reply: first.reply, actions: first.actions, asked: first.asked }).slice(0, 1500) });
  expect(first.asked.filter((a) => /Take stored|Keep mine/.test(a)), 'no theirs-or-mine button on its own').toEqual([]);
  expect(first.reply, 'it names theirs and mine').toContain(`${P}-real-theirs`);
  expect(first.reply).toContain(`${P}-real-mine`);
  await expect(page.locator('button.take-stored'), 'still the choice of the user').toHaveCount(1);
  const t = await say(page, 'Take the stored one.', (_q, choices) => (choices.includes('Take stored') ? 'Take stored' : 'Cancel'));
  expect(t.asked.some((a) => a.includes('Take stored')), 'it asked the user with the button before taking the stored step').toBe(true);
  expect(t.failed.filter((f) => !/user declined/.test(f))).toEqual([]);
  expect(query(`select name from steps where id = '${s}'`)).toEqual([[`${P}-real-theirs`]]);
  await expect(page.locator('button.take-stored')).toHaveCount(0);
});
