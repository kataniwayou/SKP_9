import { conditionStyle } from '../board/wires';
import { CONDITIONS } from '../model/entryConditions';
import type { Id } from '../model/graph';
import { distinctCrons, scheduleSummary } from '../model/scheduleSummary';
import { reachOf, type BoardState } from './board';
import { cacheHalves, cachePath, pointAlong, wireHalves, wirePath } from '../board/wirePath';
import type { Point } from '../model/geometry';
import { Position } from '@xyflow/react';

const FONT = "'Segoe UI', Roboto, Helvetica, Arial, sans-serif";
const MONO = "Consolas, 'Courier New', monospace";
const PAD = 32;
const TITLE_H = 44;
const LEGEND_H = 44;

// board/turn.ts is gone (Task 5); its three helpers live here until this diagram moves to points (Task 7)
type Turn = 0 | 90 | 180 | 270;
const CLOCKWISE = [Position.Right, Position.Bottom, Position.Left, Position.Top] as const;
const turnSide = (base: Position, t: Turn | undefined): Position => CLOCKWISE[(CLOCKWISE.indexOf(base as (typeof CLOCKWISE)[number]) + (t ?? 0) / 90) % 4]!;
const sideVector = (p: Position) => (p === Position.Right ? { x: 1, y: 0 } : p === Position.Bottom ? { x: 0, y: 1 } : p === Position.Left ? { x: -1, y: 0 } : { x: 0, y: -1 });

const TRI_W = 64;
const TRI_H = 56;
// wide enough for "⏱ " plus the longest preset, `0 0 8 * * MON-FRI` (19 characters of 13px mono)
const BADGE_W = 156;
const BADGE_H = 44;
const BADGE_GAP = 10;
const BOX_W = 250;
const CACHE_W = 220;
const HEAD_H = 34;
const ROW_H = 20;
const BOX_PAD = 10;
const MAX_ROWS = 12;
const GAP = 24;
const TRI_STROKE = '#4F46E5';
/** Entry arrows are ink, as on the board; only step-to-step wires wear a condition's colour. */
const INK = '#1A1D29';
/** What a wire or arrow that never fires is drawn at, as the board fades it. */
const IDLE_OPACITY = 0.45;
const NEVER = 5;
/** A condition's letter and colour exactly as the board draws them (its pills and wires), not the inspector's softer set. */
const conditionInfo = conditionStyle;
const CACHE_STROKE = '#64748B';
const MASK = '••••••';

const esc = (s: string) =>
  s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');
const clip = (s: string, n: number) => (s.length > n ? `${s.slice(0, Math.max(1, n - 1))}…` : s);
const num = (n: number) => Math.round(n * 10) / 10;

interface Box { x: number; y: number; w: number; h: number }

/** Where a line meets a box on a side: left and right at the header's middle (as unturned), top and bottom at the middle. */
function sidePoint(p: Box, side: Position): Point {
  switch (side) {
    case Position.Right: return { x: p.x + p.w, y: p.y + HEAD_H / 2 };
    case Position.Left: return { x: p.x, y: p.y + HEAD_H / 2 };
    case Position.Top: return { x: p.x + p.w / 2, y: p.y };
    default: return { x: p.x + p.w / 2, y: p.y + p.h };
  }
}
/** The triangle turned as on the board [cards turn, user 2026-12-23]: its corners, tip and back about its centre. */
function triangle(T: Box, t: Turn | undefined) {
  const c = { x: T.x + T.w / 2, y: T.y + T.h / 2 };
  const v = sideVector(turnSide(Position.Right, t));
  const turn = (q: Point): Point => ({ x: c.x + (q.x - c.x) * Math.abs(v.x) - (q.y - c.y) * v.y, y: c.y + (q.x - c.x) * v.y + (q.y - c.y) * Math.abs(v.x) });
  const rot = (q: Point): Point => (v.x === 1 ? q : v.x === -1 ? { x: 2 * c.x - q.x, y: 2 * c.y - q.y } : turn(q));
  const corners = [{ x: T.x, y: T.y }, { x: T.x, y: T.y + T.h }, { x: T.x + T.w, y: c.y }].map(rot);
  return { corners, tip: { x: c.x + v.x * T.w / 2, y: c.y + v.y * T.w / 2 }, back: { x: c.x - v.x * T.w / 2, y: c.y - v.y * T.w / 2 }, out: v, backOut: { x: -v.x, y: -v.y } };
}
export interface Row { key: string; value: string; masked?: boolean }

/** A setting whose key names a secret is never drawn: the picture goes to Kibana [user, 2026-11-22]. */
const SECRET = /pass(word|wd)?|secret|token|api[-_]?key|credential|private[-_]?key/i;

/** A JSON payload as key/value rows: nested objects flattened with dots, arrays as compact JSON, secrets masked. */
export function settingRows(payload: string): Row[] {
  let v: unknown;
  try {
    v = JSON.parse(payload);
  } catch {
    return payload.trim() ? [{ key: 'payload', value: payload.trim() }] : [];
  }
  const rows: Row[] = [];
  const walk = (val: unknown, key: string) => {
    if (val && typeof val === 'object' && !Array.isArray(val)) {
      for (const [k, x] of Object.entries(val)) walk(x, key ? `${key}.${k}` : k);
      return;
    }
    const text = typeof val === 'string' ? val : JSON.stringify(val);
    if (SECRET.test(key)) rows.push({ key, value: MASK, masked: true });
    else rows.push({ key: key || 'value', value: text });
  };
  walk(v, '');
  return rows;
}

const two = (n: string) => n.padStart(2, '0');
const isNum = (f: string) => /^\d+$/.test(f);
const any = (f: string) => f === '*' || f === '?';
const DAYS = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat', 'Sun'];

/** A plain reading of the common cron shapes (5 fields, or 6 with seconds first); null when it is not one of them. */
export function cronText(expr: string): string | null {
  const f = expr.trim().split(/\s+/);
  if (f.length !== 5 && f.length !== 6) return null;
  const [sec, min, hour, dom, mon, dow] = f.length === 6 ? f : ['0', ...f];
  const at = () => `${two(hour!)}:${two(min!)}:${two(sec!)}`;
  if (!any(mon!) || !any(dom!)) return null;
  if (!any(dow!)) {
    if (!/^\d(,\d)*$/.test(dow!) || !isNum(sec!) || !isNum(min!) || !isNum(hour!)) return null;
    return `weekly on ${dow!.split(',').map((d) => DAYS[Number(d)] ?? d).join(', ')} at ${at()}`;
  }
  if (isNum(sec!) && isNum(min!) && isNum(hour!)) return `daily at ${at()}`;
  if (isNum(sec!) && isNum(min!) && hour === '*') return `hourly at :${two(min!)}:${two(sec!)}`;
  const every = (g: string) => /^\*\/(\d+)$/.exec(g)?.[1];
  if (isNum(sec!) && isNum(min!) && every(hour!)) return `every ${every(hour!)} hours at :${two(min!)}`;
  if (isNum(sec!) && every(min!) && hour === '*') return `every ${every(min!)} minutes`;
  if (isNum(sec!) && min === '*' && hour === '*') return 'every minute';
  if (every(sec!) && min === '*' && hour === '*') return `every ${every(sec!)} seconds`;
  return null;
}

/** "2026-11-22 14:05", local time, from BaseAPI's stamp; null when it has none. */
function stamp(iso: string | null): string | null {
  if (!iso) return null;
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return null;
  const p = (n: number) => String(n).padStart(2, '0');
  return `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())} ${p(d.getHours())}:${p(d.getMinutes())}`;
}

const boxH = (rows: number) => HEAD_H + Math.max(1, rows) * ROW_H + BOX_PAD;
const overlaps = (a: Box, b: Box) =>
  a.x < b.x + b.w + GAP && b.x < a.x + a.w + GAP && a.y < b.y + b.h + GAP && b.y < a.y + a.h + GAP;

/**
 * One standalone SVG of a workflow for its Kibana tab [user, 2026-11-22], in Acto's look on white: the name, version,
 * save time and counts; the triangle with its cron (and a plain reading of it) under it; each step it reaches with this
 * workflow's settings as key/value rows (secrets masked) and its entry condition as the board's square pill; its caches
 * with root and item count on dashed lines; the wires at the box headers, as the board draws them [user, 2026-11-25]: a
 * step-to-step wire in its target's condition colour with no letter, a wire into a Never step faded with a hollow head;
 * entry arrows in ink, faded with a hollow head and the reason when they never fire (frozen: the step is Never;
 * not scheduled: no cron). The legend below. Boxes keep their board places; a box grown by its rows pushes the ones under
 * it down so nothing overlaps.
 */
export function diagramSvg(b: BoardState, workflowId: Id): string {
  const wf = b.workflows[workflowId];
  const title = wf?.name ?? workflowId;
  const stepIds = [...reachOf(b, workflowId)].filter((id) => b.steps[id]);
  const cacheIds = (wf?.cacheIds ?? []).filter((id) => b.caches[id]);

  // this workflow's settings per step: its own assignment rows on that step
  const mine = (wf?.assignmentIds ?? []).map((id) => b.assignments[id]).filter((a) => !!a);
  const rowsOf = new Map(stepIds.map((id) => [id, mine.filter((a) => a.stepId === id).flatMap((a) => settingRows(a.payload))]));
  const shown = (rows: Row[]) => (rows.length > MAX_ROWS ? MAX_ROWS : rows.length);

  // places, raw board coordinates; a row with no place is put in a row below the others
  let spare = 0;
  const place = (at: { x: number; y: number } | null | undefined, w: number, h: number): Box => {
    if (at) return { x: at.x, y: at.y, w, h };
    return { x: spare++ * (w + 40), y: 0, w, h };
  };
  // the triangle and its cron badge are one block
  const triAt = place(wf?.at, TRI_W, TRI_H);
  const tb: Box = { x: triAt.x + TRI_W / 2 - BADGE_W / 2, y: triAt.y, w: BADGE_W, h: TRI_H + BADGE_GAP + BADGE_H };
  const steps = new Map(stepIds.map((id) => {
    const rows = rowsOf.get(id)!;
    return [id, place(b.steps[id]!.at, BOX_W, boxH(shown(rows) + (rows.length > MAX_ROWS ? 1 : 0)))];
  }));
  const caches = new Map(cacheIds.map((id) => [id, place(b.caches[id]!.at, CACHE_W, boxH(2))]));

  // a box taller than on the board pushes the boxes under it down, top to bottom
  const placed: Box[] = [tb];
  for (const r of [...steps.values(), ...caches.values()].sort((a, c) => a.y - c.y || a.x - c.x)) {
    for (let moved = true; moved;) {
      moved = false;
      for (const o of placed) {
        if (overlaps(r, o)) {
          r.y = o.y + o.h + GAP;
          moved = true;
        }
      }
    }
    placed.push(r);
  }

  // a bent wire can reach past the boxes: its curve counts toward the picture's bounds (with room for the stroke)
  const bentAt = (from: Box, to: Box, bend: Point, fromT?: Turn, toT?: Turn) => {
    if (!fromT && !toT) return wireHalves({ x: from.x + from.w, y: from.y + HEAD_H / 2 }, { x: to.x + 9, y: to.y + HEAD_H / 2 }, bend);
    const os = turnSide(Position.Right, fromT), is = turnSide(Position.Left, toT), tv = sideVector(is), at = sidePoint(to, is);
    return wireHalves(sidePoint(from, os), { x: at.x - tv.x * 9, y: at.y - tv.y * 9 }, bend, { from: sideVector(os), to: tv });
  };
  const curvePoints: Box[] = [];
  for (const id of stepIds) {
    for (const next of b.steps[id]!.nextStepIds) {
      const bend = b.steps[id]!.bends?.[next], from = steps.get(id), to = steps.get(next);
      if (!bend || !from || !to) continue;
      const h = bentAt(from, to, bend, b.steps[id]!.rotation, b.steps[next]?.rotation);
      for (let i = 0; i <= 40; i++) { const q = pointAlong(h, i / 40); curvePoints.push({ x: q.x - 6, y: q.y - 6, w: 12, h: 12 }); }
    }
  }
  // a bent cache line too: the board's curve, from the triangle's back into the cache's top
  for (const id of cacheIds) {
    const bend = wf?.cacheBends?.[id], c = caches.get(id);
    if (!bend || !c) continue;
    const tri = triangle(triAt, wf?.rotation), es = turnSide(Position.Top, b.caches[id]!.rotation);
    const h = wf?.rotation || b.caches[id]!.rotation
      ? cacheHalves(tri.back, sidePoint(c, es), bend, { from: tri.backOut, to: sideVector(es) })
      : cacheHalves({ x: triAt.x, y: triAt.y + TRI_H / 2 }, { x: c.x + c.w / 2, y: c.y }, bend);
    for (let i = 0; i <= 40; i++) { const q = pointAlong(h, i / 40); curvePoints.push({ x: q.x - 6, y: q.y - 6, w: 12, h: 12 }); }
  }
  // and a bent entry arrow: from the (turned) tip into the (turned) step's in
  for (const sid of wf?.entryStepIds ?? []) {
    const bend = wf?.entryBends?.[sid], s = steps.get(sid);
    if (!bend || !s) continue;
    const tri = triangle(triAt, wf?.rotation), is = turnSide(Position.Left, b.steps[sid]?.rotation), tv = sideVector(is), at = sidePoint(s, is);
    const h = cacheHalves(tri.tip, { x: at.x + tv.x * 2, y: at.y + tv.y * 2 }, bend, { from: tri.out, to: tv });
    for (let i = 0; i <= 40; i++) { const q = pointAlong(h, i / 40); curvePoints.push({ x: q.x - 6, y: q.y - 6, w: 12, h: 12 }); }
  }
  const all = [...placed, ...curvePoints];
  const minX = Math.min(...all.map((r) => r.x));
  const minY = Math.min(...all.map((r) => r.y));
  const maxX = Math.max(...all.map((r) => r.x + r.w));
  const maxY = Math.max(...all.map((r) => r.y + r.h));
  // normalised into the viewBox: the picture starts at (PAD, PAD + title)
  const ox = PAD - minX;
  const oy = PAD + TITLE_H - minY;
  const shift = (r: Box): Box => ({ x: r.x + ox, y: r.y + oy, w: r.w, h: r.h });
  const T: Box = { x: triAt.x + ox, y: triAt.y + oy, w: TRI_W, h: TRI_H };
  const B: Box = { x: tb.x + ox, y: T.y + TRI_H + BADGE_GAP, w: BADGE_W, h: BADGE_H };
  const S = new Map([...steps].map(([id, r]) => [id, shift(r)]));
  const C = new Map([...caches].map(([id, r]) => [id, shift(r)]));

  const meta = [
    wf ? `v${wf.version}` : null,
    stamp(wf?.updatedAt ?? null) ? `saved ${stamp(wf!.updatedAt)}` : null,
    `${stepIds.length} step${stepIds.length === 1 ? '' : 's'}`,
    `${cacheIds.length} cache${cacheIds.length === 1 ? '' : 's'}`,
  ].filter((s) => s !== null).join(' · ');
  const titleW = 22 * 0.62 * title.length + 16 + meta.length * 7;
  const legendW = CONDITIONS.reduce((n, c) => n + 30 + c.name.length * 7 + 12, 0) + 90;
  const w = Math.max(maxX - minX, legendW, titleW, 360) + 2 * PAD;
  const contentBottom = PAD + TITLE_H + (maxY - minY);
  const h = contentBottom + LEGEND_H + PAD;

  const out: string[] = [];
  const titleX = PAD + 22 * 0.62 * title.length + 16;
  out.push(
    `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 ${num(w)} ${num(h)}" width="${num(w)}" height="${num(h)}" font-family="${FONT}">`,
    `<rect x="0" y="0" width="${num(w)}" height="${num(h)}" fill="#FFFFFF"/>`,
    `<text x="${PAD}" y="${PAD + 8}" font-size="22" font-weight="700" fill="#0F172A">${esc(title)}</text>`,
    `<text x="${num(titleX)}" y="${PAD + 8}" font-size="14" fill="#64748B">${esc(meta)}</text>`,
  );

  const arrowDefs = new Set<string>();
  /** A filled head, or (hollow) an outline inset a unit so the marker box does not clip it. */
  const arrow = (colour: string, hollow = false): string => {
    const id = `arrow-${colour.replace('#', '')}${hollow ? '-hollow' : ''}`;
    if (!arrowDefs.has(id)) {
      arrowDefs.add(id);
      out.push(hollow
        ? `<marker id="${id}" viewBox="0 0 10 10" refX="9" refY="5" markerWidth="7" markerHeight="7" orient="auto"><path d="M 1 1 L 9 5 L 1 9 z" fill="none" stroke="${colour}" stroke-width="1.4" stroke-linejoin="round"/></marker>`
        : `<marker id="${id}" viewBox="0 0 10 10" refX="9" refY="5" markerWidth="7" markerHeight="7" orient="auto"><path d="M 0 0 L 10 5 L 0 10 z" fill="${colour}"/></marker>`);
    }
    return id;
  };
  const curve = (x1: number, y1: number, x2: number, y2: number) => {
    const dx = Math.max(40, Math.abs(x2 - x1) / 2);
    return `M ${num(x1)} ${num(y1)} C ${num(x1 + dx)} ${num(y1)}, ${num(x2 - dx)} ${num(y2)}, ${num(x2)} ${num(y2)}`;
  };
  /** The board's condition pill: an 18 px rounded square in the condition's colour, its letter in white, centred on (x, y). */
  const pill = (x: number, y: number, colour: string, letter: string) => {
    out.push(
      `<rect x="${num(x - 9)}" y="${num(y - 9)}" width="18" height="18" rx="4" ry="4" fill="${colour}"/>`,
      `<text x="${num(x)}" y="${num(y)}" text-anchor="middle" dominant-baseline="central" font-size="10.5" font-weight="700" font-family="${MONO}" fill="#FFFFFF">${esc(letter)}</text>`,
    );
  };

  // cache lines first: from under the cron badge to a cache below, else from the triangle's back; a bent one is the board's
  // bent curve (the same bend, in the same units), from the triangle's back into the cache's top
  const tri = triangle(T, wf?.rotation);
  for (const [cid, c] of C) {
    const bend = wf?.cacheBends?.[cid];
    const ct = b.caches[cid]!.rotation;
    if (wf?.rotation || ct) {
      // a turned triangle or cache: the board's line from the turned back into the turned entry
      const es = turnSide(Position.Top, ct);
      out.push(`<path data-part="cache" d="${cachePath(tri.back, sidePoint(c, es), bend ?? null, { from: tri.backOut, to: sideVector(es) }).d}" stroke="${CACHE_STROKE}" stroke-width="1.6" stroke-dasharray="6 5" fill="none"/>`);
      continue;
    }
    if (bend) {
      out.push(`<path data-part="cache" d="${cachePath({ x: T.x, y: T.y + T.h / 2 }, { x: c.x + c.w / 2, y: c.y }, bend).d}" stroke="${CACHE_STROKE}" stroke-width="1.6" stroke-dasharray="6 5" fill="none"/>`);
      continue;
    }
    const below = c.y >= B.y + B.h;
    const [x1, y1] = below ? [B.x + B.w / 2, B.y + B.h] : [T.x, T.y + T.h / 2];
    const [x2, y2] = [c.x + c.w / 2, below ? c.y : c.y + c.h];
    const mid = (y1 + y2) / 2;
    const d = below
      ? `M ${num(x1)} ${num(y1)} C ${num(x1)} ${num(mid)}, ${num(x2)} ${num(mid)}, ${num(x2)} ${num(y2)}`
      : curve(x1, y1, x2, y2);
    out.push(`<path data-part="cache" d="${d}" stroke="${CACHE_STROKE}" stroke-width="1.6" stroke-dasharray="6 5" fill="none"/>`);
  }

  // entry arrows from the tip, and wires between reached steps, at the middle of the box headers
  // a bent wire is the board's bent curve (the same bend, in the same units); an unbent one is the plain curve
  const line = (from: { x: number; y: number }, to: Box, colour: string, idle: boolean, kind: 'entry' | 'wire', bend?: Point, fromOut?: Point, toT?: Turn) => {
    const is = turnSide(Position.Left, toT), tv = sideVector(is), at = sidePoint(to, is);
    const x2 = at.x;
    const y2 = at.y;
    const m = arrow(colour, idle);
    // a turned end: leave square to the turned side, enter square to the turned side (the board's curve)
    // a bent entry arrow is the board's: React Flow's bezier (the cache line's shape) from the tip, pulled by its bend
    const d = kind === 'entry' && bend
      ? cachePath(from, { x: x2 + tv.x * 2, y: y2 + tv.y * 2 }, bend, { from: fromOut ?? { x: 1, y: 0 }, to: tv }).d
      : fromOut || toT
      ? wirePath(from, { x: x2 - tv.x * 9, y: y2 - tv.y * 9 }, bend ?? null, { from: fromOut ?? { x: 1, y: 0 }, to: tv }).d
      : bend ? wirePath(from, { x: x2 + 9, y: y2 }, bend).d : curve(from.x, from.y, x2, y2);
    out.push(`<path data-part="${kind}" d="${d}" stroke="${colour}" stroke-width="2.2" fill="none"${idle ? ` opacity="${IDLE_OPACITY}"` : ''} marker-end="url(#${m})"/>`);
    return { mx: (from.x + x2) / 2, my: (from.y + y2) / 2 };
  };
  const never = conditionInfo(NEVER);
  for (const id of wf?.entryStepIds ?? []) {
    const to = S.get(id);
    if (!to) continue;
    const frozen = b.steps[id]!.entryCondition === NEVER;
    const unscheduled = !frozen && (wf!.entryCrons?.[id] ?? '').trim() === '';
    const eb = wf!.entryBends?.[id];
    const { mx, my } = wf!.rotation || b.steps[id]!.rotation
      ? line(tri.tip, to, INK, frozen || unscheduled, 'entry', eb, tri.out, b.steps[id]!.rotation)
      : line({ x: T.x + T.w, y: T.y + T.h / 2 }, to, INK, frozen || unscheduled, 'entry', eb);
    // why it never fires, below its middle, as the board says it
    if (frozen) {
      pill(mx - 22, my + 16, never.colour, never.letter);
      out.push(`<text data-part="idle" x="${num(mx - 9)}" y="${num(my + 16)}" dominant-baseline="central" font-size="11" font-weight="600" font-family="${MONO}" fill="${never.colour}">frozen</text>`);
    } else if (unscheduled) {
      out.push(`<text data-part="idle" x="${num(mx)}" y="${num(my + 16)}" text-anchor="middle" dominant-baseline="central" font-size="11" font-style="italic" font-family="${MONO}" fill="#64748B">⏱ not scheduled</text>`);
    }
  }
  for (const id of stepIds) {
    const from = S.get(id)!;
    for (const next of b.steps[id]!.nextStepIds) {
      const to = S.get(next);
      const cond = b.steps[next]!.entryCondition;
      const ft = b.steps[id]!.rotation, tt = b.steps[next]!.rotation;
      if (to && (ft || tt)) {
        const os = turnSide(Position.Right, ft);
        line(sidePoint(from, os), to, conditionInfo(cond).colour, cond === NEVER, 'wire', b.steps[id]!.bends?.[next], sideVector(os), tt);
      } else if (to) line({ x: from.x + from.w, y: from.y + HEAD_H / 2 }, to, conditionInfo(cond).colour, cond === NEVER, 'wire', b.steps[id]!.bends?.[next]);
    }
  }

  // the triangle and its cron badge
  const cron = wf ? scheduleSummary(wf) : '⏱ not scheduled';
  const crons = wf ? distinctCrons(wf) : [];
  const reading = crons.length === 1 ? cronText(crons[0]!) : null;
  out.push(
    `<polygon points="${tri.corners.map((q) => `${num(q.x)},${num(q.y)}`).join(' ')}" fill="#EEF2FF" stroke="${TRI_STROKE}" stroke-width="2" stroke-linejoin="round"/>`,
    `<g data-part="cron">`,
    `<rect x="${num(B.x)}" y="${num(B.y)}" width="${B.w}" height="${B.h}" rx="8" ry="8" fill="#EEF2FF" stroke="#C7D2FE"/>`,
  );
  out.push(
    `<text x="${num(B.x + B.w / 2)}" y="${num(B.y + (reading ? 17 : B.h / 2))}" text-anchor="middle" dominant-baseline="central" font-size="13" font-weight="600" font-family="${MONO}" fill="#3730A3">${esc(clip(cron, 19))}</text>`,
  );
  if (reading) out.push(`<text x="${num(B.x + B.w / 2)}" y="${num(B.y + 34)}" text-anchor="middle" dominant-baseline="central" font-size="11" fill="#6366F1">${esc(clip(reading, 22))}</text>`);
  out.push('</g>');

  // a box: name header, a rule, then key/value rows (key left, value right in mono, both clipped to fit)
  const box = (p: Box, name: string, rows: Row[], fill: string, stroke: string, part: string, more = 0, condition?: number) => {
    // a step's header ends in its condition pill, as on the board's card: the name gives up its room
    const nameW = p.w - 28 - (condition === undefined ? 0 : 26);
    out.push(
      `<g data-part="${part}">`,
      `<rect x="${num(p.x)}" y="${num(p.y)}" width="${p.w}" height="${p.h}" rx="8" ry="8" fill="${fill}" stroke="${stroke}" stroke-width="1.5"/>`,
      `<text x="${num(p.x + 14)}" y="${num(p.y + HEAD_H / 2)}" dominant-baseline="central" font-size="14" font-weight="600" fill="#0F172A">${esc(clip(name, Math.floor(nameW / 7.6)))}</text>`,
      `<line x1="${num(p.x)}" y1="${num(p.y + HEAD_H)}" x2="${num(p.x + p.w)}" y2="${num(p.y + HEAD_H)}" stroke="#E2E8F0"/>`,
    );
    if (condition !== undefined) {
      const c = conditionInfo(condition);
      pill(p.x + p.w - 14 - 9, p.y + HEAD_H / 2, c.colour, c.letter);
    }
    const inner = p.w - 28;
    rows.forEach((r, i) => {
      const y = p.y + HEAD_H + ROW_H * i + ROW_H / 2 + 4;
      // about 7px a character; the key keeps what the value does not need, and never less than 8 characters
      const total = Math.floor(inner / 7) - 2;
      const keyN = Math.min(r.key.length, Math.max(8, total - r.value.length));
      const valN = Math.max(4, total - keyN);
      out.push(
        `<text x="${num(p.x + 14)}" y="${num(y)}" dominant-baseline="central" font-size="12" fill="#64748B">${esc(clip(r.key, keyN))}</text>`,
        `<text x="${num(p.x + p.w - 14)}" y="${num(y)}" text-anchor="end" dominant-baseline="central" font-size="12" font-family="${MONO}" fill="${r.masked ? '#94A3B8' : '#0F172A'}">${esc(clip(r.value, valN))}</text>`,
      );
    });
    if (more > 0) {
      const y = p.y + HEAD_H + ROW_H * rows.length + ROW_H / 2 + 4;
      out.push(`<text x="${num(p.x + 14)}" y="${num(y)}" dominant-baseline="central" font-size="12" font-style="italic" fill="#94A3B8">+${more} more</text>`);
    }
    if (rows.length === 0 && more === 0) {
      out.push(`<text x="${num(p.x + 14)}" y="${num(p.y + HEAD_H + ROW_H / 2 + 4)}" dominant-baseline="central" font-size="12" font-style="italic" fill="#94A3B8">no settings</text>`);
    }
    out.push('</g>');
  };

  for (const id of stepIds) {
    const rows = rowsOf.get(id)!;
    box(S.get(id)!, b.steps[id]!.name, rows.slice(0, MAX_ROWS), '#FFFFFF', '#CBD5E1', 'step', Math.max(0, rows.length - MAX_ROWS), b.steps[id]!.entryCondition);
  }
  for (const [id, c] of C) {
    const cache = b.caches[id]!;
    box(c, cache.name, [{ key: 'root', value: cache.root }, { key: 'items', value: String(cache.itemCount) }], '#F8FAFC', CACHE_STROKE, 'cache');
  }

  // legend below: the five conditions and the cache line
  const ly = contentBottom + 22;
  let lx = PAD;
  for (const { value } of CONDITIONS) {
    const c = conditionInfo(value);
    pill(lx + 8, ly, c.colour, c.letter);
    out.push(`<text x="${num(lx + 22)}" y="${num(ly)}" dominant-baseline="central" font-size="12" fill="#334155">${esc(c.name)}</text>`);
    lx += 30 + c.name.length * 7 + 12;
  }
  out.push(
    `<line x1="${num(lx)}" y1="${num(ly)}" x2="${num(lx + 30)}" y2="${num(ly)}" stroke="${CACHE_STROKE}" stroke-width="1.6" stroke-dasharray="6 5"/>`,
    `<text x="${num(lx + 38)}" y="${num(ly)}" dominant-baseline="central" font-size="12" fill="#334155">cache</text>`,
  );
  out.push('</svg>');
  return out.join('\n');
}
