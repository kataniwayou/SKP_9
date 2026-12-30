import type { Route } from '@playwright/test';
import { test, expect } from './fixtures';
import { chatPanel, needsChat } from './chatTurn';
import { openAt } from './helpers';

// User, 2026-12-01: "add to chat: double ctrl+c interrupt the model same as claude code assistant". Two Ctrl+C presses within a
// second, while the model answers, stop it as the Stop button does; one press does nothing; with text selected Ctrl+C copies.

const stopButton = () => chatPanel(globalThis.__page!).getByRole('button', { name: 'Stop', exact: true });
declare global { var __page: import('@playwright/test').Page | undefined; }

test('a slow answer: one Ctrl+C leaves it running, a second within a second stops it, and the chat takes a new message', async ({ page }) => {
  globalThis.__page = page;
  let held = 0;
  await page.route('**/ai/config', (r: Route) => r.fulfill({ status: 200, json: { model: 'scripted' } }));
  await page.route('**/ai/chat/completions', async (r: Route) => {
    held++;
    await new Promise((res) => setTimeout(res, 20_000)); // an answer that takes 20 s
    await r.fulfill({ status: 200, headers: { 'content-type': 'text/event-stream' }, body: `data: ${JSON.stringify({ choices: [{ delta: { content: 'late' } }] })}\n\ndata: [DONE]\n\n` }).catch(() => undefined);
  });
  await openAt(page);
  const box = chatPanel(page).getByRole('textbox', { name: 'Message' });
  await box.fill('Tell me a long story.');
  await box.press('Enter');
  await expect(stopButton()).toBeVisible();
  await expect.poll(() => held, { message: 'one request to the model' }).toBe(1); // the Stop button may show just before it
  await page.locator('.react-flow__pane').click({ position: { x: 20, y: 20 } }); // the focus on the board, not the chat
  await page.keyboard.press('Control+c');
  await page.waitForTimeout(1_200);
  await expect(stopButton(), 'one press does nothing').toBeVisible();
  await page.keyboard.press('Control+c');
  await page.waitForTimeout(300);
  await page.keyboard.press('Control+c');
  await expect(stopButton(), 'two presses within a second stop it').toHaveCount(0, { timeout: 3_000 });
  await expect(chatPanel(page).locator('.chat-model')).toHaveCount(0);
  await expect(box).toBeEnabled();
});

test('the real model: Ctrl+C twice stops a long answer before it ends', async ({ page, request }) => {
  await needsChat(request);
  globalThis.__page = page;
  await openAt(page);
  const box = chatPanel(page).getByRole('textbox', { name: 'Message' });
  await box.fill('Without calling any tool, write a 1500-word essay on the history of workflow engines.');
  await box.press('Enter');
  await expect(stopButton()).toBeVisible();
  await page.waitForTimeout(1_500);
  const t0 = Date.now();
  await page.keyboard.press('Control+c');
  await page.waitForTimeout(250);
  await page.keyboard.press('Control+c');
  await expect(stopButton()).toHaveCount(0, { timeout: 5_000 });
  expect(Date.now() - t0, 'stopped at once, not at the end of the essay').toBeLessThan(5_000);
  await expect(box).toBeEnabled();
});
