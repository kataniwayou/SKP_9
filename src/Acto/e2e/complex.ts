import type { Locator, Page } from '@playwright/test';
import { expect } from '@playwright/test';
import {
  EXPANDER, COLLAPSER, VALID_PAYLOAD, type ConditionName, clickEmptyBoard, dragFromHandle, entryEdge, field, newCache, newStep, newWorkflow,
  pickEdge, setCondition, stNode, tab, typePayload, wfNode, caNode, wireEdge, cacheEdge,
} from './helpers';
import { settledLogs, type LogRecord } from './stack';

// The complex graph of regression 50/51 (plan docs/superpowers/plans/2026-12-25-acto-cleanup-and-regression-since-12-17.md, Task 2),
// built with the real mouse, point to point, on every side, from the probe of 2026-12-25 (archive-expander as an entry step reports
// Failed: it has no envelope; outcome-recorder reports Completed). Each entry condition is then met once taken and once refused:
//
//   W1 ─p0→p2─ E (expander, Failed) ─p0→p2─ C  (collapser, Completed)  refused: E failed
//                                   ─p1→p3─ RF (recorder,  Failed)     taken
//                                   ─p3→p1─ RA (recorder,  Always)     taken
//   W2 ─p0→p2─ X (recorder, Completed) ─p0→p2─ XC (recorder, Completed) taken ─p3→p0─ RA (Always) taken
//   W3 ─p9→p3─┘                        ─p1→p3─ XF (recorder, Failed)    refused   XC ─p1→p3─ RN (recorder, Never) refused
//   W1 ─p9→p1─ cache K
//
// 3 workflows, 8 steps (two shared: X by W2 and W3, RA by E and XC), all five sides of a card used, a cache line, 4 conditions.

export const RECORDER = 'outcome-recorder';
export const CRON = '*/10 * * * * *';
export type Result = 'Completed' | 'Failed' | 'Cancelled';
export interface Line { from: string; to: string; fromPt: number; toPt: number }
export interface WireSpec extends Line { cond: number }
export interface Complex {
  /** Client ids by key (W1 W2 W3 E C RF RA X XC XF RN K); after Push map them through `made`. */
  ids: Record<string, string>;
  names: Record<string, string>;
  /** Wires by step key, with the target step's entry condition (a condition is the target step's, the wire wears it). */
  wires: WireSpec[];
  entries: Line[];
  cacheLines: Line[];
  /** The result each step reports when it runs (the probe), by step key. */
  expected: Record<string, Result>;
}

const COND_VALUE: Record<ConditionName, number> = { Completed: 1, Failed: 2, Cancelled: 3, Always: 4, Never: 5 };

/** Whether a step whose entry condition is `cond` accepts a predecessor that ended with `result` (src/model/entryConditions.ts). */
export function accepts(cond: number, result: Result): boolean {
  switch (cond) {
    case 1: return result === 'Completed';
    case 2: return result === 'Failed';
    case 3: return result === 'Cancelled';
    case 4: return true;
    case 5: return false;
    default: throw new Error(`no entry condition ${cond}`);
  }
}

export const pt = (node: Locator, n: number) => node.locator(`.react-flow__handle[data-handleid="p${n}"]`);
export interface P { x: number; y: number }
export async function centreOf(l: Locator): Promise<P> {
  const b = (await l.boundingBox())!;
  return { x: b.x + b.width / 2, y: b.y + b.height / 2 };
}
export const near = (a: P, b: P) => Math.hypot(a.x - b.x, a.y - b.y);

/** A line from `source`'s point `from` onto `target`'s point `to`, by mouse; the source is hovered first so its points show. */
export async function draw(page: Page, source: Locator, from: number, target: Locator, to: number) {
  const c = await centreOf(source);
  await page.mouse.move(c.x, c.y);
  await page.waitForTimeout(150);
  await dragFromHandle(page, pt(source, from), await centreOf(pt(target, to)));
  await clickEmptyBoard(page);
}

/** A line's two ends in page px, from its visible path. */
export const lineEnds = (edge: Locator) => edge.evaluate((el) => {
  const vis = el.querySelector('path.wire, path.entry-line, path.cache-line') as SVGPathElement;
  const m = vis.getScreenCTM()!, total = vis.getTotalLength();
  const at = (s: number) => { const q = vis.getPointAtLength(s); return { x: q.x * m.a + q.y * m.c + m.e, y: q.x * m.b + q.y * m.d + m.f }; };
  return [at(0), at(total)] as [P, P];
});

/** The line `edge` starts at `source`'s point `fromPt` and ends at `target`'s point `toPt`, within `tol` page px. */
export async function lineOnPoints(edge: Locator, source: Locator, fromPt: number, target: Locator, toPt: number, tol = 1.5) {
  // a line stops at the rim of its point [user, 2026-12-25]: carried on by the point's radius, it must meet the centre
  const s = await centreOf(pt(source, fromPt)), t = await centreOf(pt(target, toPt));
  const [rs, rt] = await Promise.all([pt(source, fromPt), pt(target, toPt)].map(async (h) => (await h.boundingBox())!.width / 2));
  const [a, b] = await edge.locator('path.wire, path.entry-line, path.cache-line').first().evaluate((el, r) => {
    const p = el as SVGPathElement, m = p.getScreenCTM()!, n = p.getTotalLength();
    const at = (l: number) => { const q = p.getPointAtLength(l); return { x: q.x * m.a + q.y * m.c + m.e, y: q.x * m.b + q.y * m.d + m.f }; };
    const on = (e: { x: number; y: number }, i: { x: number; y: number }, by: number) => {
      const d = Math.hypot(e.x - i.x, e.y - i.y) || 1;
      return { x: e.x + ((e.x - i.x) / d) * by, y: e.y + ((e.y - i.y) / d) * by };
    };
    return [on(at(0), at(1), r[0]!), on(at(n), at(n - 1), r[1]!)] as const;
  }, [rs!, rt!]);
  expect(near(a, s), `the line starts on point p${fromPt}`).toBeLessThan(tol);
  expect(near(b, t), `the line ends on point p${toPt}`).toBeLessThan(tol);
}

/** Fails with "no evidence" unless at least `min` records were read: an empty ES window never passes a check. */
export function expectEvidence(records: readonly unknown[], what: string, min = 1) {
  if (records.length < min) throw new Error(`no evidence: ${what} (${records.length} record(s), need ${min})`);
}

/** The longest silence in [first dispatch, `end`]: between dispatches and from the last one to `end` (a stop mid-window counts). */
export function maxGap(dispatchTimes: readonly number[], end: number): number {
  const d = [...dispatchTimes].sort((a, b) => a - b);
  return Math.max(...d.slice(1).map((t, i) => t - d[i]!), end - d[d.length - 1]!);
}

/** Runs `check` on sabotaged input and fails if it passes: the negative control that proves the check can say no. */
export async function expectToFail(check: () => Promise<unknown> | unknown, why: string) {
  try { await check(); } catch { return; }
  throw new Error(`false positive: ${why} — the check passed on input it must refuse`);
}

const fmt = (r: LogRecord) => r.attributes['{OriginalFormat}'] ?? r.body;
export const ENTRY_COMPLETED_FMT = 'the entry step completed with {Result}';
export const BRANCH_COMPLETED_FMT = 'branch completed in {ElapsedMs}ms';
export const HANDED_OFF_FMT = 'handed off to {NextStepId} on {NextProcessorId} with {NextEntryId}';
export const DISPATCHED_FMT = 'dispatched an entry step';

export interface Route {
  dispatched: LogRecord[];
  /** Each step's reported results (entry steps from the orchestrator, the rest from the processor's branch record). */
  results: Map<string, Result[]>;
  handoffs: Array<{ from: string; to: string; corr: string }>;
}
/** The orchestrator's and processors' records of `workflowId` in [from, to], settled. */
export async function routeOf(workflowId: string, from: number, to: number): Promise<Route> {
  const recs = await settledLogs({ 'attributes.WorkflowId': workflowId }, from, to, { floorMs: 15_000 });
  return routeFrom(recs);
}
export function routeFrom(recs: readonly LogRecord[]): Route {
  const results = new Map<string, Result[]>();
  const add = (step: string, r: string) => results.set(step, [...(results.get(step) ?? []), r as Result]);
  for (const r of recs) {
    const f = fmt(r), a = r.attributes;
    if ((f === ENTRY_COMPLETED_FMT && r.service === 'orchestrator') || (f === BRANCH_COMPLETED_FMT && r.service !== 'orchestrator')) add(a.StepId!, a.Result!);
  }
  return {
    dispatched: recs.filter((r) => fmt(r) === DISPATCHED_FMT),
    results,
    handoffs: recs.filter((r) => fmt(r) === HANDED_OFF_FMT).map((r) => ({ from: r.attributes.StepId!, to: r.attributes.NextStepId!, corr: r.attributes.CorrelationId! })),
  };
}

/**
 * The route agrees with the conditions: for every wire whose source reported results, the wire was taken iff the target's
 * condition accepts one of them, and only then. `ids` maps the wire keys to stored ids. Answers what it checked, per wire.
 */
export function expectRouteFollowsConditions(route: Route, wires: readonly WireSpec[], ids: Record<string, string>) {
  const checked: Record<string, string> = {};
  for (const w of wires) {
    const from = ids[w.from]!, to = ids[w.to]!;
    const got = route.results.get(from) ?? [];
    if (got.length === 0) { checked[`${w.from}->${w.to}`] = 'source never ran'; continue; }
    const taken = route.handoffs.filter((h) => h.from === from && h.to === to).length;
    const should = got.some((r) => accepts(w.cond, r));
    if (should) expect(taken, `${w.from} → ${w.to}: ${w.from} reported ${[...new Set(got)]}, condition ${w.cond} accepts it, so it hands off`).toBeGreaterThan(0);
    else expect(taken, `${w.from} → ${w.to}: ${w.from} reported ${[...new Set(got)]}, condition ${w.cond} refuses it, so no hand-off`).toBe(0);
    checked[`${w.from}->${w.to}`] = `${should ? 'taken' : 'refused'} ×${taken}`;
  }
  return checked;
}

/** Builds the complex graph through the UI (a zoom 0.6 view from openAt: it fits a 1600x900 window). Nothing is pushed. */
export async function buildComplex(page: Page, P: string): Promise<Complex> {
  const names: Record<string, string> = {};
  const nm = (k: string) => (names[k] = `${P}-${k}`);
  const ids: Record<string, string> = {};
  ids.W1 = await newWorkflow(page, { x: 40, y: 240 }, nm('W1'));
  ids.W2 = await newWorkflow(page, { x: 40, y: 600 }, nm('W2'));
  ids.W3 = await newWorkflow(page, { x: 40, y: 860 }, nm('W3'));
  ids.K = await newCache(page, { x: 40, y: 40 }, nm('K'));
  ids.RA = await newStep(page, RECORDER, { x: 360, y: 40 }, nm('RA'));
  ids.E = await newStep(page, EXPANDER, { x: 360, y: 240 }, nm('E'));
  ids.C = await newStep(page, COLLAPSER, { x: 800, y: 240 }, nm('C'));
  ids.RF = await newStep(page, RECORDER, { x: 360, y: 440 }, nm('RF'));
  ids.X = await newStep(page, RECORDER, { x: 360, y: 640 }, nm('X'));
  ids.XC = await newStep(page, RECORDER, { x: 800, y: 640 }, nm('XC'));
  ids.XF = await newStep(page, RECORDER, { x: 360, y: 840 }, nm('XF'));
  ids.RN = await newStep(page, RECORDER, { x: 800, y: 840 }, nm('RN'));
  await clickEmptyBoard(page);

  const wf = (k: string) => wfNode(page, ids[k]!), st = (k: string) => stNode(page, ids[k]!), ca = (k: string) => caNode(page, ids[k]!);
  const entries: Line[] = [
    { from: 'W1', to: 'E', fromPt: 0, toPt: 2 }, { from: 'W2', to: 'X', fromPt: 0, toPt: 2 }, { from: 'W3', to: 'X', fromPt: 9, toPt: 3 },
  ];
  const conds: Record<string, ConditionName> = { C: 'Completed', RF: 'Failed', RA: 'Always', XC: 'Completed', XF: 'Failed', RN: 'Never' };
  const wires: WireSpec[] = ([
    { from: 'E', to: 'C', fromPt: 0, toPt: 2 }, { from: 'E', to: 'RF', fromPt: 1, toPt: 3 }, { from: 'E', to: 'RA', fromPt: 3, toPt: 1 },
    { from: 'X', to: 'XC', fromPt: 0, toPt: 2 }, { from: 'X', to: 'XF', fromPt: 1, toPt: 3 },
    { from: 'XC', to: 'RA', fromPt: 3, toPt: 0 }, { from: 'XC', to: 'RN', fromPt: 1, toPt: 3 },
  ] as Line[]).map((w) => ({ ...w, cond: COND_VALUE[conds[w.to]!] }));
  const cacheLines: Line[] = [{ from: 'W1', to: 'K', fromPt: 9, toPt: 1 }];

  for (const e of entries) {
    await draw(page, wf(e.from), e.fromPt, st(e.to), e.toPt);
    await expect(entryEdge(page, ids[e.from]!, ids[e.to]!), `entry ${e.from} → ${e.to}`).toHaveCount(1);
  }
  for (const w of wires) {
    await draw(page, st(w.from), w.fromPt, st(w.to), w.toPt);
    await expect(wireEdge(page, ids[w.from]!, ids[w.to]!), `wire ${w.from} → ${w.to}`).toHaveCount(1);
  }
  for (const l of cacheLines) {
    await draw(page, wf(l.from), l.fromPt, ca(l.to), l.toPt);
    await expect(cacheEdge(page, ids[l.from]!, ids[l.to]!), `cache line ${l.from} → ${l.to}`).toHaveCount(1);
  }
  for (const [k, c] of Object.entries(conds)) if (c !== 'Completed') await setCondition(page, ids[k]!, c);
  // each entry arrow's own cron, in its Link tab
  for (const e of entries) {
    await clickEmptyBoard(page);
    await pickEdge(page, entryEdge(page, ids[e.from]!, ids[e.to]!));
    await tab(page, 'Link').click();
    await field(page, 'Cron').fill(CRON);
  }
  // W1's payloads: the expander's config and the collapser's (empty) one; recorders take none
  await typePayload(page, ids.W1!, names.W1!, ids.E!, VALID_PAYLOAD[EXPANDER]!);
  await typePayload(page, ids.W1!, names.W1!, ids.C!, VALID_PAYLOAD[COLLAPSER]!);
  await clickEmptyBoard(page);
  return { ids, names, wires, entries, cacheLines, expected: { E: 'Failed', X: 'Completed', XC: 'Completed', RA: 'Completed', RF: 'Completed' } };
}
