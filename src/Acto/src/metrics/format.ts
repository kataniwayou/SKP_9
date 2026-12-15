// Pure number and duration formatters for the Metrics overlay.
// Rounding always goes down (except durationUp, the wait for a new message); a trailing ".0" is dropped.

const EPS = 1e-6 // absorbs float error such as 9.8 * 10 = 98.00000000000001 or 0.29 * 100 = 28.999999999999996

function floorTo1(x: number): string {
  const v = Math.floor(x * 10 + EPS) / 10
  return Number.isInteger(v) ? String(v) : v.toFixed(1)
}

function floorInt(x: number): number {
  return Math.floor(x + EPS)
}

/** Compact number for board chips: 9999, 12.4K, 124K, 1.2M, 12M. */
export function chipNumber(n: number): string {
  if (n < 10_000) return String(floorInt(n))
  if (n < 100_000) return `${floorTo1(n / 1_000)}K`
  if (n < 1_000_000) return `${floorInt(n / 1_000)}K`
  if (n < 10_000_000) return `${floorTo1(n / 1_000_000)}M`
  return `${floorInt(n / 1_000_000)}M`
}

/** Full number with comma thousands separators, regardless of locale. */
export function exactNumber(n: number): string {
  return Math.floor(n + EPS).toLocaleString('en-US')
}

/**
 * Per-second rate: one decimal under 10, none from 10; `short` uses K/M rules. The long form reads per minute under
 * 0.1/s, so a slow but real rate (a trigger every 10 s) is not floored to "0/s" [load test round 2, 12-14].
 */
export function rate(n: number, short: boolean): string {
  if (!short && n > 0 && n < 0.1) { const m = floorTo1(n * 60); return m === '0' ? '<0.1/min' : `${m}/min` }
  if (n < 10) return `${floorTo1(n)}/s`
  return `${short ? chipNumber(n) : exactNumber(n)}/s`
}

/**
 * A short time read in the Metrics tab (work avg, work p95, queue wait p95): ms under 1s, one decimal from 1s to under 10s
 * (rounded down, ".0" dropped, as rates under 10), then as duration().
 */
export function workTime(seconds: number): string {
  if (seconds < 1) return `${Math.round(seconds * 1000)}ms`
  if (seconds < 10) return `${floorTo1(seconds)}s`
  return duration(seconds)
}

/**
 * Duration rounded UP, for "Wait for a new message" [user, 2026-12-14]: a wait is never shown shorter than it is, so
 * 0.2s reads 1s and 61s reads 2m. Same units as duration(); 0 stays 0s.
 */
export function durationUp(seconds: number): string {
  if (!Number.isFinite(seconds)) return 'never'
  const s = Math.max(0, Math.ceil(seconds - EPS))
  if (s < 60) return `${s}s`
  const m = Math.ceil(s / 60 - EPS)
  if (m < 60) return `${m}m`
  if (m < 1440) return `${Math.floor(m / 60)}h ${m % 60}m`
  return `${Math.ceil(m / 1440 - EPS)}d`
}

/** Duration: Ns, Nm, Nh Mm, Nd. Infinity reads as "never". */
export function duration(seconds: number): string {
  if (!Number.isFinite(seconds)) return 'never'
  const s = Math.floor(seconds)
  if (s < 60) return `${s}s`
  if (s < 3600) return `${Math.floor(s / 60)}m`
  if (s < 86400) return `${Math.floor(s / 3600)}h ${Math.floor((s % 3600) / 60)}m`
  return `${Math.floor(s / 86400)}d`
}

/** A share as a percent: one decimal rounded down (99.7%, 100%), two decimals under 1% (0.08%). */
export function percent(x: number): string {
  const p = x * 100
  if (p <= 0) return '0%'
  if (p < 1) { const v = Math.round(p * 100) / 100; return v === 0 ? '<0.01%' : `${v}%` }
  return `${Math.floor(p * 10 + EPS) / 10}%`
}

const MiB = 1024 * 1024

/** Bytes as whole MiB, rounded down: "93 MiB". */
export function mib(bytes: number): string {
  return `${exactNumber(bytes / MiB)} MiB`
}

/** A signed per-minute change from a per-second one, one decimal under 10: "+0.8 MiB/min", "-3.6/min". */
export function perMinute(perSecond: number, unit = ''): string {
  const m = Math.abs(perSecond) * 60
  const v = m < 10 ? floorTo1(m) : exactNumber(m)
  return `${perSecond < 0 ? '-' : '+'}${v}${unit === '' ? '' : ` ${unit}`}/min`
}
