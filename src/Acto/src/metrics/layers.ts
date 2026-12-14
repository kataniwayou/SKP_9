// The Metrics overlay's settings, remembered per browser (pattern of shell/shown.ts).

const KEY = 'acto.layers';

export type IntervalS = 5 | 15 | 30 | 60;
export interface Layers { metrics: boolean; intervalS: IntervalS }

export const DEFAULT_LAYERS: Layers = { metrics: false, intervalS: 15 };

const INTERVALS: readonly number[] = [5, 15, 30, 60];

/** The stored settings; the default when nothing, junk or an unreadable storage is there, and 15 s for a bad interval. */
export function readLayers(storage: Storage | null): Layers {
  try {
    const raw = storage?.getItem(KEY);
    if (raw === null || raw === undefined) return DEFAULT_LAYERS;
    const v: unknown = JSON.parse(raw);
    if (typeof v !== 'object' || v === null) return DEFAULT_LAYERS;
    const { metrics, intervalS } = v as Record<string, unknown>;
    return {
      metrics: metrics === true,
      intervalS: INTERVALS.includes(intervalS as number) ? (intervalS as IntervalS) : DEFAULT_LAYERS.intervalS,
    };
  } catch { return DEFAULT_LAYERS; }
}

/** Remembers the settings; a storage that refuses is ignored. */
export function writeLayers(storage: Storage | null, l: Layers): void {
  try { storage?.setItem(KEY, JSON.stringify(l)); } catch { /* not remembered */ }
}
