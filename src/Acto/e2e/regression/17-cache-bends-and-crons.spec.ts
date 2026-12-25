import { test, expect } from '../fixtures';
import { entryEdge, field, openAt, pickEdge, tab } from '../helpers';
import { seed } from '../seed';

// Regression 17 (user, 2026-11-30): "remove the cron labels on canvas".
// The entry arrows: an arrow that fires shows no cron; one that never fires still says why.
// (Its cache-line bend tests were removed 2026-12-24: lines curve on their own and nobody bends them.)

const P = 'e2e-cbend17';

test('the entry arrows show no cron on the board; one that never fires still says why; the Link tab still shows the cron', async ({ page }) => {
  const id = await seed({
    steps: [
      { key: 'a', name: `${P}-cron-a`, at: { x: 420, y: 40 } },
      { key: 'u', name: `${P}-cron-u`, at: { x: 420, y: 200 } },
      { key: 'f', name: `${P}-cron-f`, at: { x: 420, y: 360 }, condition: 5 },
    ],
    workflows: [{ key: 'W', name: `${P}-cron-wf`, at: { x: 0, y: 200 }, entry: ['a', 'u', 'f'], entryCrons: { a: '*/10 * * * * *', f: '0 0 * * * *' } }],
  });
  const [W, a, u, f] = [id.W!, id.a!, id.u!, id.f!];
  await openAt(page);
  for (const s of [a, u, f]) await expect(entryEdge(page, W, s)).toHaveCount(1);

  // scheduled and firing: no label at all, and no cron anywhere on the board
  await expect(entryEdge(page, W, a).locator('.entry-cut')).toHaveCount(0);
  await expect(page.locator('.react-flow')).not.toContainText('*/10 * * * * *');
  await expect(page.locator('.react-flow')).not.toContainText('0 0 * * * *');
  // never fires: the reason stays
  await expect(entryEdge(page, W, u).locator('.entry-cut')).toHaveClass(/\bunscheduled\b/);
  await expect(entryEdge(page, W, f).locator('.entry-cut')).toHaveClass(/\bfrozen\b/);

  // the cron is where it is edited
  await pickEdge(page, entryEdge(page, W, a));
  await tab(page, 'Link').click();
  await expect(field(page, 'Cron')).toHaveValue('*/10 * * * * *');
  // edited: still nothing on the arrow
  await field(page, 'Cron').fill('*/20 * * * * *');
  await expect(entryEdge(page, W, a).locator('.entry-cut')).toHaveCount(0);
  await expect(page.locator('.react-flow')).not.toContainText('*/20 * * * * *');
  // cleared: the arrow now says it never fires
  await field(page, 'Cron').fill('');
  await expect(entryEdge(page, W, a).locator('.entry-cut')).toHaveClass(/\bunscheduled\b/);
});
