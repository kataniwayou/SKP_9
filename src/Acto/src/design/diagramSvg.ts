import { conditionStyle } from '../board/wires';
import { CONDITIONS } from '../model/entryConditions';
import type { Id } from '../model/graph';
import { distinctCrons, scheduleSummary } from '../model/scheduleSummary';
import { reachOf, type BoardState } from './board';
import { halvesPath, lineHalves, pointAlong, type WireHalves } from '../board/wirePath';
import { CIRCLE_D, CIRCLE_X, WORKFLOW_W } from '../board/geometry';
import type { LineEnd } from '../board/edges/lineEnds';
import { CLASSIC, circleDir, circlePoint, sideDir } from '../board/points';

const FONT = "'Segoe UI', Roboto, Helvetica, Arial, sans-serif";
const MONO = "Consolas, 'Courier New', monospace";
const PAD = 32;
const TITLE_H = 44;
const LEGEND_H = 44;

// wide enough for "⏱ " plus the longest preset, `0 0 8 * * MON-FRI` (19 characters of 13px mono)
const BADGE_W = 156;
const BADGE_H = 44;
const BADGE_GAP = 10;
const BOX_W = 250;
const CACHE_W = 220;
const HEAD_H = 34;
/** Where a card's text starts and its pill ends, in from its sides. */
const TEXT_IN = 14;
/** How far inside a card or the circle a point's mark's middle sits: with its white halo it ends 11.5 in, short of TEXT_IN [2026-12-27]. */
const MARK_IN = 6;
const ROW_H = 20;
/** Under the last row: room for a bottom point's mark, so it never lands on that row. */
const BOX_PAD = 12;
/** Widths of a 12 px setting name and of its mono value, a character. */
const KEY_CH = 6.4;
const VALUE_CH = 7.2;
/** The workflow name inside its circle is cut at the board's width (board.css .tri-nm). */
const CIRCLE_NAME_W = 84;
const MAX_ROWS = 12;
const GAP = 24;
const CIRCLE_STROKE = '#4F46E5';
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

/** Where a line meets a card on a side (left and right at the header's middle, top and bottom at the middle), moved `off` along the side. */
function cardEnd(p: Box, side: number, off: number): LineEnd {
  const dir = sideDir(side);
  const at = side === 0 ? { x: p.x + p.w, y: p.y + HEAD_H / 2 + off }
    : side === 2 ? { x: p.x, y: p.y + HEAD_H / 2 + off }
    : side === 3 ? { x: p.x + p.w / 2 + off, y: p.y }
    : { x: p.x + p.w / 2 + off, y: p.y + p.h };
  return { at, dir };
}
/** One of the workflow circle's 12 points. */
function circleEnd(c: Box, i: number): LineEnd {
  const q = circlePoint(CIRCLE_D, i);
  return { at: { x: c.x + q.x, y: c.y + q.y }, dir: circleDir(i) };
}

interface LineSpec {
  kind: 'entry' | 'wire' | 'cache';
  from: { id: string; box: Box; side?: number; circle?: number };
  to: { id: string; box: Box; side: number };
  colour: string; idle: boolean;
}
interface DrawnLine extends LineSpec { halves: WireHalves; start: LineEnd; end: LineEnd }

/** Every line's curve from its stored points; ends sharing a card side meet at its one point, as on the board. */
function drawLines(specs: LineSpec[]): DrawnLine[] {
  return specs.map((l) => {
    const start = l.from.circle !== undefined ? circleEnd(l.from.box, l.from.circle) : cardEnd(l.from.box, l.from.side ?? 0, 0);
    const end = cardEnd(l.to.box, l.to.side, 0);
    return { ...l, start, end, halves: lineHalves(start.at, start.dir, end.at, end.dir) };
  });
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

/** A cache line's round dots, as on the board (board.css .cache-line) [user, 2026-12-26]. */
const CACHE_DOTS = 'stroke-width="2.2" stroke-dasharray="0 5" stroke-linecap="round"';

/**
 * One standalone SVG of a workflow for its Kibana tab [user, 2026-11-22], in Acto's look on white: the name, version,
 * save time and counts; the workflow circle with its name in it and its cron (and a plain reading of it) under it; each step it reaches with this
 * workflow's settings as key/value rows (secrets masked) and its entry condition as the board's square pill; its caches
 * with root and item count on dotted lines; the wires at the box headers, as the board draws them [user, 2026-11-25]: a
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
  // the circle and its cron badge are one block; the workflow's place is its node's corner, the circle sits as on the board
  const wfAt = place(wf?.at, WORKFLOW_W, CIRCLE_D);
  const cb: Box = { x: wfAt.x + CIRCLE_X, y: wfAt.y, w: CIRCLE_D, h: CIRCLE_D };
  const tb: Box = { x: cb.x + CIRCLE_D / 2 - BADGE_W / 2, y: cb.y, w: BADGE_W, h: CIRCLE_D + BADGE_GAP + BADGE_H };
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

  // each line from its stored points (a line that names none uses its classic ones); the same geometry as the board
  const never = conditionInfo(NEVER);
  const specsOf = (sb: Map<Id, Box>, cbs: Map<Id, Box>, circ: Box): LineSpec[] => {
    const specs: LineSpec[] = [];
    for (const [cid, c] of cbs) {
      const p = wf?.cachePoints?.[cid];
      specs.push({ kind: 'cache', from: { id: workflowId, box: circ, circle: p?.from ?? CLASSIC.cache.from }, to: { id: cid, box: c, side: p?.to ?? CLASSIC.cache.to }, colour: CACHE_STROKE, idle: false });
    }
    for (const id of wf?.entryStepIds ?? []) {
      const s = sb.get(id);
      if (!s) continue;
      const p = wf?.entryPoints?.[id], frozen = b.steps[id]!.entryCondition === NEVER;
      specs.push({ kind: 'entry', from: { id: workflowId, box: circ, circle: p?.from ?? CLASSIC.entry.from }, to: { id, box: s, side: p?.to ?? CLASSIC.entry.to }, colour: INK, idle: frozen || (wf!.entryCrons?.[id] ?? '').trim() === '' });
    }
    for (const id of stepIds) {
      for (const next of b.steps[id]!.nextStepIds) {
        const f = sb.get(id), t = sb.get(next);
        if (!f || !t) continue;
        const p = b.steps[id]!.points?.[next], cond = b.steps[next]!.entryCondition;
        specs.push({ kind: 'wire', from: { id, box: f, side: p?.from ?? CLASSIC.wire.from }, to: { id: next, box: t, side: p?.to ?? CLASSIC.wire.to }, colour: conditionInfo(cond).colour, idle: cond === NEVER });
      }
    }
    return specs;
  };
  // every curve counts toward the picture's bounds (with room for the stroke): a curve can reach past the boxes
  const curvePoints: Box[] = [];
  for (const l of drawLines(specsOf(steps, caches, cb))) {
    for (let i = 0; i <= 40; i++) { const q = pointAlong(l.halves, i / 40); curvePoints.push({ x: q.x - 6, y: q.y - 6, w: 12, h: 12 }); }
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
  const T: Box = shift(cb);
  const B: Box = { x: tb.x + ox, y: T.y + CIRCLE_D + BADGE_GAP, w: BADGE_W, h: BADGE_H };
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
  out.push(
    `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 ${num(w)} ${num(h)}" width="${num(w)}" height="${num(h)}" font-family="${FONT}">`,
    `<rect x="0" y="0" width="${num(w)}" height="${num(h)}" fill="#FFFFFF"/>`,
    `<text x="${PAD}" y="${PAD + 8}" font-size="22" font-weight="700" fill="#0F172A">${esc(title)}<tspan dx="16" font-size="14" font-weight="400" fill="#64748B">${esc(meta)}</tspan></text>`,
  );

  /** The board's condition pill: an 18 px rounded square in the condition's colour, its letter in white, centred on (x, y). */
  const pill = (x: number, y: number, colour: string, letter: string) => {
    out.push(
      `<rect x="${num(x - 9)}" y="${num(y - 9)}" width="18" height="18" rx="4" ry="4" fill="${colour}"/>`,
      `<text x="${num(x)}" y="${num(y)}" text-anchor="middle" dominant-baseline="central" font-size="10.5" font-weight="700" font-family="${MONO}" fill="#FFFFFF">${esc(letter)}</text>`,
    );
  };

  // cache lines first, then entry arrows, then wires between reached steps, each in its own colour; no heads [user, 2026-12-24]
  const drawn = drawLines(specsOf(S, C, T));
  for (const l of drawn) {
    const { d, mid } = halvesPath(l.halves);
    if (l.kind === 'cache') {
      out.push(`<path data-part="cache" d="${d}" stroke="${CACHE_STROKE}" ${CACHE_DOTS} fill="none"/>`);
      continue;
    }
    out.push(
      `<path data-part="${l.kind}" d="${d}" stroke="${l.colour}" stroke-width="2.2" fill="none"${l.idle ? ` opacity="${IDLE_OPACITY}"` : ''}/>`,
    );
    if (l.kind !== 'entry') continue;
    const id = l.to.id, mx = mid.x, my = mid.y;
    // why it never fires, below its middle, as the board says it
    if (b.steps[id]!.entryCondition === NEVER) {
      pill(mx - 22, my + 16, never.colour, never.letter);
      out.push(`<text data-part="idle" x="${num(mx - 9)}" y="${num(my + 16)}" dominant-baseline="central" font-size="11" font-weight="600" font-family="${MONO}" fill="${never.colour}">frozen</text>`);
    } else if (l.idle) {
      out.push(`<text data-part="idle" x="${num(mx)}" y="${num(my + 16)}" text-anchor="middle" dominant-baseline="central" font-size="11" font-style="italic" font-family="${MONO}" fill="#64748B">⏱ not scheduled</text>`);
    }
  }

  // the circle and its cron badge
  const cron = wf ? scheduleSummary(wf) : '⏱ not scheduled';
  const crons = wf ? distinctCrons(wf) : [];
  const reading = crons.length === 1 ? cronText(crons[0]!) : null;
  out.push(
    `<circle cx="${num(T.x + T.w / 2)}" cy="${num(T.y + T.h / 2)}" r="${T.w / 2}" fill="#EEF2FF" stroke="${CIRCLE_STROKE}" stroke-width="2"/>`,
    `<text data-part="circle-name" x="${num(T.x + T.w / 2)}" y="${num(T.y + T.h / 2)}" text-anchor="middle" dominant-baseline="central" font-size="14" fill="#0F172A">${esc(clip(title, Math.floor(CIRCLE_NAME_W / 7.6)))}</text>`,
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
    const nameW = p.w - 2 * TEXT_IN - (condition === undefined ? 0 : 26);
    out.push(
      `<g data-part="${part}">`,
      `<rect x="${num(p.x)}" y="${num(p.y)}" width="${p.w}" height="${p.h}" rx="8" ry="8" fill="${fill}" stroke="${stroke}" stroke-width="1.5"/>`,
      `<text x="${num(p.x + TEXT_IN)}" y="${num(p.y + HEAD_H / 2)}" dominant-baseline="central" font-size="14" font-weight="600" fill="#0F172A">${esc(clip(name, Math.floor(nameW / 7.6)))}</text>`,
      `<line x1="${num(p.x)}" y1="${num(p.y + HEAD_H)}" x2="${num(p.x + p.w)}" y2="${num(p.y + HEAD_H)}" stroke="#E2E8F0"/>`,
    );
    if (condition !== undefined) {
      const c = conditionInfo(condition);
      pill(p.x + p.w - TEXT_IN - 9, p.y + HEAD_H / 2, c.colour, c.letter);
    }
    const inner = p.w - 2 * TEXT_IN;
    rows.forEach((r, i) => {
      const y = p.y + HEAD_H + ROW_H * i + ROW_H / 2 + 4;
      // the key keeps what the value does not need, and never less than 8 characters
      const room = inner - 12;
      const keyN = Math.min(r.key.length, Math.max(8, Math.floor((room - r.value.length * VALUE_CH) / KEY_CH)));
      const valN = Math.max(4, Math.floor((room - keyN * KEY_CH) / VALUE_CH));
      out.push(
        `<text x="${num(p.x + TEXT_IN)}" y="${num(y)}" dominant-baseline="central" font-size="12" fill="#64748B">${esc(clip(r.key, keyN))}</text>`,
        `<text x="${num(p.x + p.w - TEXT_IN)}" y="${num(y)}" text-anchor="end" dominant-baseline="central" font-size="12" font-family="${MONO}" fill="${r.masked ? '#94A3B8' : '#0F172A'}">${esc(clip(r.value, valN))}</text>`,
      );
    });
    if (more > 0) {
      const y = p.y + HEAD_H + ROW_H * rows.length + ROW_H / 2 + 4;
      out.push(`<text x="${num(p.x + TEXT_IN)}" y="${num(y)}" dominant-baseline="central" font-size="12" font-style="italic" fill="#94A3B8">+${more} more</text>`);
    }
    if (rows.length === 0 && more === 0) {
      out.push(`<text x="${num(p.x + TEXT_IN)}" y="${num(p.y + HEAD_H + ROW_H / 2 + 4)}" dominant-baseline="central" font-size="12" font-style="italic" fill="#94A3B8">no settings</text>`);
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

  // the point marks over the boxes, as the board draws them [user, 2026-12-24]: a step point a line enters points in, one a
  // line leaves points out, a circle point an entry arrow leaves points out; a cache line marks neither end; a point used
  // both ways gets none
  const roles = new Map<string, { end: LineEnd; role: 'in' | 'out' | 'both' }>();
  const give = (key: string, end: LineEnd, role: 'in' | 'out') => {
    const had = roles.get(key);
    roles.set(key, { end, role: !had || had.role === role ? role : 'both' });
  };
  for (const l of drawn) {
    if (l.kind === 'cache') continue;
    give(l.from.circle !== undefined ? `wf:${l.from.circle}` : `${l.from.id}:${l.from.side ?? 0}`, l.start, 'out');
    give(`${l.to.id}:${l.to.side}`, l.end, 'in');
  }
  for (const { end, role } of roles.values()) {
    if (role === 'both') continue;
    const inset = { x: end.at.x - end.dir.x * MARK_IN, y: end.at.y - end.dir.y * MARK_IN };
    const d = role === 'out' ? end.dir : { x: -end.dir.x, y: -end.dir.y }, n = { x: -d.y, y: d.x };
    const tip = { x: inset.x + d.x * 3, y: inset.y + d.y * 3 }, base = { x: inset.x - d.x * 3, y: inset.y - d.y * 3 };
    const path = `M ${num(base.x + n.x * 4.5)} ${num(base.y + n.y * 4.5)} L ${num(tip.x)} ${num(tip.y)} L ${num(base.x - n.x * 4.5)} ${num(base.y - n.y * 4.5)}`;
    out.push(
      `<path data-part="mark-${role}" d="${path}" fill="none" stroke="#FFFFFF" stroke-width="5" stroke-linecap="round" stroke-linejoin="round"/>`,
      `<path data-part="mark-${role}" d="${path}" fill="none" stroke="#52525B" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"/>`,
    );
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
    `<line x1="${num(lx)}" y1="${num(ly)}" x2="${num(lx + 30)}" y2="${num(ly)}" stroke="${CACHE_STROKE}" ${CACHE_DOTS}/>`,
    `<text x="${num(lx + 38)}" y="${num(ly)}" dominant-baseline="central" font-size="12" fill="#334155">cache</text>`,
  );
  out.push('</svg>');
  return out.join('\n');
}
