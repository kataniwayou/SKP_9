// The toolbox's Steps in the order the user dragged them into [user, 2026-12-23], remembered per browser (the pattern of
// metrics/sticky.ts). Processors the saved order does not name keep their own order, after the ones it does.
import { moveSticky } from '../metrics/sticky';

const KEY = 'acto.toolboxOrder';

/** The saved processor ids, in order; none when nothing, junk or an unreadable storage is there. */
export function readToolboxOrder(storage: Storage | null): string[] {
  try {
    const raw = storage?.getItem(KEY);
    if (raw === null || raw === undefined) return [];
    const v: unknown = JSON.parse(raw);
    if (!Array.isArray(v)) return [];
    return [...new Set(v.filter((x): x is string => typeof x === 'string' && x !== ''))];
  } catch { return []; }
}

export function writeToolboxOrder(storage: Storage | null, ids: readonly string[]): void {
  try { storage?.setItem(KEY, JSON.stringify(ids)); } catch { /* not remembered */ }
}

/** The items in the saved order: the named ones first, as saved; the rest after, in their given order. */
export function inOrder<T extends { id: string }>(items: readonly T[], order: readonly string[]): T[] {
  const rank = new Map(order.map((id, i) => [id, i]));
  const named = items.filter((p) => rank.has(p.id)).sort((a, b) => rank.get(a.id)! - rank.get(b.id)!);
  return [...named, ...items.filter((p) => !rank.has(p.id))];
}

/** Moves the item at `from` to land before the one at `to` now (`to` = length: last); the same list when it would not move. */
export const moveItem = moveSticky;

export interface Band { top: number; bottom: number }

/** Where an item dragged to `y` lands: before the first item whose middle is below it, else last. */
export function landingY(rects: readonly Band[], y: number): number {
  const i = rects.findIndex((r) => y < (r.top + r.bottom) / 2);
  return i < 0 ? rects.length : i;
}

/**
 * How far item `k` slides down (negative: up) while item `from` is held over landing `to`: the ones it passes step aside
 * by its height and the gap; the held item's own place (an empty slot) slides to where it will land. The vertical twin
 * of the sticky metrics' shiftOf.
 */
export function shiftY(rects: readonly Band[], from: number, to: number, k: number): number {
  if (to === from || to === from + 1) return 0;
  const h = rects[from]!.bottom - rects[from]!.top;
  const gap = rects.length > 1 ? Math.max(0, rects[1]!.top - rects[0]!.bottom) : 0;
  if (to > from) {
    if (k === from) return rects[to - 1]!.bottom - rects[from]!.bottom;
    return k > from && k < to ? -(h + gap) : 0;
  }
  if (k === from) return rects[to]!.top - rects[from]!.top;
  return k >= to && k < from ? h + gap : 0;
}
