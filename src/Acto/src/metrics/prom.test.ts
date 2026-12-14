import { describe, expect, it, vi } from 'vitest';
import { fetchReadings, fetchSeries, promReady, PromError } from './prom';

type Row = { labels: Record<string, string>; value: string };
const ok = (rows: Row[]) =>
  new Response(JSON.stringify({
    status: 'success',
    data: { resultType: 'vector', result: rows.map((r) => ({ metric: r.labels, value: [1, r.value] })) },
  }), { status: 200 });

// Answers per PromQL text: the first matcher whose substring is in the query wins.
function fake(answers: [string, Row[]][], calls: string[] = []) {
  const fn = (async (input: RequestInfo | URL) => {
    const url = new URL(String(input), 'http://x');
    const q = url.searchParams.get('query') ?? '';
    calls.push(String(input));
    const hit = answers.find(([s]) => q.includes(s));
    return ok(hit ? hit[1] : []);
  }) as unknown as typeof fetch;
  return fn;
}
const sig = () => new AbortController().signal;
const p = (id: string, value: string): Row => ({ labels: { processorId: id }, value });
const q = (id: string, value: string): Row => ({ labels: { queue: `processor-${id}` }, value });

describe('fetchReadings', () => {
  it('sends one batch with an id alternation, queue ids for queue metrics', async () => {
    const calls: string[] = [];
    await fetchReadings(['a', 'b'], sig(), fake([], calls));
    const qs = calls.map((c) => decodeURIComponent(c));
    expect(qs.every((c) => c.startsWith('/prom/api/v1/query?query='))).toBe(true);
    expect(qs.some((c) => c.includes('processorId=~"a|b"'))).toBe(true);
    const depth = qs.filter((c) => c.includes('pipeline_queue_depth'));
    expect(depth.length).toBeGreaterThan(0);
    expect(depth.every((c) => c.includes('queue=~"processor-a|processor-b"'))).toBe(true);
    expect(new Set(qs).size).toBe(qs.length);
  });

  it('waiting trend is the slope of each minute\'s lowest depth, max over copies', async () => {
    const calls: string[] = [];
    await fetchReadings(['a'], sig(), fake([], calls));
    const qs = calls.map((c) => new URL(c, 'http://x').searchParams.get('query'));
    expect(qs).toContain('deriv(max by (queue)(min_over_time(pipeline_queue_depth{queue=~"processor-a"}[1m]))[5m:30s])');
  });

  it('waiting rise is the last minute\'s lowest depth minus the highest of 4-5 minutes ago, read per queue', async () => {
    const calls: string[] = [];
    const m = await fetchReadings(['a'], sig(), fake([
      ['max_over_time(pipeline_queue_depth', [q('a', '-3')]],
    ], calls));
    const qs = calls.map((c) => new URL(c, 'http://x').searchParams.get('query'));
    expect(qs).toContain('max by (queue)(min_over_time(pipeline_queue_depth{queue=~"processor-a"}[1m])) - max by (queue)(max_over_time(pipeline_queue_depth{queue=~"processor-a"}[1m] offset 4m))');
    expect(m.get('a')!.waitingRise).toBe(-3);
  });

  it('waiting rise is null, not 0, when Prometheus has no series for it (no history 4-5 minutes back)', async () => {
    const m = await fetchReadings(['a'], sig(), fake([['last_over_time(pipeline_queue_depth', [q('a', '41')]]]));
    expect(m.get('a')!.waitingRise).toBeNull();
  });

  it('empty id list resolves empty without fetching', async () => {
    const calls: string[] = [];
    expect((await fetchReadings([], sig(), fake([], calls))).size).toBe(0);
    expect(calls).toHaveLength(0);
  });

  it('takes max, not sum, for waiting (one row per queue)', async () => {
    const m = await fetchReadings(['a'], sig(), fake([
      ['last_over_time(pipeline_queue_depth', [q('a', '41')]],
    ]));
    expect(m.get('a')!.waiting).toBe(41);
  });

  it('absent when no series; present with defaults when any query has one', async () => {
    const m = await fetchReadings(['a', 'b'], sig(), fake([
      ['rate(pipeline_messages_consumed_total{processorId=~"a|b"}[1m])', [p('a', '2.5')]],
    ]));
    expect(m.has('b')).toBe(false);
    const a = m.get('a')!;
    expect(a.handled).toBe(2.5);
    expect(a.waiting).toBe(0);
    expect(a.workAvg).toBeNull();
    expect(a.memory).toBeNull();
    expect(a.gateOpen).toBeNull();
    expect(a.copies).toBe(0);
  });

  it('maps NaN to null for nullable fields and 0 otherwise', async () => {
    const m = await fetchReadings(['a'], sig(), fake([
      ['pipeline_consumer_duration_seconds_sum', [p('a', 'NaN')]],
      ['pipeline_queue_depth', [q('a', 'NaN')]],
    ]));
    expect(m.get('a')!.workAvg).toBeNull();
    expect(m.get('a')!.waiting).toBe(0);
  });

  it('caps queue wait p95 at 300 for +Inf and >= 300', async () => {
    const inf = await fetchReadings(['a'], sig(), fake([['pipeline_queue_wait_seconds_bucket', [p('a', '+Inf')]]]));
    expect(inf.get('a')!.queueWaitP95).toBe(300);
    const big = await fetchReadings(['a'], sig(), fake([['pipeline_queue_wait_seconds_bucket', [p('a', '412')]]]));
    expect(big.get('a')!.queueWaitP95).toBe(300);
    const small = await fetchReadings(['a'], sig(), fake([['pipeline_queue_wait_seconds_bucket', [p('a', '0.2')]]]));
    expect(small.get('a')!.queueWaitP95).toBe(0.2);
  });

  it('gate is open when the min ratio is above 0', async () => {
    const open = await fetchReadings(['a'], sig(), fake([['pipeline_gate_open_ratio', [p('a', '1')]]]));
    expect(open.get('a')!.gateOpen).toBe(true);
    const shut = await fetchReadings(['a'], sig(), fake([['pipeline_gate_open_ratio', [p('a', '0')]]]));
    expect(shut.get('a')!.gateOpen).toBe(false);
  });

  it('memory is the copy with the highest memory / limit, trend from that copy', async () => {
    const c = (id: string, v: string): Row => ({ labels: { processorId: 'a', service_instance_id: id }, value: v });
    const m = await fetchReadings(['a'], sig(), fake([
      ['deriv(pipeline_container_memory_bytes', [c('x', '10'), c('y', '30')]],
      ['pipeline_container_memory_limit_bytes', [c('x', '100'), c('y', '100')]],
      ['pipeline_container_memory_bytes', [c('x', '90'), c('y', '50')]],
    ]));
    const a = m.get('a')!;
    expect(a.memory).toBe(90);
    expect(a.memoryLimit).toBe(100);
    expect(a.memoryTrend).toBe(10);
  });

  it('rejects the whole poll on a non-200', async () => {
    const fn = (async () => new Response('nope', { status: 502 })) as unknown as typeof fetch;
    await expect(fetchReadings(['a'], sig(), fn)).rejects.toBeInstanceOf(PromError);
  });

  it('rejects on status:"error" in the body', async () => {
    const fn = (async () => new Response(JSON.stringify({ status: 'error', error: 'bad' }), { status: 200 })) as unknown as typeof fetch;
    await expect(fetchReadings(['a'], sig(), fn)).rejects.toBeInstanceOf(PromError);
  });

  it('rejects when one of many queries fails', async () => {
    let n = 0;
    const fn = (async () => (++n === 3 ? new Response('x', { status: 500 }) : ok([]))) as unknown as typeof fetch;
    await expect(fetchReadings(['a'], sig(), fn)).rejects.toBeInstanceOf(PromError);
  });
});

describe('promReady', () => {
  it('true on 200', async () => {
    const calls: string[] = [];
    const fn = (async (u: RequestInfo | URL) => { calls.push(String(u)); return new Response('', { status: 200 }); }) as unknown as typeof fetch;
    expect(await promReady(fn)).toBe(true);
    expect(calls[0]).toBe('/prom/-/ready');
  });
  it('false on 503 and on a network error', async () => {
    expect(await promReady((async () => new Response('', { status: 503 })) as unknown as typeof fetch)).toBe(false);
    expect(await promReady((async () => { throw new TypeError('net'); }) as unknown as typeof fetch)).toBe(false);
  });
});

describe('fetchSeries', () => {
  it('asks query_range with step=30 over the last 900 s', async () => {
    const calls: string[] = [];
    const fn = (async (u: RequestInfo | URL) => {
      calls.push(String(u));
      return new Response(JSON.stringify({ status: 'success', data: { resultType: 'matrix', result: [{ metric: {}, values: [[100, '3'], [130, 'NaN']] }] } }), { status: 200 });
    }) as unknown as typeof fetch;
    const s = await fetchSeries('a', sig(), fn);
    expect(calls).toHaveLength(2);
    for (const c of calls) {
      const u = new URL(c, 'http://x');
      expect(u.pathname).toBe('/prom/api/v1/query_range');
      expect(u.searchParams.get('step')).toBe('30');
      expect(Number(u.searchParams.get('end')) - Number(u.searchParams.get('start'))).toBe(900);
    }
    expect(s.waiting[0]).toEqual([100, 3]);
    expect(s.waiting[1]).toEqual([130, 0]);
  });
  it('both ranges share one end, even when the clock moves between them', async () => {
    const calls: string[] = [];
    const fn = (async (u: RequestInfo | URL) => {
      calls.push(String(u));
      return new Response(JSON.stringify({ status: 'success', data: { resultType: 'matrix', result: [] } }), { status: 200 });
    }) as unknown as typeof fetch;
    let t = 1_000_000_000_000;
    const now = vi.spyOn(Date, 'now').mockImplementation(() => (t += 7_000));
    try { await fetchSeries('a', sig(), fn); } finally { now.mockRestore(); }
    const ends = calls.map((c) => new URL(c, 'http://x').searchParams.get('end'));
    expect(ends).toHaveLength(2);
    expect(ends[0]).toBe(ends[1]);
  });
  it('rejects with PromError on failure', async () => {
    const fn = (async () => new Response('', { status: 500 })) as unknown as typeof fetch;
    await expect(fetchSeries('a', sig(), fn)).rejects.toBeInstanceOf(PromError);
  });
});
