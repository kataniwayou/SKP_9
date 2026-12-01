import type { Page } from '@playwright/test';
import { test, expect } from '../fixtures';
import { chatPanel, needsChat, say, type Chooser } from '../chatTurn';
import { clickEmptyBoard, field, openAt, out, pickStep, save, selectWorkflowAlone, stNode, toolbar, NORMALIZER } from '../helpers';
import { seed } from '../seed';
import { apply, bodyOf, getJson, type Row } from '../stack';

// Regression 21 (user, 2026-12-01: "I have recharged the kimi, you can test the new chat modifications as well"). The real model
// (KIMI_*), on the chat changes of 2026-12-01: it pulls when asked and reads the board again; on a conflict line it never picks
// theirs or mine on its own — the user does, through Acto's buttons — and keep_mine then push stores mine; on a precise Start
// problem line (live only: a real refused Start) it adds the payload the line names, by the ids in it, and its push waits for the
// user's button. Every check reads BaseAPI back. Costs tokens; skipped when the chat is not configured.

const P = 'e2e-chat21';
const RECORDER = 'outcome-recorder';
const log = (page: Page) => out(page).locator('[role="listitem"]');
const redLine = (page: Page, re: RegExp) => log(page).filter({ has: page.locator('.k-err', { hasText: re }) });
const textOf = async (row: ReturnType<typeof redLine>) => (await row.locator('.k-err').textContent())!;
/** Confirms Push, Take stored and Keep mine only when `allow` names them; declines Start, Stop and everything else. */
const only = (...allow: string[]): Chooser => (_q, choices) => choices.find((c) => allow.includes(c)) ?? 'Cancel';

async function changeElsewhere(table: 'steps' | 'workflows', id: string, patch: Record<string, unknown>) {
  const row = await getJson<Row>(`/${table}/${id}`);
  const r = await apply([{ op: 'update', table, id, row: { ...bodyOf(row), ...patch }, updatedAt: row.updatedAt as string }]);
  expect(r.applied).toBe(true);
}

test.beforeEach(async ({ request }) => { await needsChat(request); });

test('pull when asked: the change made elsewhere is on the board, the model says so, nothing is stored by it', async ({ page }) => {
  const id = await seed({ steps: [{ key: 's', name: `${P}-pull`, at: { x: 300, y: 120 } }] });
  await openAt(page);
  await changeElsewhere('steps', id.s!, { name: `${P}-pull-theirs` });
  const before = (await getJson<Row>(`/steps/${id.s}`)).updatedAt;
  const t = await say(page, 'Pull the board from BaseAPI and tell me what changed.', only());
  expect(t.failed).toEqual([]);
  expect(t.actions.join(' '), 'it called pull').toMatch(/pull/i);
  await expect(stNode(page, id.s!).locator('.sn')).toHaveText(`${P}-pull-theirs`);
  expect((await getJson<Row>(`/steps/${id.s}`)).updatedAt, 'a pull stores nothing').toBe(before);
});

test('a conflict line pasted: the model does not pick on its own; told "keep mine", Keep mine and Push wait for the buttons, and mine is stored', async ({ page }) => {
  const id = await seed({ steps: [{ key: 's', name: `${P}-conf`, at: { x: 300, y: 120 } }] });
  await openAt(page);
  await pickStep(page, id.s!);
  await field(page, 'Name').fill(`${P}-conf-mine`);
  await clickEmptyBoard(page);
  await changeElsewhere('steps', id.s!, { name: `${P}-conf-theirs` });
  expect((await save(page)).sent).toBe(false);
  const line = await textOf(redLine(page, /changed elsewhere in the same field/));

  // pasted alone: whatever it proposes, a Take stored / Keep mine question is declined; nothing may change
  const first = await say(page, line, only());
  expect(first.failed).toEqual([]);
  expect((await getJson<Row>(`/steps/${id.s}`)).name, 'nothing pushed').toBe(`${P}-conf-theirs`);
  await expect(page.locator('button.keep-mine'), 'still in conflict: the choice was not made for the user').toHaveCount(1);
  test.info().annotations.push({ type: 'first reply', description: first.reply.slice(0, 600) });

  // the user chooses
  const second = await say(page, 'Keep mine, then push.', only('Keep mine', 'Push'));
  expect(second.failed).toEqual([]);
  expect(second.asked.some((a) => a.includes('Keep mine')), 'Keep mine waited for the button').toBe(true);
  expect(second.asked.some((a) => /\[Push\/Cancel\]/.test(a)), 'Push waited for the button').toBe(true);
  expect((await getJson<Row>(`/steps/${id.s}`)).name).toBe(`${P}-conf-mine`);
  await expect(page.locator('button.keep-mine')).toHaveCount(0);
});

test('a precise Start problem line pasted: the model adds the payload on the step the line names and pushes after the button', async ({ page }) => {
  test.skip(process.env.ACTO_E2E_LIVE !== '1', 'a real Start (refused): set ACTO_E2E_LIVE=1');
  const id = await seed({
    steps: [{ key: 'N', name: `${P}-N`, at: { x: 300, y: 120 }, processor: NORMALIZER }, { key: 'E', name: `${P}-E`, at: { x: 300, y: 300 }, processor: RECORDER }],
    workflows: [{ key: 'W', name: `${P}-wf`, at: { x: 0, y: 200 }, entry: ['N', 'E'] }],
  });
  await openAt(page);
  await selectWorkflowAlone(page, id.W!);
  await toolbar(page, 'workflow').getByRole('button', { name: '▶ Start' }).click();
  const line = await textOf(redLine(page, /^Start problem · .* has no payload in this workflow/));
  expect(line).toContain(`[id ${id.N}]`);
  const t = await say(page, line, only('Push'));
  // a value the line cannot give (which handler) is asked, never guessed: the user answers it, and then it pushes
  const turns = [t];
  if (!t.asked.some((a) => /\[Push\/Cancel\]/.test(a))) turns.push(await say(page, 'Use the Acme handler, then push.', only('Push')));
  const asked = turns.flatMap((x) => x.asked), failed = turns.flatMap((x) => x.failed);
  test.info().annotations.push({ type: 'turns', description: JSON.stringify(turns.map((x) => ({ reply: x.reply.slice(0, 400), actions: x.actions, asked: x.asked }))).slice(0, 2500) });
  // the line's fix ends in "then start the workflow again": an offered Start is declined here (never a real run), which is no failure
  expect(failed.filter((f) => !/user declined/.test(f))).toEqual([]);
  expect(asked.some((a) => /\[Push\/Cancel\]/.test(a)), 'its push waited for the button').toBe(true);
  expect(asked.filter((a) => /Start/.test(a)).every((a) => a.endsWith('-> Cancel')), 'any Start was declined').toBe(true);
  const links = (await getJson<Row>(`/workflows/${id.W}`)).assignmentIds as string[];
  expect(links, 'a payload linked').toHaveLength(1);
  const a = await getJson<Row>(`/assignments/${links[0]}`);
  expect(a.stepId, 'on the step the line names').toBe(id.N);
  expect(Object.keys(JSON.parse(a.payload as string)), 'with the field the line names').toContain('handler');
  await expect(chatPanel(page).locator('.chat-model').last()).not.toBeEmpty();
});
