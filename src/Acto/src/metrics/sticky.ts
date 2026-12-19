// Sticky metrics [user, 2026-12-17]: processors whose waiting and handled numbers stay on the top bar, in the order the
// user put them, remembered per browser (pattern of metrics/layers.ts). Ticked on the processor's Metrics tab.
import { chipTones, falling, rising, type ChipTone, type Readings } from './derive';
import { chipNumber, rate } from './format';
import type { ProcessorMetrics } from './useMetrics';

const KEY = 'acto.sticky';

/** The sticky processor ids, in order; none when nothing, junk or an unreadable storage is there. */
export function readSticky(storage: Storage | null): string[] {
  try {
    const raw = storage?.getItem(KEY);
    if (raw === null || raw === undefined) return [];
    const v: unknown = JSON.parse(raw);
    if (!Array.isArray(v)) return [];
    return [...new Set(v.filter((x): x is string => typeof x === 'string' && x !== ''))];
  } catch { return []; }
}

export function writeSticky(storage: Storage | null, ids: readonly string[]): void {
  try { storage?.setItem(KEY, JSON.stringify(ids)); } catch { /* not remembered */ }
}

/** Sticks (at the end) or unsticks a processor. */
export function setSticky(ids: readonly string[], id: string, on: boolean): string[] {
  const rest = ids.filter((x) => x !== id);
  return on ? [...rest, id] : rest;
}

/**
 * Moves the entry at `from` so it lands before the entry that is at `to` now (`to` = ids.length: last). The same list
 * when it would not move.
 */
export function moveSticky(ids: readonly string[], from: number, to: number): string[] {
  if (from < 0 || from >= ids.length) return [...ids];
  const at = Math.max(0, Math.min(ids.length, to));
  if (at === from || at === from + 1) return [...ids];
  const out = ids.filter((_, i) => i !== from);
  out.splice(at > from ? at - 1 : at, 0, ids[from]!);
  return out;
}

export interface StickyFace { waiting: string; handled: string; tones: { waiting: ChipTone; handled: ChipTone } }

/** What an entry says and in which tones: the old entrance chip's rules (overlay spec §5.3-5.5, §7). */
export function stickyFace(p: ProcessorMetrics | undefined): StickyFace {
  const r: Readings | null = p?.readings ?? null;
  if (!p || p.state === 'nodata' || r === null) return { waiting: '–', handled: '–', tones: { waiting: 'grey', handled: 'grey' } };
  // ↑ only when growing (the rule that turns it red and the tab's 'growing'); a steady queue gets no arrow
  const arrow = r.waiting > 0 ? (rising(r) ? ' ↑' : falling(r) < 0 ? ' ↓' : '') : '';
  return {
    waiting: `${chipNumber(r.waiting)}${arrow}`,
    handled: rate(r.handled, true),
    tones: p.state === 'live' ? chipTones(r) : { waiting: 'grey', handled: 'grey' },
  };
}

/** An entry's accessible name: the processor, then what it shows in words, then what a click does. */
export function stickyLabel(name: string, p: ProcessorMetrics | undefined, canOpen: boolean): string {
  const r = p?.readings ?? null;
  const tail = canOpen ? 'Open Metrics' : 'Not running now';
  if (!p || p.state === 'nodata' || r === null) return `${name}: no readings. ${tail}`;
  const trend = r.waiting > 0 ? (rising(r) ? ', rising' : falling(r) < 0 ? ', falling' : '') : '';
  const stale = p.state === 'live' ? '' : ', not current';
  return `${name}: ${chipNumber(r.waiting)} waiting${trend}; ${rate(r.handled, true)} handled${stale}. ${tail}`;
}
