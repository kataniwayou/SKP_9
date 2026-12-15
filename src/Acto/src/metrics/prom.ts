// Prometheus client of the Metrics overlay (spec §4.2-4.4). Reaches Prometheus
// through Acto's own nginx route /prom/. Any failed query rejects the whole poll.
import type { Readings } from './derive';

export class PromError extends Error {}

export interface Series { waiting: [number, number][]; handled: [number, number][] }

const QUEUE_WAIT_CAP = 300; // top bucket of the queue-wait histogram (spec §4.4)

export async function promReady(fetchFn: typeof fetch = (...a) => fetch(...a)): Promise<boolean> {
  try {
    return (await fetchFn('/prom/-/ready')).status === 200;
  } catch {
    return false;
  }
}

interface Sample { labels: Record<string, string>; value: number }

// Prometheus answers values as strings, including "NaN", "+Inf", "-Inf".
const num = (s: unknown): number =>
  s === '+Inf' || s === 'Inf' ? Infinity : s === '-Inf' ? -Infinity : Number(s);

async function getJson(url: string, signal: AbortSignal, fetchFn: typeof fetch): Promise<any> {
  let res: Response;
  try {
    res = await fetchFn(url, { signal });
  } catch (e) {
    if (signal.aborted) throw e;
    throw new PromError(`Prometheus unreachable: ${(e as Error).message}`);
  }
  if (res.status !== 200) throw new PromError(`Prometheus answered ${res.status}`);
  let body: any;
  try {
    body = await res.json();
  } catch {
    throw new PromError('Prometheus answered something that is not JSON');
  }
  if (body?.status !== 'success') throw new PromError(`Prometheus error: ${body?.error ?? 'unknown'}`);
  return body.data;
}

async function instant(query: string, signal: AbortSignal, fetchFn: typeof fetch): Promise<Sample[]> {
  const data = await getJson(`/prom/api/v1/query?query=${encodeURIComponent(query)}`, signal, fetchFn);
  return (data?.result ?? []).map((r: any) => ({ labels: r.metric ?? {}, value: num(r.value?.[1]) }));
}

async function range(query: string, end: number, signal: AbortSignal, fetchFn: typeof fetch): Promise<[number, number][]> {
  const url = `/prom/api/v1/query_range?query=${encodeURIComponent(query)}&start=${end - 900}&end=${end}&step=30`;
  const data = await getJson(url, signal, fetchFn);
  const values: [number, string][] = data?.result?.[0]?.values ?? [];
  return values.map(([t, v]) => [t, finite(num(v)) ?? 0]);
}

const finite = (n: number): number | null => (Number.isFinite(n) ? n : null);

const by = 'processorId';
const perCopy = 'processorId, service_instance_id';

export async function fetchReadings(
  ids: readonly string[], signal: AbortSignal, fetchFn: typeof fetch = (...a) => fetch(...a),
): Promise<Map<string, Readings>> {
  const out = new Map<string, Readings>();
  if (ids.length === 0) return out;
  const P = `processorId=~"${ids.join('|')}"`;
  const Q = `queue=~"${ids.map((i) => `processor-${i}`).join('|')}"`;
  const consumed = `pipeline_messages_consumed_total{${P}`;
  const produced = `pipeline_messages_produced_total{${P}`;
  const dur = (m: string) => `sum by (${by})(rate(pipeline_consumer_duration_seconds_${m}{${P}}[5m]))`;

  const queries = {
    waiting: `max by (queue)(last_over_time(pipeline_queue_depth{${Q}}[1m]))`,
    consumers: `max by (queue)(last_over_time(pipeline_queue_consumers{${Q}}[1m]))`,
    // low points only: bursts that drain between batches are not growth (burst-trend design)
    waitingTrend: `deriv(max by (queue)(min_over_time(pipeline_queue_depth{${Q}}[1m]))[5m:30s])`,
    // the last minute's slope of the raw depth: follows a fast drain the low-point trend lags behind (load test round 2)
    waitingFast: `deriv(max by (queue)(pipeline_queue_depth{${Q}})[1m:10s])`,
    // the whole queue moved up: the last minute's low point above the highest of 4-5 minutes ago (burst-trend design)
    waitingRise: `max by (queue)(min_over_time(pipeline_queue_depth{${Q}}[1m])) - max by (queue)(max_over_time(pipeline_queue_depth{${Q}}[1m] offset 4m))`,
    handled: `sum by (${by})(rate(${consumed}}[1m]))`,
    out: `sum by (${by})(rate(${produced},outcome="accepted"}[1m]))`,
    parked15: `sum by (${by})(increase(${consumed},disposition="parked"}[15m]))`,
    consumed15: `sum by (${by})(increase(${consumed}}[15m]))`,
    requeued15: `sum by (${by})(increase(${consumed},disposition="requeued"}[15m]))`,
    failed15: `sum by (${by})(increase(${produced},outcome!="accepted"}[15m]))`,
    sends15: `sum by (${by})(increase(${produced}}[15m]))`,
    deadLetter: `sum by (${by})(max by (${by}, queue)(last_over_time(pipeline_deadletter_depth{${P}}[5m])))`,
    workAvg: `${dur('sum')} / ${dur('count')}`,
    workP95: `histogram_quantile(0.95, sum by (${by}, le)(rate(pipeline_consumer_duration_seconds_bucket{${P}}[5m])))`,
    queueWaitP95: `histogram_quantile(0.95, sum by (${by}, le)(rate(pipeline_queue_wait_seconds_bucket{${P}}[5m])))`,
    memory: `pipeline_container_memory_bytes{${P}}`,
    memoryLimit: `pipeline_container_memory_limit_bytes{${P}}`,
    memoryTrend: `deriv(pipeline_container_memory_bytes{${P}}[15m])`,
    restarts15: `sum by (${by})(changes(pipeline_process_start_timestamp_seconds{${P}}[15m]))`,
    gate: `min by (${by})(last_over_time(pipeline_gate_open_ratio{${P}}[1m]))`,
    copies: `count by (${by})(count by (${perCopy})(pipeline_container_memory_bytes{${P}}))`,
  } as const;
  type Key = keyof typeof queries;

  const keys = Object.keys(queries) as Key[];
  const answers = await Promise.all(keys.map((k) => instant(queries[k], signal, fetchFn)));
  const got = Object.fromEntries(keys.map((k, i) => [k, answers[i]])) as Record<Key, Sample[]>;

  const idOf = (s: Sample): string | undefined => {
    const id = s.labels.queue !== undefined ? s.labels.queue.replace(/^processor-/, '') : s.labels.processorId;
    return id !== undefined && ids.includes(id) ? id : undefined;
  };
  const row = (id: string): Readings => {
    let r = out.get(id);
    if (!r) {
      r = {
        waiting: 0, consumers: 0, waitingTrend: 0, waitingRise: null, handled: 0, out: 0,
        parked15: 0, requeued15: 0, consumed15: 0, failed15: 0, sends15: 0, deadLetter: 0,
        workAvg: null, workP95: null, queueWaitP95: null,
        memory: null, memoryLimit: null, memoryTrend: 0,
        restarts15: 0, gateOpen: null, copies: 0,
      };
      out.set(id, r);
    }
    return r;
  };

  const numeric = ['waiting', 'consumers', 'waitingTrend', 'handled', 'out', 'parked15', 'requeued15',
    'consumed15', 'failed15', 'sends15', 'deadLetter', 'restarts15', 'copies'] as const;
  for (const k of numeric) {
    for (const s of got[k]) {
      const id = idOf(s);
      if (id) row(id)[k] = finite(s.value) ?? 0;
    }
  }
  for (const s of got.waitingFast) {
    const id = idOf(s);
    const v = finite(s.value);
    if (id && v !== null) row(id).waitingFast = v;
  }
  for (const k of ['workAvg', 'workP95', 'waitingRise'] as const) {
    for (const s of got[k]) {
      const id = idOf(s);
      if (id) row(id)[k] = finite(s.value);
    }
  }
  for (const s of got.queueWaitP95) {
    const id = idOf(s);
    if (!id) continue;
    // NaN is no data; +Inf or anything at the top bucket is "over 5m", kept as the cap.
    row(id).queueWaitP95 = Number.isNaN(s.value) ? null : Math.min(s.value, QUEUE_WAIT_CAP);
  }
  // Gate: the min over copies, so a ratio above 0 means every copy's gate is open.
  for (const s of got.gate) {
    const id = idOf(s);
    if (id) row(id).gateOpen = Number.isNaN(s.value) ? null : s.value > 0;
  }

  // Memory (§4.4): pick the copy with the highest memory / limit. Copies with no
  // usable limit rank after limited copies, by memory alone. The trend is that copy's.
  const copyKey = (s: Sample) => `${s.labels.processorId}\u0000${s.labels.service_instance_id}`;
  const limits = new Map(got.memoryLimit.map((s) => [copyKey(s), s.value]));
  const trends = new Map(got.memoryTrend.map((s) => [copyKey(s), s.value]));
  const best = new Map<string, { rank: [number, number]; mem: number; limit: number | null; trend: number }>();
  for (const s of got.memory) {
    const id = idOf(s);
    if (!id || !Number.isFinite(s.value)) continue;
    const lim = limits.get(copyKey(s));
    const limit = lim !== undefined && Number.isFinite(lim) && lim > 0 ? lim : null;
    const rank: [number, number] = limit !== null ? [1, s.value / limit] : [0, s.value];
    const cur = best.get(id);
    if (cur && (cur.rank[0] > rank[0] || (cur.rank[0] === rank[0] && cur.rank[1] >= rank[1]))) continue;
    best.set(id, { rank, mem: s.value, limit, trend: finite(trends.get(copyKey(s)) ?? NaN) ?? 0 });
  }
  for (const [id, b] of best) {
    const r = row(id);
    r.memory = b.mem;
    r.memoryLimit = b.limit;
    r.memoryTrend = b.trend;
  }
  return out;
}

export async function fetchSeries(
  id: string, signal: AbortSignal, fetchFn: typeof fetch = (...a) => fetch(...a),
): Promise<Series> {
  // one end for both ranges, so their points fall on the same timestamps
  const end = Math.floor(Date.now() / 1000);
  const [waiting, handled] = await Promise.all([
    range(`max(last_over_time(pipeline_queue_depth{queue="processor-${id}"}[1m]))`, end, signal, fetchFn),
    range(`sum(rate(pipeline_messages_consumed_total{processorId="${id}"}[1m]))`, end, signal, fetchFn),
  ]);
  return { waiting, handled };
}
