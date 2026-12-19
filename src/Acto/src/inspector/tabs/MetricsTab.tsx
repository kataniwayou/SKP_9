// The Metrics child tab under Processor (Metrics overlay spec §6, §7): one processor's readings, problem first.
import { useEffect, useState, type ReactNode } from 'react';
import { derive, falling, problemsOf, rising, type Derived, type Problem, type Readings } from '../../metrics/derive';
import { duration, durationUp, exactNumber, percent, rate, workTime } from '../../metrics/format';
import { fetchSeries, type Series } from '../../metrics/prom';
import { usageLine, type Rank, type Usage } from '../../metrics/rank';
import type { ProcessorMetrics } from '../../metrics/useMetrics';
import './metricsTab.css';

export type SeriesFetch = (processorId: string, signal: AbortSignal) => Promise<Series>;

const NONE = '–';
const QUEUE_WAIT_CAP = 300;
const Mi = 1024 * 1024;
const EPS = 1e-9;

const pad = (n: number) => String(n).padStart(2, '0');
/** Local hh:mm:ss, 24 h. */
export const clock = (t: number) => { const d = new Date(t); return `${pad(d.getHours())}:${pad(d.getMinutes())}:${pad(d.getSeconds())}`; };

const pct = percent;
/** Seconds as 44ms under a second, else a duration. */
const secs = (s: number | null) => (s === null ? NONE : workTime(s));
const perMin = (perS: number) => { const m = Math.abs(perS) * 60; return m < 10 ? `${Math.floor(m * 10 + EPS) / 10}` : exactNumber(m); };
const plural = (n: number, one: string, many = `${one}s`) => `${exactNumber(n)} ${n === 1 ? one : many}`;

type Tone = 'red' | 'green' | 'grey' | null;
interface Row { id: Exclude<Problem, 'emptiesNever'>; label: string; value: string; sub: string; tone: 'green' | null; bar?: number }

/** The §6.2 rows in their own order, with the tone each takes when it is not a problem. */
function rowsOf(r: Readings, d: Derived): Row[] {
  const memValue = d.memoryShare === null ? NONE
    : `${pct(d.memoryShare)} · ${d.memoryFullIn === 'steady' || d.memoryFullIn === null ? 'steady' : `full in ~${duration(d.memoryFullIn)}`}`;
  return [
    { id: 'keepingUp', label: 'Keeping up', value: d.keepingUp === null ? NONE : pct(d.keepingUp), tone: d.keepingUp === null ? null : 'green',
      sub: `handled ${rate(r.handled, false)} · arriving ${rate(Math.max(0, d.arriving), false)}` },
    { id: 'busy', label: 'Busy', value: d.busy === null ? NONE : pct(d.busy), tone: null,
      sub: `${plural(r.consumers, 'consumer')} · work avg ${secs(r.workAvg)} · capacity ${d.capacity === null ? NONE : rate(d.capacity, false)}` },
    { id: 'parked', label: 'Parked', value: `${exactNumber(r.parked15)} of ${exactNumber(r.consumed15)} · ${pct(d.parkedShare ?? 0)}`, tone: 'green',
      sub: `dead-letter ${exactNumber(r.deadLetter)}` },
    { id: 'failedSends', label: 'Failed sends', value: `${exactNumber(r.failed15)} of ${exactNumber(r.sends15)} · ${pct(d.failedShare ?? 0)}`, tone: 'green',
      sub: `out ${rate(r.out, false)}` },
    { id: 'memory', label: 'Memory', value: memValue, tone: d.memoryShare === null ? null : 'green',
      sub: r.memory === null ? NONE : `largest of ${plural(r.copies, 'copy', 'copies')} · ${exactNumber(r.memory / Mi)} / ${r.memoryLimit === null ? NONE : exactNumber(r.memoryLimit / Mi)} Mi`,
      ...(d.memoryShare === null ? {} : { bar: Math.min(1, d.memoryShare) }) },
    { id: 'restarts', label: 'Restarts', value: r.restarts15 > 0 ? `${exactNumber(r.restarts15)}×` : 'none', tone: 'green', sub: 'in the last 15 min' },
    { id: 'gate', label: 'Gate', value: r.gateOpen === null ? NONE : r.gateOpen ? 'open' : 'shut', tone: r.gateOpen === null ? null : 'green', sub: '' },
  ];
}
const EMPTY_ROWS: Row[] = [
  ['keepingUp', 'Keeping up'], ['busy', 'Busy'], ['parked', 'Parked'], ['failedSends', 'Failed sends'], ['memory', 'Memory'], ['restarts', 'Restarts'], ['gate', 'Gate'],
].map(([id, label]) => ({ id: id as Row['id'], label: label!, value: NONE, sub: 'no reading', tone: null }));

const toneCls = (t: Tone) => (t === null ? '' : ` tone-${t}`);
const Dot = ({ on }: { on: boolean }) => (on ? <span className="mt-dot" aria-label="problem" role="img" /> : <span className="mt-dot-gap" />);

/** A 70×18 line through the points, low values at the bottom; nothing without two points. */
function Spark({ points, tone }: { points: number[] | null; tone: Tone }) {
  if (!points || points.length < 2) return <svg className="mt-spark" aria-hidden="true" width="70" height="18" viewBox="0 0 70 18" />;
  const finite = points.filter(Number.isFinite);
  const top = finite.length > 0 ? Math.max(...finite) : 1;
  const max = top > 0 ? top : 1;
  const xy = points.map((v, i) => `${((i / (points.length - 1)) * 70).toFixed(1)},${(17 - (Math.min(Number.isFinite(v) ? v : max, max) / max) * 15).toFixed(1)}`);
  return <svg className={`mt-spark${toneCls(tone)}`} aria-hidden="true" width="70" height="18" viewBox="0 0 70 18"><polyline points={xy.join(' ')} /></svg>;
}

/**
 * The wait for a new message at each point of the waiting series (waiting ÷ handled at the same timestamp), 0 when nothing
 * waits. Paired by timestamp, not index: Prometheus leaves out empty steps, so the two series can have different points;
 * a waiting point with no handled point counts as nothing handled.
 */
export function waitSeries(s: Series): number[] {
  const handled = new Map(s.handled);
  return s.waiting.map(([t, w]) => { const h = handled.get(t) ?? 0; return w <= 0 ? 0 : h > 0 ? w / h : Infinity; });
}

export function MetricsTab({ processorId, processorName, version, metrics, usage, rank, conclusion, intervalS, series: seriesFetch = fetchSeries, sticky }: {
  processorId: string; processorName: string; version: string; metrics: ProcessorMetrics; usage: Usage[]; rank: Rank | null;
  conclusion: ReactNode; intervalS: number;
  /** Reads the 15-minute series for the sparklines; Prometheus by default (tests inject one). */
  series?: SeriesFetch;
  /** The processor's numbers on the top bar [user, 2026-12-17]: ticked, and how to change it. Absent: no tick. */
  sticky?: { on: boolean; set: (on: boolean) => void };
}) {
  const { state, readings: r, at, staleSince } = metrics;
  const live = state === 'live';
  const [series, setSeries] = useState<Series | null>(null);

  // Sparklines: read on opening and again with each new live reading (so every interval); a stale tab keeps the last ones;
  // no data shows none. A failed read leaves them empty and changes nothing else.
  useEffect(() => {
    if (state === 'nodata') { setSeries(null); return; }
    if (!live) return;
    const ctrl = new AbortController();
    seriesFetch(processorId, ctrl.signal).then((s) => { if (!ctrl.signal.aborted) setSeries(s); }, () => { if (!ctrl.signal.aborted) setSeries(null); });
    return () => ctrl.abort();
  }, [processorId, state, live, at, seriesFetch]);

  const when = state === 'stale' ? `STALE SINCE ${clock(staleSince ?? at)}` : state === 'live' ? `LIVE ${clock(at)}` : NONE;
  const head = `METRICS · ${when} · EVERY ${intervalS}S · LAST 15 MIN`;
  const copies = r ? `${plural(r.copies, 'copy', 'copies')} running` : 'no copies reporting';
  const used = usageLine(usage);
  const d = r ? derive(r) : null;
  const problems: Problem[] = r && d && live ? problemsOf(r, d) : [];
  const has = (p: Problem) => problems.includes(p);
  const grey = !live;
  const tone = (p: Problem | null, ok: 'green' | null): Tone => (grey ? 'grey' : p !== null && has(p) ? 'red' : ok);

  const rows = r && d ? rowsOf(r, d) : EMPTY_ROWS;
  const ordered = [...rows.filter((x) => has(x.id)), ...rows.filter((x) => !has(x.id))];
  const last = state === 'stale' ? ' · last values' : '';

  const waitValue = !d ? NONE : d.waitForNew === Infinity ? 'never' : `≈ ${durationUp(d.waitForNew)}`;
  const waitSub = !r ? 'no reading for this processor' : r.waiting <= 0 ? `0 waiting${last}` : `${exactNumber(r.waiting)} waiting ÷ ${rate(r.handled, false)}${last}`;
  const emptiesValue = !d ? NONE : typeof d.emptiesIn === 'number' ? `≈ ${duration(d.emptiesIn)}` : d.emptiesIn;
  const emptiesSub = !r || !d ? 'no reading for this processor'
    : d.emptiesIn === 'empty' ? `nothing waiting${last}`
      : rising(r) ? `growing ${perMin(r.waitingTrend)}/min · arriving faster than handled${last}`
        : falling(r) < 0 ? `shrinking ${perMin(falling(r))}/min${last}` : `not shrinking${last}`;
  const emptiesTone: Tone = !d ? 'grey' : tone('emptiesNever', d.emptiesIn === 'never' ? null : 'green');

  // ↑ only when growing, as on the chip: never beside 'steady'
  const trendArrow = r && r.waiting > 0 ? (rising(r) ? ' ↑' : falling(r) < 0 ? ' ↓' : '') : '';
  const qwait = !r || r.queueWaitP95 === null ? NONE : r.queueWaitP95 >= QUEUE_WAIT_CAP ? 'over 5m' : secs(r.queueWaitP95);

  return (
    <div className="metrics-tab">
      <div className="mt-head">
        <div className="mt-title">
          <div className="mt-name">{`${processorName} ${version}`}</div>
          {sticky && (
            <label className="mt-sticky">
              <input type="checkbox" checked={sticky.on} onChange={(e) => sticky.set(e.currentTarget.checked)} />
              Sticky on the top bar
            </label>
          )}
        </div>
        <div className="mt-cap mt-state">{head}</div>
        <div className="mt-sub">{used ? `${copies} · ${used}` : copies}</div>
        {r && rank && <div className={`mt-rank${toneCls(grey ? 'grey' : rank.worst && problems.length > 0 ? 'red' : null)}`}>{rank.text}</div>}
      </div>

      <div className="mt-big">
        <div className="mt-big-label"><span className="mt-label">Wait for a new message</span></div>
        <div className="mt-big-line">
          <span className={`mt-big-value${grey ? ' tone-grey' : ''}`}>{waitValue}</span>
          {r && <Spark points={series ? waitSeries(series) : null} tone={grey ? 'grey' : null} />}
        </div>
        <div className="mt-sub">{waitSub}</div>
      </div>
      <div className="mt-big">
        <div className="mt-big-label"><Dot on={has('emptiesNever')} /><span className="mt-label">Backlog empties in</span></div>
        <div className="mt-big-line">
          <span className={`mt-big-value${toneCls(emptiesTone)}`}>{emptiesValue}</span>
          {r && <Spark points={series ? series.waiting.map(([, v]) => v) : null} tone={grey ? 'grey' : has('emptiesNever') ? 'red' : null} />}
        </div>
        <div className="mt-sub">{emptiesSub}</div>
      </div>

      {ordered.map((row) => (
        <div key={row.id} className="mt-row" data-row={row.id}>
          <div className="mt-row-line">
            <Dot on={has(row.id)} />
            <span className="mt-label">{row.label}</span>
            <span className={`mt-value${toneCls(r ? tone(row.id, row.tone) : 'grey')}`}>{row.value}</span>
          </div>
          {row.sub && <div className="mt-sub mt-indent">{row.sub}</div>}
          {row.bar !== undefined && <div className="mt-bar mt-indent"><div style={{ width: `${(row.bar * 100).toFixed(1)}%` }} /></div>}
        </div>
      ))}

      <div className="mt-raw">
        <div className="mt-cap">RAW NUMBERS</div>
        {r ? (
          <div className="mt-raw-lines">
            <div>{`waiting ${exactNumber(r.waiting)}${trendArrow} · consumers ${exactNumber(r.consumers)}`}</div>
            <div>{`in ${rate(r.handled, false)} · out ${rate(r.out, false)}`}</div>
            <div>{`queue wait p95 ${qwait} · work p95 ${secs(r.workP95)}`}</div>
          </div>
        ) : <div className="mt-raw-lines">{NONE}</div>}
      </div>

      <div className="mt-concl">
        <div className="mt-cap">CONCLUSION</div>
        {conclusion}
      </div>
    </div>
  );
}
