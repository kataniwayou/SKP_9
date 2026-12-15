// An oracle for the Metrics overlay, independent of the app's own client (src/metrics/prom.ts): Prometheus asked directly
// (the port-forward from tools/dev-up-after-restart.ps1), with the spec's §4.4 queries for one processor, written out
// again here so a mistake in the app's batched queries can't hide in the check.

export const PROM = process.env.SKP_PROM ?? 'http://localhost:19090';

export interface Sample { labels: Record<string, string>; value: number }

/** An instant query evaluated at `t` (seconds since the epoch, fractional allowed). */
export async function promAt(query: string, t: number): Promise<Sample[]> {
  const r = await fetch(`${PROM}/api/v1/query?query=${encodeURIComponent(query)}&time=${t.toFixed(3)}`);
  const body = (await r.json().catch(() => null)) as { status?: string; error?: string; data?: { result?: { metric?: Record<string, string>; value?: [number, string] }[] } } | null;
  if (!r.ok || body?.status !== 'success') throw new Error(`Prometheus ${r.status} for ${query}: ${body?.error ?? 'no body'}`);
  return (body.data?.result ?? []).map((s) => ({ labels: s.metric ?? {}, value: Number(s.value?.[1]) }));
}

/** The first sample's value; an empty answer (or NaN) reads as 0. */
const one = async (query: string, t: number) => { const v = (await promAt(query, t))[0]?.value; return v === undefined || Number.isNaN(v) ? 0 : v; };

export interface Oracle { waiting: number; consumers: number; trend: number; fast: number; rise: number | null; handled: number; out: number; copies: number }

export async function oracle(pid: string, t: number): Promise<Oracle> {
  const q = `queue="processor-${pid}"`, P = `processorId="${pid}"`;
  const [waiting, consumers, trend, fast, rise, handled, out, copies] = await Promise.all([
    one(`max(last_over_time(pipeline_queue_depth{${q}}[1m]))`, t),
    one(`max(last_over_time(pipeline_queue_consumers{${q}}[1m]))`, t),
    // burst-trend design: the slope of each minute's low point, and the last minute's low minus the highest of 4-5 min ago
    one(`deriv(max(min_over_time(pipeline_queue_depth{${q}}[1m]))[5m:30s])`, t),
    // the last minute's slope of the raw depth: follows a fast drain (load test round 2)
    one(`deriv(max(pipeline_queue_depth{${q}})[1m:10s])`, t),
    // no series (no history 4-5 min back) is null, not 0: the app then lets the trend alone decide
    promAt(`max(min_over_time(pipeline_queue_depth{${q}}[1m])) - max(max_over_time(pipeline_queue_depth{${q}}[1m] offset 4m))`, t)
      .then((s) => (s[0] === undefined || Number.isNaN(s[0].value) ? null : s[0].value)),
    one(`sum(rate(pipeline_messages_consumed_total{${P}}[1m]))`, t),
    one(`sum(rate(pipeline_messages_produced_total{${P},outcome="accepted"}[1m]))`, t),
    one(`count(count by (service_instance_id)(pipeline_container_memory_bytes{${P}}))`, t),
  ]);
  return { waiting, consumers, trend, fast, rise, handled, out, copies };
}
