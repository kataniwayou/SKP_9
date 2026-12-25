import type { Locator, Page } from '@playwright/test';
import { expect, test } from './fixtures';
import { regionCorner, type Pt } from './seed';
import { API, getJson, type Row } from './stack';

export const PROC_A = 'archive-expander';
export const PROC_B = 'sk-normalizer';

/** Plays an HTML5 drag from `source` onto the page point (x, y) with the app's own payload. */
export async function dragOnto(page: Page, source: Locator, x: number, y: number) {
  const handle = await source.elementHandle();
  await page.evaluate(({ el, x, y }) => {
    const dt = new DataTransfer();
    const fire = (target: Element, type: string) =>
      target.dispatchEvent(new DragEvent(type, { bubbles: true, cancelable: true, clientX: x, clientY: y, dataTransfer: dt }));
    fire(el as Element, 'dragstart');
    const over = document.elementFromPoint(x, y)!;
    fire(over, 'dragenter');
    fire(over, 'dragover');
    fire(over, 'drop');
    fire(el as Element, 'dragend');
  }, { el: handle, x, y });
}

// ---- Output --------------------------------------------------------------------------------------------------------

export const out = (page: Page) => page.locator('[data-panel="output"]');
/** An Output line with exactly this text (or matching this pattern). */
export const outLine = (page: Page, text: string | RegExp) =>
  out(page).locator('[role="listitem"] span').filter({ hasText: typeof text === 'string' ? new RegExp(`^${escapeRe(text)}$`) : text });
export const escapeRe = (s: string) => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
/** A failure line's entity after its name [user, 2026-12-01]: the version and `[id …]`, as a RegExp source. */
export const REF_RE = String.raw`\S+ \[id [^\]]+\]`;
export const clearOutput = (page: Page) => out(page).getByRole('button', { name: 'Clear all' }).click();

// ---- Opening the board ---------------------------------------------------------------------------------------------

export const LOADED = /Board loaded: \d+ workflows?/;

/** The board after a load: every row in, the viewport laid out. */
export async function waitLoaded(page: Page) {
  await expect(outLine(page, LOADED).first()).toBeVisible();
  await expect(page.locator('.react-flow__node').first()).toBeVisible();
  await page.waitForTimeout(250);
}

/**
 * Opens the board with the view on the throwaway region (see seed.ts): flow point `at` (from the region's corner) sits 70 px
 * from the board's top-left, at `zoom`. The view is set once per tab, so a reload keeps the one the app remembered.
 */
export async function openAt(page: Page, at: Pt = { x: 0, y: 0 }, zoom = 1) {
  const c = regionCorner();
  const view = { x: 70 - (c.x + at.x) * zoom, y: 70 - (c.y + at.y) * zoom, zoom, selection: null };
  await page.addInitScript((v) => {
    try {
      if (!sessionStorage.getItem('e2e.view')) { localStorage.setItem('acto.view', JSON.stringify(v)); sessionStorage.setItem('e2e.view', '1'); }
    } catch { /* no storage */ }
  }, view);
  await page.goto('/');
  await waitLoaded(page);
}

/** Opens the board the way a new visitor sees it: fitted to everything. */
export async function openFitted(page: Page) {
  await page.goto('/');
  await waitLoaded(page);
  await expect.poll(() => page.evaluate(() => (document.querySelector('.react-flow__viewport') as HTMLElement).style.transform))
    .not.toBe('translate(0px, 0px) scale(1)');
  await page.waitForTimeout(400);
}

export const zoomOf = (page: Page) => page.evaluate(() =>
  Number(/scale\(([\d.]+)\)/.exec((document.querySelector('.react-flow__viewport') as HTMLElement).style.transform)?.[1] ?? 1));

// ---- Locators ------------------------------------------------------------------------------------------------------

export const wfNode = (page: Page, id: string) => page.locator(`.react-flow__node-workflow[data-id="wf:${id}"]`);
export const stNode = (page: Page, id: string) => page.locator(`.react-flow__node-step[data-id="st:${id}"]`);
export const caNode = (page: Page, id: string) => page.locator(`.react-flow__node-cache[data-id="ca:${id}"]`);
export const entryEdge = (page: Page, wf: string, step: string) => page.locator(`.react-flow__edge[data-id="entry:${wf}:${step}"]`);
export const cacheEdge = (page: Page, wf: string, cache: string) => page.locator(`.react-flow__edge[data-id="cache:${wf}:${cache}"]`);
export const wireEdge = (page: Page, from: string, to: string) => page.locator(`.react-flow__edge[data-id="wire:${from}:${to}"]`);
export const allWorkflows = (page: Page) => page.locator('.react-flow__node-workflow');
export const allSteps = (page: Page) => page.locator('.react-flow__node-step');
export const allCaches = (page: Page) => page.locator('.react-flow__node-cache');

export const toolbar = (page: Page, kind: 'workflow' | 'step' | 'wire' | 'cache' | 'entry' | 'cacheLink' | 'ghost') => page.getByRole('toolbar', { name: `${kind} actions` });
/** The triangle toolbar's run button in any of its states: `▶ Start`, `Starting…` (busy), `■ Stop`, `Stopping…` (busy). */
export const runButton = (page: Page) => toolbar(page, 'workflow').getByRole('button', { name: /^(▶ Start|Starting…|■ Stop|Stopping…)$/ });
export const selbar = (page: Page) => page.getByRole('toolbar', { name: 'selection actions' });
export const inspector = (page: Page) => page.locator('[data-panel="inspector"]');
export const field = (page: Page, label: string | RegExp) =>
  // a .fld is a <label> wrapping its control, or (Cron, with its presets beside it) a <div> whose caption labels the input
  inspector(page).locator('.fld', { has: page.locator('span', { hasText: typeof label === 'string' ? new RegExp(`^${escapeRe(label)}$`) : label }) }).locator('input, textarea, select:not(.cronpre), button[role=combobox]');
const topRow = (page: Page) => inspector(page).getByRole('tablist', { name: 'Inspector tabs' });
const childRow = (page: Page, parent: 'Step' | 'Processor') => inspector(page).getByRole('tablist', { name: `${parent} tabs` });
/** A top Inspector tab by its label (Step, Processor, Workflow, Cache, Link, Deleted). */
export const tab = (page: Page, name: string) => topRow(page).getByRole('tab', { name: new RegExp(`^${escapeRe(name)}$`) });
/** The Inspector's top tab labels, in order. */
export const tabLabels = (page: Page) => topRow(page).getByRole('tab');
/**
 * A child tab by its label [user, 2026-11-18]: under Step a selected workflow's name (its assignment), under Processor a
 * schema (Input schema, Output schema, Config schema).
 */
export const childTab = (page: Page, parent: 'Step' | 'Processor', name: string) => childRow(page, parent).getByRole('tab', { name: new RegExp(`^${escapeRe(name)}$`) });
/** A parent's child tab labels, in order (none: the row is not drawn). */
export const childLabels = (page: Page, parent: 'Step' | 'Processor') => childRow(page, parent).getByRole('tab');
/** A ghost node (a deleted step, cache or triangle drawn at its last place) by its name. */
export const ghost = (page: Page, name: string) =>
  page.locator('.react-flow__node.ghost').filter({ has: page.locator('.sn, .cache-nm, .tri-nm', { hasText: new RegExp(`^${escapeRe(name)}$`) }) });
/** Studio's prettyJson: what a JSON field shows once it is not being typed in. */
export const pretty = (json: string) => JSON.stringify(JSON.parse(json), null, 2);
/**
 * Opens the workflow-named tab of the picked step (its assignment) and answers its Payload field. With no assignment yet the
 * tab has no Payload, only ＋ Create (as Studio [user, 2026-11-19]): it is pressed first, so the field exists.
 */
export async function payloadOf(page: Page, workflow: string) {
  // the workflow's assignment is a child of Step: open Step first unless its row is already shown
  if (await childTab(page, 'Step', workflow).count() === 0) await tab(page, 'Step').click();
  await childTab(page, 'Step', workflow).click();
  const create = inspector(page).getByRole('button', { name: '＋ Create' });
  await expect(field(page, 'Payload').or(create)).toBeVisible();
  if (await create.count() > 0) await create.click();
  return field(page, 'Payload');
}
export const saveButton = (page: Page) => page.locator('button.save-board');
export const workflowTool = (page: Page) => page.locator('[data-panel="toolbox"]').getByRole('button', { name: 'Workflow', exact: true });
export const cacheTool = (page: Page) => page.locator('[data-panel="toolbox"]').getByRole('button', { name: 'Cache', exact: true });
export const toolboxStep = (page: Page, processor: string) =>
  page.getByTestId('toolbox-step').filter({ has: page.locator('.tx', { hasText: new RegExp(`^${escapeRe(processor)}`) }) }).first();

export async function centre(l: Locator) {
  const b = (await l.boundingBox())!;
  return { x: b.x + b.width / 2, y: b.y + b.height / 2 };
}

// ---- Picking -------------------------------------------------------------------------------------------------------

/** Clicks a triangle on its name. */
export const pickWorkflow = (page: Page, id: string) => wfNode(page, id).locator('.tri-nm').click();
/**
 * Makes the triangle the whole selection: the board is cleared first, since a plain click on a triangle keeps the
 * selected steps and a click on a selected one takes it out [user, 2026-11-18].
 */
export async function selectWorkflowAlone(page: Page, id: string) {
  await clickEmptyBoard(page);
  await pickWorkflow(page, id);
  await expect(wfNode(page, id).locator('.tri.sel')).toHaveCount(1);
}
/** Clicks a step card on its name line, with Ctrl when `add`. */
export const pickStep = (page: Page, id: string, add = false) => stNode(page, id).locator('.sn').click(add ? { modifiers: ['Control'] } : {});
export const pickCache = (page: Page, id: string, add = false) => caNode(page, id).locator('.cache-nm').click(add ? { modifiers: ['Control'] } : {});
/**
 * Shows the step (or cache) in the Inspector: clicked only when it is not picked already, since a plain click on a picked
 * item unpicks it [user, 2026-11-18] (a reload restores the last selection, say).
 */
export async function showStep(page: Page, id: string) {
  if (await stNode(page, id).locator('.node.sel').count() === 0) await pickStep(page, id);
  await expect(stNode(page, id).locator('.node.sel')).toHaveCount(1);
}
export async function showCache(page: Page, id: string) {
  if (await caNode(page, id).locator('.cache-chip.sel').count() === 0) await pickCache(page, id);
  await expect(caNode(page, id).locator('.cache-chip.sel')).toHaveCount(1);
}

/** Clicks an edge on the middle of its curve (its wide hit path), with Ctrl when `add`. */
export async function pickEdge(page: Page, edge: Locator, add = false) {
  // the middle, else the nearest spot along it where the line itself is on top: an automatic curve into a top or bottom
  // point can cross a corner of its card, and a click there picks the card
  const p = await edge.locator('path.wire-hit, path.edge-hit').first().evaluate((el) => {
    const path = el as SVGPathElement;
    const m = path.getScreenCTM()!;
    const at = (f: number) => { const pt = path.getPointAtLength(path.getTotalLength() * f); return { x: pt.x * m.a + pt.y * m.c + m.e, y: pt.x * m.b + pt.y * m.d + m.f }; };
    for (const f of [0.5, 0.45, 0.55, 0.4, 0.6, 0.35, 0.65, 0.3, 0.7, 0.25, 0.75]) {
      const q = at(f);
      if (document.elementFromPoint(q.x, q.y) === path) return q;
    }
    return at(0.5);
  });
  if (add) await page.keyboard.down('Control');
  await page.mouse.click(p.x, p.y);
  if (add) await page.keyboard.up('Control');
}

/** A click on empty board: a point whose topmost element is the pane. */
export async function clickEmptyBoard(page: Page) {
  const p = await page.evaluate(() => {
    const board = document.querySelector('.react-flow__pane')!.getBoundingClientRect();
    for (let y = board.bottom - 40; y > board.top + 40; y -= 20) for (let x = board.left + 300; x < board.right - 260; x += 20) {
      const el = document.elementFromPoint(x, y);
      if (el?.classList.contains('react-flow__pane')) return { x, y };
    }
    return null;
  });
  expect(p, 'an empty spot on the board').not.toBeNull();
  await page.mouse.click(p!.x, p!.y);
}

// ---- Real mouse gestures -------------------------------------------------------------------------------------------

/** A real mouse drag from a handle onto the middle of `to` (or a page point). The hover grows the handle: aim where it is drawn once hovered. */
export async function dragFromHandle(page: Page, handle: Locator, to: Locator | Pt) {
  // every point is a source (one per side); a drop on a card's middle joins its nearest point (React Flow's connection radius)
  const target = 'x' in to ? to : await centre(to);
  const h0 = (await handle.boundingBox())!;
  await page.mouse.move(h0.x + h0.width / 2, h0.y + h0.height / 2);
  await page.waitForTimeout(200);
  const h = (await handle.boundingBox())!;
  await page.mouse.move(h.x + h.width / 2, h.y + h.height / 2);
  await page.mouse.down();
  await page.mouse.move(target.x, target.y, { steps: 12 });
  await page.mouse.up();
}
/** Step wire: from `from`'s right point onto `to`. */
export const drawWire = (page: Page, from: Locator, to: Locator) => dragFromHandle(page, from.locator('.react-flow__handle[data-handleid="p0"]'), to);
/** Entry arrow: from the circle's 3 o'clock point onto a step. */
export const drawEntry = (page: Page, wf: Locator, step: Locator) => dragFromHandle(page, wf.locator('.react-flow__handle[data-handleid="p0"]'), step);
/** Cache link: from the circle's 9 o'clock point onto a cache. */
export const drawCacheLink = (page: Page, wf: Locator, cache: Locator) => dragFromHandle(page, wf.locator('.react-flow__handle[data-handleid="p6"]'), cache);

/** A real mouse drag of `what` by (dx, dy) screen px, grabbed at its (gx, gy) offset (default: its middle). */
export async function dragBy(page: Page, what: Locator, dx: number, dy: number, grab?: Pt, release = true) {
  const b = (await what.boundingBox())!;
  const x = b.x + (grab?.x ?? b.width / 2), y = b.y + (grab?.y ?? b.height / 2);
  await page.mouse.move(x, y);
  await page.mouse.down();
  await page.mouse.move(x + dx, y + dy, { steps: 10 });
  if (release) await page.mouse.up();
}

/** Where a node is on the board, as React Flow placed it (flow units). */
export async function flowPos(l: Locator) {
  return l.evaluate((n) => {
    const m = /translate\(([-\d.]+)px,\s*([-\d.]+)px\)/.exec((n as HTMLElement).style.transform);
    return { x: Number(m?.[1] ?? 0), y: Number(m?.[2] ?? 0) };
  });
}

// ---- Toolbox drops -------------------------------------------------------------------------------------------------

/** Drops a toolbox item at the screen point; answers the id of the node that appeared (`wf:`, `st:` or `ca:`). */
export async function dropTool(page: Page, tool: Locator, kind: 'workflow' | 'step' | 'cache', at: Pt): Promise<string> {
  const sel = `.react-flow__node-${kind}`;
  const before = new Set(await page.locator(sel).evaluateAll((ns) => ns.map((n) => (n as HTMLElement).dataset.id)));
  await dragOnto(page, tool, at.x, at.y);
  await expect(page.locator(sel)).toHaveCount(before.size + 1);
  const now = await page.locator(sel).evaluateAll((ns) => ns.map((n) => (n as HTMLElement).dataset.id!));
  return now.find((i) => !before.has(i))!.replace(/^(wf|st|ca):/, '');
}

/** The screen point at (dx, dy) flow units from the region's corner as the view is now (zoom 1 views from openAt). */
export async function regionPoint(page: Page, rel: Pt): Promise<Pt> {
  const c = regionCorner();
  const pane = (await page.locator('.react-flow__pane').boundingBox())!;
  const t = await page.evaluate(() => {
    const m = /translate\(([-\d.]+)px,\s*([-\d.]+)px\) scale\(([\d.]+)\)/.exec((document.querySelector('.react-flow__viewport') as HTMLElement).style.transform)!;
    return { x: Number(m[1]), y: Number(m[2]), z: Number(m[3]) };
  });
  return { x: pane.x + t.x + (c.x + rel.x) * t.z, y: pane.y + t.y + (c.y + rel.y) * t.z };
}

/** Renames the picked row in the Inspector (the Name field) so it is an e2e- row; waits for the board to show it. */
export async function renameTo(page: Page, name: string) {
  await field(page, 'Name').fill(name);
}

/**
 * Presses Push and waits until the whole push (pull, dry run, apply, read back, diagrams) has finished. A push stopped before the
 * apply (a conflict, a row the dry run refuses, nothing to push) answers `{ applied: false, sent: false }`.
 */
export async function save(page: Page) {
  await expect(saveButton(page)).toBeEnabled();
  await clearOutput(page);
  let res: import('@playwright/test').Response | undefined;
  const onResponse = (r: import('@playwright/test').Response) => {
    if (r.request().method() === 'POST' && new URL(r.url()).pathname === '/api/v1/model/apply') res = r;
  };
  page.on('response', onResponse);
  try {
    // the pull's read of BaseAPI comes after the press: from then the button holds Pushing… until the end
    const pulled = page.waitForResponse((r) => r.request().method() === 'GET' && new URL(r.url()).pathname === '/api/v1/workflows');
    await saveButton(page).click();
    await pulled;
    // the button says Pushing… from the press until the pull, the apply, the read back and the diagrams are done
    await expect(saveButton(page)).not.toHaveAccessibleName('Pushing…', { timeout: 60_000 });
  } finally {
    page.off('response', onResponse);
  }
  const answer = res ? ((await res.json()) as { applied?: boolean; made?: Record<string, string>; sent?: boolean }) : { applied: false, sent: false };
  // what Output said, kept with the test result
  test.info().annotations.push({ type: 'save', description: (await out(page).locator('[role="listitem"] span').allInnerTexts()).join(' | ').slice(0, 1500) });
  return answer;
}

/**
 * The Items list of a cache's Inspector (CacheItemsTable): one page that fits the panel, the stored rows with this session's edits in
 * place (added and modified rows have the same Key/Value cells, deleted ones are struck), the per-page summary, Prev/Next and the
 * position, the jump box and the add row.
 */
export const storedKey = (page: Page, key: string) => inspector(page).getByRole('textbox', { name: `Key ${key}`, exact: true });
export const storedValue = (page: Page, key: string) => inspector(page).getByRole('textbox', { name: `Value ${key}`, exact: true });
/** The Items table's rows (one per key shown). */
export const itemRows = (page: Page) => inspector(page).getByRole('table', { name: 'Items', exact: true }).locator('tbody tr');
/** The per-page summary: `no unsaved changes on this page` or `on this page: N modified N added N deleted` (chips). */
export const itemsSummary = (page: Page) => inspector(page).locator('.dict-sum[role="status"]');
/** The position beside Prev/Next: `rows a–b · page n of m`, `no items` or `no stored rows on this page`. */
export const itemsPosition = (page: Page) => inspector(page).locator('.dict-pos');
export const itemsNext = (page: Page) => inspector(page).getByRole('button', { name: 'Next', exact: true });
export const itemsPrev = (page: Page) => inspector(page).getByRole('button', { name: 'Prev', exact: true });
/** Types a key (or the start of one) into the jump box and presses Go. */
export async function jumpToKey(page: Page, text: string) {
  await inspector(page).getByRole('textbox', { name: 'Jump to key', exact: true }).fill(text);
  await inspector(page).getByRole('button', { name: 'Go', exact: true }).click();
}

/** Adds an item through the add row (New key, New value, Add item). A refused key shows the table's alert and stays typed. */
export async function addItem(page: Page, key: string, value: string) {
  await inspector(page).getByRole('textbox', { name: 'New key', exact: true }).fill(key);
  await inspector(page).getByRole('textbox', { name: 'New value', exact: true }).fill(value);
  await inspector(page).getByRole('button', { name: 'Add item', exact: true }).click();
}

// ---- Regression suite (e2e/regression): build through the UI, read BaseAPI back ------------------------------------

/** The processors the regression builds with, chosen so their schemas chain (envelope -> document -> envelope -> locator -> envelope). */
export const EXPANDER = 'archive-expander'; // in file-envelope, out archive-document; config { maxDepth?: integer >= 1 }
export const NORMALIZER = 'sk-normalizer'; // in archive-document, out archive-document; config { handler: Acme|AlphaBeta|Sample }
export const COLLAPSER = 'archive-collapser'; // in archive-document, out file-envelope; config {}
export const PERSISTER = 'file-persister'; // in file-envelope, out locator; config { folderPath }
export const FETCHER = 'file-fetcher'; // in locator, out file-envelope; config { minimumSizeBytes, maximumSizeBytes }
/** A payload each of those processors' config schema accepts. */
export const VALID_PAYLOAD: Record<string, string> = {
  [EXPANDER]: '{"maxDepth": 2}',
  [NORMALIZER]: '{"handler": "Acme", "whitelists": {"artist": "e2e-artist-root", "album": "e2e-album-root"}}',
  [COLLAPSER]: '{}',
  [PERSISTER]: '{"folderPath": "/tmp/e2e-regression"}',
  [FETCHER]: '{"minimumSizeBytes": 0, "maximumSizeBytes": 1024}',
};
/** The five entry conditions: picker option name, stored value, pill letter. */
export const CONDITION = {
  Completed: { value: 1, letter: 'C' }, Failed: { value: 2, letter: 'F' }, Cancelled: { value: 3, letter: 'X' },
  Always: { value: 4, letter: 'A' }, Never: { value: 5, letter: 'N' },
} as const;
export type ConditionName = keyof typeof CONDITION;

/** The Save button's count (0 when it says just Save). */
export async function unsavedCount(page: Page): Promise<number> {
  const t = (await saveButton(page).getAttribute('aria-label'))!;
  return t === 'Push' ? 0 : Number(/·\s*(\d+)/.exec(t)?.[1] ?? NaN);
}

/** Drops a triangle from the toolbox at the region point and renames it in the Inspector; answers its (client) id. */
export async function newWorkflow(page: Page, at: Pt, name: string): Promise<string> {
  // nothing picked first: a dropped triangle is added to the picks as a click would add it, so a picked step would stay beside it
  await clickEmptyBoard(page);
  const id = await dropTool(page, workflowTool(page), 'workflow', await regionPoint(page, at));
  await expect(tabLabels(page)).toHaveText(['Workflow']);
  await renameTo(page, name);
  await expect(wfNode(page, id).locator('.tri-nm')).toHaveText(name);
  return id;
}
/** Drops a step of `processor` at the region point and renames it; answers its (client) id. */
export async function newStep(page: Page, processor: string, at: Pt, name: string): Promise<string> {
  await clickEmptyBoard(page);
  const id = await dropTool(page, toolboxStep(page, processor), 'step', await regionPoint(page, at));
  await expect(tabLabels(page)).toHaveText(['Step', 'Processor']);
  await expect(field(page, 'Name')).toHaveValue(processor);
  await renameTo(page, name);
  await expect(stNode(page, id).locator('.sn')).toHaveText(name);
  return id;
}
/** Drops a cache at the region point, renames it and gives it a Root (BaseAPI refuses a cache without one); answers its (client) id. */
export async function newCache(page: Page, at: Pt, name: string, root = name): Promise<string> {
  await clickEmptyBoard(page);
  const id = await dropTool(page, cacheTool(page), 'cache', await regionPoint(page, at));
  await expect(tabLabels(page)).toHaveText(['Cache']);
  await renameTo(page, name);
  await field(page, 'Root').fill(root);
  await expect(caNode(page, id).locator('.cache-nm')).toHaveText(name);
  return id;
}

/** A wire from step `from` to step `to`, checked on the board. */
export async function wire(page: Page, from: string, to: string) {
  await drawWire(page, stNode(page, from), stNode(page, to));
  await expect(wireEdge(page, from, to)).toHaveCount(1);
}
/** An entry arrow from the triangle to the step, checked on the board. */
export async function entry(page: Page, wf: string, step: string) {
  await drawEntry(page, wfNode(page, wf), stNode(page, step));
  await expect(entryEdge(page, wf, step)).toHaveCount(1);
}
/** A cache line from the triangle to the cache, checked on the board. */
export async function link(page: Page, wf: string, cache: string) {
  await drawCacheLink(page, wfNode(page, wf), caNode(page, cache));
  await expect(cacheEdge(page, wf, cache)).toHaveCount(1);
}

/** Picks the step alone and chooses its entry condition in Studio's picker, by mouse; the card's pill follows. */
export async function setCondition(page: Page, step: string, name: ConditionName) {
  await clickEmptyBoard(page);
  await pickStep(page, step);
  await field(page, /^Entry condition/).click();
  await inspector(page).getByRole('listbox', { name: 'Entry conditions' }).getByRole('option', { name: new RegExp(name) }).click();
  await expect(field(page, /^Entry condition/)).toHaveAttribute('data-value', String(CONDITION[name].value));
  await expect(stNode(page, step).locator('.cond-pill')).toHaveText(CONDITION[name].letter);
}

/** The triangle alone, then the step beside it: types the payload into that workflow's assignment tab under Step. */
export async function typePayload(page: Page, wf: string, wfName: string, step: string, json: string) {
  await selectWorkflowAlone(page, wf);
  await pickStep(page, step);
  await expect(stNode(page, step).locator('.node.sel')).toHaveCount(1);
  await (await payloadOf(page, wfName)).fill(json);
}

/** Every row of a table whose name starts with `prefix`, as BaseAPI has it now. */
export async function rowsNamed(table: 'workflows' | 'steps' | 'caches' | 'assignments', prefix: string): Promise<Row[]> {
  return (await getJson<Row[]>(`/${table}`)).filter((r) => r.name.startsWith(prefix));
}
/** One row by its exact name (fails when there is not exactly one). */
export async function rowNamed(table: 'workflows' | 'steps' | 'caches' | 'assignments', name: string): Promise<Row> {
  const rows = (await getJson<Row[]>(`/${table}`)).filter((r) => r.name === name);
  expect(rows, `exactly one ${table} row named ${name}`).toHaveLength(1);
  return rows[0]!;
}

export interface Problem { gate: string; title: string; detail: string }
/** BaseAPI's own dry run of the stored workflow (POST /workflows/{id}/validate: it always rolls back). */
export async function validateStored(id: string): Promise<{ valid: boolean; problems: Problem[] }> {
  const r = await fetch(`${API}/workflows/${id}/validate`, { method: 'POST' });
  if (!r.ok) throw new Error(`validate ${id} answered ${r.status}`);
  return (await r.json()) as { valid: boolean; problems: Problem[] };
}
/** The dry-run lines Output shows for the workflow after a Save (its Kibana line and a failed-validate line aside). */
export async function dryRunLines(page: Page, wfName: string): Promise<string[]> {
  const all = await out(page).locator('[role="listitem"] span').allInnerTexts();
  return all.filter((t) => t.startsWith(`${wfName}: `) && !/: Kibana diagram (published|not published)/.test(t) && !t.startsWith(`${wfName}: could not validate`));
}
/**
 * Save is not Start [user, 2026-11-23 rev 2]: after a Save, Output has no check line for the workflow and its triangle no problem
 * badge, whatever BaseAPI's own check of the stored workflow finds. Answers that check's problems (what a Start would refuse).
 */
export async function expectSaveChecksNothing(page: Page, wf: string, wfName: string): Promise<Problem[]> {
  const truth = await validateStored(wf);
  test.info().annotations.push({ type: 'stored check', description: `${wfName}: ${truth.problems.length} problem(s)${truth.problems.length ? ` — ${truth.problems.map((p) => p.gate).join(', ')}` : ''}` });
  expect(await dryRunLines(page, wfName), `${wfName}: Save writes no check lines`).toEqual([]);
  await expect(wfNode(page, wf).locator('.tri-problems'), `${wfName}: Save sets no problem badge`).toHaveCount(0);
  return truth.problems;
}
/** Output says the workflow's Kibana diagram was published, once. */
export const expectPublished = (page: Page, wfName: string) => expect(outLine(page, `${wfName}: Kibana diagram published`)).toHaveCount(1);

/**
 * What the board shows, ghosts aside: each node (id, its name line, its place, unsaved mark, condition pill, key chips), each edge id
 * with its pill letter, and the Save label. Two equal snapshots are the same board.
 */
export async function boardSnapshot(page: Page) {
  const nodes = await page.locator('.react-flow__node:not(.ghost)').evaluateAll((ns) => ns.map((n) => {
    const e = n as HTMLElement;
    const name = e.querySelector('.sn, .cache-nm, .tri-nm')?.textContent ?? '';
    const m = /translate\(([-\d.]+)px,\s*([-\d.]+)px\)/.exec(e.style.transform);
    return [e.dataset.id, name, m ? `${Math.round(Number(m[1]))},${Math.round(Number(m[2]))}` : '', !!e.querySelector('.unsaved-mark'),
      e.querySelector('.cond-pill')?.textContent ?? '', [...e.querySelectorAll('.key-chip')].map((c) => c.textContent).join('|')].join(' ');
  }).sort());
  const edges = await page.locator('.react-flow__edge:not(.ghost)').evaluateAll((es) => es
    .filter((e) => !e.querySelector('.ghost'))
    .map((e) => `${(e as HTMLElement).dataset.id} ${e.querySelector('.link-wire')?.getAttribute('data-condition') ?? ''}`).sort());
  return { nodes, edges, save: (await saveButton(page).getAttribute('aria-label'))! };
}

/** The node's place on the board in flow units, rounded. */
export async function placeOf(l: Locator): Promise<Pt> {
  const p = await flowPos(l);
  return { x: Math.round(p.x), y: Math.round(p.y) };
}
/** A stored row's location equals the board's (to a unit). */
export function expectAt(row: Row, at: Pt, what = row.name) {
  expect(Math.abs((row.boardX as number) - at.x), `${what} boardX`).toBeLessThanOrEqual(1);
  expect(Math.abs((row.boardY as number) - at.y), `${what} boardY`).toBeLessThanOrEqual(1);
}
/** JSON text compared as data (BaseAPI and the editor may lay it out differently). */
export const sameJson = (a: unknown, b: string) => expect(JSON.parse(String(a))).toEqual(JSON.parse(b));

/** A step card's processor-health heart (HealthDot): data-health is healthy, unhealthy or undetermined. */
export const heart = (page: Page, stepId: string) => stNode(page, stepId).locator('[data-testid="health-dot"]');

/**
 * The SVG a Save publishes as the workflow's Kibana diagram: waits for the `PUT …/workflows/{workflowId}/diagram` that `act`
 * (a Save) causes and answers its body. Parse it in the page (`page.evaluate`, DOMParser) to assert on it.
 */
export async function captureDiagram(page: Page, workflowId: string, act: () => Promise<unknown>): Promise<string> {
  const put = page.waitForRequest((r) => r.method() === 'PUT' && r.url().endsWith(`/workflows/${workflowId}/diagram`));
  await act();
  return (await put).postData() ?? '';
}

// dragging over other items [user, 2026-11-25] (overlap.spec, regression 10)
/** The node whose element is on top at a screen point. */
/** The topmost node at a screen point (lines, drawn above every card [user, 2026-12-24], are looked through). */
export const topAt = (page: Page, x: number, y: number) => page.evaluate(([px, py]) =>
  (document.elementsFromPoint(px!, py!).map((e) => e.closest('.react-flow__node')).find(Boolean) as HTMLElement | undefined)?.dataset.id ?? null, [x, y]);

/** Holds `mover` with its centre on `target`'s centre; answers that point. The caller lets go. */
export async function holdOver(page: Page, mover: Locator, target: Locator) {
  const m = (await mover.boundingBox())!;
  const t = (await target.boundingBox())!;
  // a card a third of the way across: the middle of its top edge is its top point, whose catch zone reaches ~16 px in
  const circle = ((await mover.getAttribute('data-id')) ?? '').startsWith('wf:') || ((await mover.getAttribute('class')) ?? '').includes('react-flow__node-workflow');
  // a circle is held at its middle: 14 px down from its top lies in the 12 o'clock point's catch zone (12 points since 6e4e1456)
  const shape = circle ? await mover.locator('svg.tri-shape').boundingBox() : null;
  const grab = shape ? { x: shape.x + shape.width / 2, y: shape.y + shape.height / 2 } : { x: m.x + m.width / 3, y: m.y + Math.min(14, m.height / 2) };
  const to = { x: t.x + t.width / 2, y: t.y + t.height / 2 };
  await page.mouse.move(grab.x, grab.y);
  await page.mouse.down();
  await page.mouse.move(grab.x + to.x - (m.x + m.width / 2), grab.y + to.y - (m.y + m.height / 2), { steps: 12 });
  return to;
}

/** Whether two items' boxes do not overlap. */
export const clear = async (a: Locator, b: Locator) => {
  const p = (await a.boundingBox())!, q = (await b.boundingBox())!;
  return p.x + p.width <= q.x || q.x + q.width <= p.x || p.y + p.height <= q.y || q.y + q.height <= p.y;
};

// live runs (regressions 6 and 12): Start and Stop off the cron marks, and the marks a window holds
/** Waits until the wall clock is `lo`..`hi` ms past a 10 s mark, so a Start or Stop never lands on a cron second. */
export async function offMark(lo = 3_000, hi = 5_000) {
  while (Date.now() % 10_000 < lo || Date.now() % 10_000 >= hi) await new Promise((r) => setTimeout(r, 100));
}
/** The cron marks of an every-p-seconds cron (p divides 60, so they are epoch-aligned) in (from, to]. */
export const marks = (p: number, from: number, to: number) => Math.floor(to / (p * 1000)) - Math.floor(from / (p * 1000));
