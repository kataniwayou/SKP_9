import type { Locator, Page } from '@playwright/test';
import { test, expect } from '../fixtures';
import { captureDiagram, clickEmptyBoard, entryEdge, openAt, pickEdge, save, toolbar, unsavedCount, wireEdge, cacheEdge } from '../helpers';
import { storedEntryLinks } from '../db';
import { seed } from '../seed';

// Regression 40 (user, 2026-12-23): "the feedback wire isn't gentle, the not scheduled wire not response to drag".
// 1) Hover feedback: the hard 14 px halo stripe is gone; a soft glow hugging the line in its own ink eases in (and the line grows
//    a little), the same at any zoom; the 14 px grab band stays, invisible.
// 2) Entry arrows (not scheduled, scheduled, frozen alike) bend by dragging, as wires and cache lines do: the open hand, the
//    dashed natural curve while dragging, one undo step, a still press still picks; Push stores the bend on the workflow's
//    entry row (BaseAPI entryBends, Postgres workflow_entry_steps.bend_x/bend_y), the Kibana picture draws it, a reload draws it;
//    a deleted arrow's ghost is drawn bent and Restore brings it back bent.

const P = 'e2e-ent40';
const line = (e: Locator) => e.locator('path.entry-line');
const g = (e: Locator) => e.locator('g.entry-edge');

async function along(path: Locator, f: number) {
  return path.evaluate((el, frac) => {
    const p = el as SVGPathElement, q = p.getPointAtLength(p.getTotalLength() * frac), m = p.getScreenCTM()!;
    return { x: q.x * m.a + q.y * m.c + m.e, y: q.x * m.b + q.y * m.d + m.f };
  }, f);
}
async function pull(page: Page, path: Locator, f: number, dx: number, dy: number, check?: () => Promise<void>) {
  const p = await along(path, f);
  await page.mouse.move(p.x, p.y);
  await page.mouse.down();
  await page.mouse.move(p.x + dx, p.y + dy, { steps: 12 });
  if (check) {
    await check();
    // a screenshot mid-drag sends the board a stray pointer move: put the pointer back where the pull ends before letting go
    await page.mouse.move(p.x + dx + 1, p.y + dy, { steps: 2 });
    await page.mouse.move(p.x + dx, p.y + dy, { steps: 2 });
  }
  await page.mouse.up();
}
const glow = async (l: Locator) => { await l.page().waitForTimeout(260); return l.evaluate((el) => getComputedStyle(el).filter); };

test.describe('40 · gentle hover and entry-arrow bends', () => {
  test('hovering any line eases in a soft glow, no stripe; the glow is the same size on screen at any zoom', async ({ page }, info) => {
    const id = await seed({
      caches: [{ key: 'k', name: `${P}-h-cache`, at: { x: 0, y: 520 } }],
      steps: [
        { key: 'a', name: `${P}-h-a`, at: { x: 420, y: 60 }, next: ['b'] },
        { key: 'b', name: `${P}-h-b`, at: { x: 900, y: 300 } },
      ],
      workflows: [{ key: 'W', name: `${P}-h-wf`, at: { x: 0, y: 160 }, entry: ['a'], caches: ['k'] }],
    });
    await openAt(page, { x: -60, y: 0 }, 0.8);
    const kinds: [string, Locator, Locator, Locator][] = [
      ['wire', wireEdge(page, id.a!, id.b!), wireEdge(page, id.a!, id.b!).locator('path.wire'), wireEdge(page, id.a!, id.b!).locator('path.wire-hit')],
      ['entry arrow', entryEdge(page, id.W!, id.a!), line(entryEdge(page, id.W!, id.a!)), entryEdge(page, id.W!, id.a!).locator('path.edge-hit')],
      ['cache line', cacheEdge(page, id.W!, id.k!), cacheEdge(page, id.W!, id.k!).locator('path.cache-line'), cacheEdge(page, id.W!, id.k!).locator('path.edge-hit')],
    ];
    for (const [what, , drawn, hit] of kinds) {
      expect(await drawn.evaluate((el) => getComputedStyle(el).transitionDuration), `${what}: eases`).toMatch(/0\.18s/);
      await page.mouse.move(10, 10);
      expect(await glow(drawn), `${what}: still before hover`).toBe('none');
      const p = await along(drawn, 0.5);
      await page.mouse.move(p.x, p.y);
      const f = await glow(drawn);
      expect(f, `${what}: a soft glow`).toMatch(/drop-shadow/);
      // sized in screen px: at zoom 0.8 its blur in board units is 2.5 / 0.8
      expect(Number(/([\d.]+)px\)?$/.exec(f.trim())?.[1]), `${what}: glow blur (${f})`).toBeCloseTo(2.5 / 0.8, 1);
      expect(await hit.evaluate((el) => getComputedStyle(el).stroke), `${what}: the band stays invisible`).toMatch(/transparent|rgba\(0, 0, 0, 0\)/);
      await page.screenshot({ path: info.outputPath(`hover-${what.replace(' ', '-')}.png`), clip: { x: Math.max(0, p.x - 90), y: Math.max(0, p.y - 50), width: 180, height: 100 } });
    }
  });

  test('a not scheduled and a scheduled entry arrow bend by dragging; undo; push stores it; Kibana draws it; reload; a ghost keeps it', async ({ page }, info) => {
    const id = await seed({
      steps: [
        { key: 'a', name: `${P}-a`, at: { x: 420, y: 40 } },
        { key: 'b', name: `${P}-b`, at: { x: 420, y: 380 } },
      ],
      workflows: [{ key: 'W', name: `${P}-wf`, at: { x: 0, y: 200 }, entry: ['a', 'b'], entryCrons: { b: '0 */15 * * * *' } }],
    });
    const [a, b, W] = [id.a!, id.b!, id.W!];
    await openAt(page, { x: -60, y: 0 }, 0.8);
    const EA = entryEdge(page, W, a), EB = entryEdge(page, W, b);
    await expect(g(EA)).toHaveAttribute('data-idle', 'unscheduled');
    await expect(g(EB)).not.toHaveAttribute('data-idle', /./);
    expect(await EA.locator('path.edge-hit').evaluate((el) => getComputedStyle(el).cursor), 'the open hand').toBe('grab');
    const straightA = await line(EA).getAttribute('d');

    // a still press picks it (its toolbar) and bends nothing
    const mid = await along(line(EA), 0.5);
    await page.mouse.click(mid.x, mid.y);
    await expect(toolbar(page, 'entry')).toBeVisible();
    expect(await line(EA).getAttribute('d')).toBe(straightA);
    await clickEmptyBoard(page);

    // the not scheduled arrow: the dashed natural curve while dragging, bent after, one undo puts it back
    await pull(page, line(EA), 0.4, 0, -90, async () => {
      await expect(EA.locator('.wire-guide')).toHaveCount(1);
      await page.screenshot({ path: info.outputPath('1-dragging-unscheduled.png') });
    });
    await expect(g(EA)).toHaveAttribute('data-bent', 'true');
    await expect(EA.locator('.wire-guide')).toHaveCount(0);
    expect(await line(EA).getAttribute('d')).not.toBe(straightA);
    await page.keyboard.press('Control+z');
    await expect(g(EA)).not.toHaveAttribute('data-bent', 'true');
    expect(await line(EA).getAttribute('d')).toBe(straightA);
    await page.keyboard.press('Control+y');
    await expect(g(EA)).toHaveAttribute('data-bent', 'true');

    // the scheduled one bends too
    await pull(page, line(EB), 0.5, 0, 80);
    await expect(g(EB)).toHaveAttribute('data-bent', 'true');
    const bent = { a: await line(EA).getAttribute('d'), b: await line(EB).getAttribute('d') };
    await page.screenshot({ path: info.outputPath('2-both-bent.png') });

    // push: Postgres holds both bends on the entry rows; the Kibana picture draws both bent (two halves each)
    const svg = await captureDiagram(page, W, async () => expect((await save(page)).applied).toBe(true));
    const rows = storedEntryLinks(W);
    expect(rows[a], 'Postgres: the not scheduled arrow is bent').not.toBeNull();
    expect(rows[b], 'Postgres: the scheduled arrow is bent').not.toBeNull();
    expect(rows[a]!.y, 'pulled up').toBeLessThan(-40);
    expect(rows[b]!.y, 'pulled down').toBeGreaterThan(40);
    const entries = await page.evaluate((s) => [...new DOMParser().parseFromString(s, 'image/svg+xml').querySelectorAll('path[data-part="entry"]')].map((p) => p.getAttribute('d')!), svg);
    expect(entries).toHaveLength(2);
    for (const d of entries) expect(d.match(/ C /g), d).toHaveLength(2);

    // a reload draws exactly what was pushed, nothing left to push
    await page.reload();
    await expect(EA).toHaveCount(1);
    expect(await line(EA).getAttribute('d')).toBe(bent.a);
    expect(await line(EB).getAttribute('d')).toBe(bent.b);
    expect(await unsavedCount(page)).toBe(0);

    // deleted: the ghost arrow is drawn bent; Restore brings it back bent, as stored
    await clickEmptyBoard(page);
    await pickEdge(page, EA);
    await toolbar(page, 'entry').getByRole('button', { name: 'Delete', exact: true }).click();
    const ghostA = page.locator(`.react-flow__edge.ghost[data-id="ghost:entry:${W}:${a}"]`);
    await expect(ghostA.locator('g.entry-edge')).toHaveAttribute('data-bent', 'true');
    await pickEdge(page, ghostA);
    await toolbar(page, 'ghost').getByRole('button', { name: 'Restore' }).click();
    await expect(g(EA)).toHaveAttribute('data-bent', 'true');
    expect(await unsavedCount(page), 'restored as stored').toBe(0);

    // dragged back onto its natural curve it snaps straight; pushed, Postgres holds it straight
    await clickEmptyBoard(page);
    const dot = (await EA.locator('.wire-bent').boundingBox())!;
    const from = { x: dot.x + dot.width / 2, y: dot.y + dot.height / 2 };
    await page.mouse.move(from.x, from.y);
    await page.mouse.down();
    await page.mouse.move(mid.x, mid.y - 30, { steps: 6 });
    await page.mouse.move(mid.x + 1, mid.y + 1, { steps: 6 });
    await expect(EA.locator('.wire-guide.near')).toHaveCount(1);
    await page.mouse.up();
    await expect(g(EA)).not.toHaveAttribute('data-bent', 'true');
    expect((await save(page)).applied).toBe(true);
    expect(storedEntryLinks(W)[a], 'Postgres: straight again').toBeNull();
  });
});
