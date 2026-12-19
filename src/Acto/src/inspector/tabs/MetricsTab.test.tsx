import { act, fireEvent, render, screen, within } from '@testing-library/react';
import { describe, expect, it, vi } from 'vitest';
import type { Readings } from '../../metrics/derive';
import type { Series } from '../../metrics/prom';
import type { ProcessorMetrics } from '../../metrics/useMetrics';
import { board } from '../../design/boardFixtures';
import { createBoardStore } from '../../design/boardStore';
import { createGhostStore } from '../../design/ghosts';
import { LiveStoreProvider } from '../../live/LiveContext';
import { createOutputStore } from '../../output/outputStore';
import { liveStub } from '../../test/liveStub';
import { InspectorPanel, type InspectorMetrics } from '../InspectorPanel';
import { MetricsTab, waitSeries } from './MetricsTab';
import { childNames, childTab, topTab } from './testBoard';

const Mi = 1024 * 1024;
const R = (over: Partial<Readings> = {}): Readings => ({
  waiting: 0, consumers: 3, waitingTrend: 0, waitingRise: 1, handled: 12.4, out: 12.4,
  parked15: 0, requeued15: 0, consumed15: 11160, failed15: 0, sends15: 11160, deadLetter: 0,
  workAvg: 0.044, workP95: 0.061, queueWaitP95: 0.024, memory: 223 * Mi + 4096, memoryLimit: 384 * Mi, memoryTrend: 0,
  restarts15: 0, gateOpen: true, copies: 3, ...over,
});
/** 1,000 waiting at 0.1/s, arriving 0.2/s, one copy busy 100%: emptiesNever, keepingUp and busy. */
const BEHIND = R({ waiting: 1000, handled: 0.1, waitingTrend: 0.1, consumers: 1, workAvg: 10, copies: 1, out: 0.1 });
const AT = new Date(2026, 11, 14, 12, 4, 25).getTime();
const SINCE = new Date(2026, 11, 14, 12, 4, 10).getTime();
const pm = (readings: Readings | null, state: ProcessorMetrics['state'] = 'live', at = AT): ProcessorMetrics =>
  ({ state, readings, at, staleSince: state === 'stale' ? SINCE : null });

const noSeries = () => new Promise<Series>(() => {});

function tab(metrics: ProcessorMetrics, o: { rank?: { text: string; worst: boolean } | null; series?: (id: string, s: AbortSignal) => Promise<Series> } = {}) {
  return (
    <MetricsTab processorId="p1" processorName="archive-expander" version="1.0.0" metrics={metrics} intervalS={15}
      usage={[{ workflow: 'split-chain', steps: 2 }]} rank={o.rank === undefined ? { text: 'Slowest of 3 steps in split-chain', worst: true } : o.rank}
      conclusion={<p>the model says</p>} series={o.series ?? noSeries} />
  );
}
const rowLabels = (c: HTMLElement) => [...c.querySelectorAll('.mt-row .mt-label')].map((e) => e.textContent);
const rowOf = (name: string) => screen.getByText(name, { selector: '.mt-label' }).closest('.mt-row, .mt-big') as HTMLElement;

describe('MetricsTab (spec §6.2)', () => {
  it('header: name and version, live time, interval, copies and usage, rank', () => {
    render(tab(pm(R())));
    expect(screen.getByText('archive-expander 1.0.0')).toBeTruthy();
    expect(screen.getByText('METRICS · LIVE 12:04:25 · EVERY 15S · LAST 15 MIN')).toBeTruthy();
    expect(screen.getByText('3 copies running · used by 2 steps in split-chain')).toBeTruthy();
    expect(screen.getByText('Slowest of 3 steps in split-chain')).toBeTruthy();
    expect(screen.getByText('CONCLUSION')).toBeTruthy();
    expect(screen.getByText('the model says')).toBeTruthy();
  });
  it('one copy reads singular', () => {
    render(tab(pm(R({ copies: 1 }))));
    expect(screen.getByText('1 copy running · used by 2 steps in split-chain')).toBeTruthy();
  });
  it('the rank line is red only when slowest and a problem shows', () => {
    const { unmount } = render(tab(pm(BEHIND)));
    expect(screen.getByText('Slowest of 3 steps in split-chain').className).toContain('tone-red');
    unmount();
    render(tab(pm(R())));
    expect(screen.getByText('Slowest of 3 steps in split-chain').className).not.toContain('tone-red');
  });
  it('large rows: wait for a new message and backlog empties in', () => {
    render(tab(pm(BEHIND)));
    const wait = rowOf('Wait for a new message');
    expect(within(wait).getByText('≈ 2h 47m')).toBeTruthy(); // 10,000s rounded up [user, 2026-12-14]
    expect(within(wait).getByText('1,000 waiting ÷ 0.1/s')).toBeTruthy();
    expect(within(wait).queryByLabelText('problem')).toBeNull();
    expect(within(wait).getByText('≈ 2h 47m').className).not.toMatch(/tone-(red|green)/);
    const backlog = rowOf('Backlog empties in');
    expect(within(backlog).getByText('never').className).toContain('tone-red');
    expect(within(backlog).getByText('growing 6/min · arriving faster than handled')).toBeTruthy();
    expect(within(backlog).getByLabelText('problem')).toBeTruthy();
  });
  it('a standing queue that is not rising: steady, not shrinking, green, no problem (burst-trend design)', () => {
    render(tab(pm(R({ waiting: 20, handled: 19, waitingTrend: 0.05, waitingRise: -3 }))));
    const backlog = rowOf('Backlog empties in');
    expect(within(backlog).getByText('steady').className).toContain('tone-green');
    expect(within(backlog).getByText('not shrinking')).toBeTruthy();
    expect(within(backlog).queryByLabelText('problem')).toBeNull();
    // no ↑ beside 'steady': the arrow follows growing, as the chip's
    expect(screen.getByText(/^waiting 20 · consumers/)).toBeTruthy();
  });
  it('the raw waiting line: ↑ when growing, ↓ when shrinking', () => {
    const { unmount } = render(tab(pm(R({ waiting: 20, handled: 19, waitingTrend: 0.05, waitingRise: 2 }))));
    expect(screen.getByText(/^waiting 20 ↑ · consumers/)).toBeTruthy();
    unmount();
    render(tab(pm(R({ waiting: 20, handled: 19, waitingTrend: -0.05, waitingRise: 2 }))));
    expect(screen.getByText(/^waiting 20 ↓ · consumers/)).toBeTruthy();
  });
  it('nothing waiting: ≈ 0s and empty', () => {
    render(tab(pm(R())));
    expect(within(rowOf('Wait for a new message')).getByText('≈ 0s')).toBeTruthy();
    expect(within(rowOf('Backlog empties in')).getByText('empty')).toBeTruthy();
  });
  it('problem rows first, each with a problem mark; the others keep their order', () => {
    const { container, unmount } = render(tab(pm(BEHIND)));
    expect(rowLabels(container)).toEqual(['Keeping up', 'Busy', 'Parked', 'Failed sends', 'Memory', 'Restarts', 'Gate']);
    expect(within(rowOf('Keeping up')).getByLabelText('problem')).toBeTruthy();
    expect(within(rowOf('Busy')).getByLabelText('problem')).toBeTruthy();
    expect(within(rowOf('Parked')).queryByLabelText('problem')).toBeNull();
    expect(screen.getAllByLabelText('problem')).toHaveLength(3);
    unmount();
    const r = render(tab(pm(R({ restarts15: 2, gateOpen: false }))));
    expect(rowLabels(r.container)).toEqual(['Restarts', 'Gate', 'Keeping up', 'Busy', 'Parked', 'Failed sends', 'Memory']);
    expect(within(rowOf('Restarts')).getByText('2×')).toBeTruthy();
    expect(within(rowOf('Gate')).getByText('shut').className).toContain('tone-red');
  });
  it('values are exact', () => {
    render(tab(pm(R({ parked15: 7, consumed15: 8820, queueWaitP95: 300 }))));
    expect(within(rowOf('Parked')).getByText('7 of 8,820 · 0.08%')).toBeTruthy();
    expect(within(rowOf('Memory')).getByText('58% · steady')).toBeTruthy();
    expect(within(rowOf('Memory')).getByText('largest of 3 copies · 223 / 384 Mi')).toBeTruthy();
    expect(within(rowOf('Failed sends')).getByText('0 of 11,160 · 0%').className).toContain('tone-green');
    expect(screen.getByText(/queue wait p95 over 5m/)).toBeTruthy();
  });
  it('memory growing: full in, a problem', () => {
    render(tab(pm(R({ memory: 300 * Mi, memoryLimit: 400 * Mi, memoryTrend: Mi }))));
    expect(within(rowOf('Memory')).getByText('75% · full in ~1m')).toBeTruthy();
    expect(within(rowOf('Memory')).getByLabelText('problem')).toBeTruthy();
  });
  it('stale: STALE SINCE, no problem marks, values grey', () => {
    render(tab(pm(BEHIND, 'stale')));
    expect(screen.getByText('METRICS · STALE SINCE 12:04:10 · EVERY 15S · LAST 15 MIN')).toBeTruthy();
    expect(screen.queryAllByLabelText('problem')).toHaveLength(0);
    expect(within(rowOf('Backlog empties in')).getByText('never').className).toContain('tone-grey');
    expect(within(rowOf('Keeping up')).getByText('50%').className).toContain('tone-grey');
    expect(screen.getByText('Slowest of 3 steps in split-chain').className).not.toContain('tone-red');
    expect(document.querySelector('.tone-red')).toBeNull();
  });
  it('no data: – everywhere, no reading, no rank line', () => {
    render(tab(pm(null, 'nodata'), { rank: null }));
    expect(screen.getByText('METRICS · – · EVERY 15S · LAST 15 MIN')).toBeTruthy();
    expect(screen.queryByText(/LIVE/)).toBeNull();
    expect(screen.getAllByText('no reading for this processor')).toHaveLength(2);
    for (const name of ['Wait for a new message', 'Backlog empties in', 'Keeping up', 'Busy', 'Parked', 'Failed sends', 'Memory', 'Restarts', 'Gate']) {
      expect(within(rowOf(name)).getByText('–')).toBeTruthy();
    }
    expect(screen.queryByText(/slowest/i)).toBeNull();
    expect(screen.queryAllByLabelText('problem')).toHaveLength(0);
    expect(document.querySelector('svg.mt-spark')).toBeNull();
  });
});

describe('MetricsTab sparklines', () => {
  const S: Series = { waiting: [[0, 10], [30, 20], [60, 40]], handled: [[0, 1], [30, 1], [60, 2]] };
  it('fetched while live, again with each new reading; kept and not fetched while stale', async () => {
    const series = vi.fn((_id: string, _s: AbortSignal) => Promise.resolve(S));
    const { rerender } = render(tab(pm(BEHIND), { series }));
    await act(async () => {});
    expect(series).toHaveBeenCalledTimes(1);
    expect(series.mock.calls[0]![0]).toBe('p1');
    expect(document.querySelectorAll('svg.mt-spark polyline')).toHaveLength(2);
    rerender(tab(pm(BEHIND, 'live', AT + 15000), { series }));
    await act(async () => {});
    expect(series).toHaveBeenCalledTimes(2);
    rerender(tab(pm(BEHIND, 'stale', AT + 15000), { series }));
    await act(async () => {});
    expect(series).toHaveBeenCalledTimes(2);
    expect(document.querySelectorAll('svg.mt-spark polyline')).toHaveLength(2);
  });
  it('the wait sparkline pairs waiting and handled by timestamp, not by index', () => {
    // handled has no point at 0 (rate[1m] is empty in the first minute after a Start) and one at 90 that waiting lacks
    const s: Series = { waiting: [[0, 10], [30, 10], [60, 10], [120, 0]], handled: [[30, 5], [60, 2], [90, 4], [120, 3]] };
    expect(waitSeries(s)).toEqual([Infinity, 2, 5, 0]);
  });
  it('a failed fetch leaves the sparklines empty and the tab live', async () => {
    render(tab(pm(BEHIND), { series: () => Promise.reject(new Error('down')) }));
    await act(async () => {});
    expect(document.querySelector('svg.mt-spark polyline')).toBeNull();
    expect(screen.getByText(/LIVE 12:04:25/)).toBeTruthy();
  });
});

describe('Metrics under Processor in the Inspector (spec §6.1)', () => {
  function inspector(metrics: InspectorMetrics | null) {
    const store = createBoardStore(createOutputStore(null, () => '00:00:00'), null);
    store.load(board());
    const ghosts = createGhostStore(store);
    const sel = { workflows: [], picks: [{ kind: 'step' as const, id: 'fetch' }] };
    const ui = (m: InspectorMetrics | null) => (
      <LiveStoreProvider value={liveStub()}>
        <InspectorPanel store={store} ghosts={ghosts} selection={sel} metrics={m} />
      </LiveStoreProvider>
    );
    const r = render(ui(metrics));
    return { rerender: (m: InspectorMetrics | null) => r.rerender(ui(m)) };
  }
  const on = (steps: [string, string][]): InspectorMetrics => ({
    state: { available: true, byProcessor: new Map([['p1', pm(BEHIND)]]) },
    steps: new Map(steps),
    workflows: [{ id: 'daily', name: 'daily', steps: [{ processorId: 'p1' }, { processorId: 'p2' }] }],
    intervalS: 15,
    series: noSeries,
  });
  it('shows with the overlay on and a chip on the processor, and goes away with it', () => {
    const ui = inspector(on([['fetch', 'p1']]));
    fireEvent.click(topTab('Processor'));
    expect(childNames('Processor')).toEqual(['Metrics']);
    fireEvent.click(childTab('Processor', 'Metrics'));
    expect(screen.getByText('proc 1.0.0')).toBeTruthy();
    expect(screen.getByText('1 copy running · used by 1 step in daily')).toBeTruthy();
    ui.rerender(null);
    expect(childNames('Processor')).toEqual([]);
    expect(screen.queryByText(/^METRICS · /)).toBeNull();
  });
  it('the tick puts the processor on the top bar and takes it off [user, 2026-12-17]', () => {
    const set = vi.fn();
    const m = on([['fetch', 'p1']]);
    const ui = inspector({ ...m, sticky: { ids: [], set } });
    fireEvent.click(topTab('Processor'));
    fireEvent.click(childTab('Processor', 'Metrics'));
    const tick = screen.getByRole('checkbox', { name: 'Sticky on the top bar' });
    expect(tick).not.toBeChecked();
    fireEvent.click(tick);
    expect(set).toHaveBeenLastCalledWith('p1', true);
    ui.rerender({ ...m, sticky: { ids: ['p1'], set } });
    expect(screen.getByRole('checkbox', { name: 'Sticky on the top bar' })).toBeChecked();
    fireEvent.click(screen.getByRole('checkbox', { name: 'Sticky on the top bar' }));
    expect(set).toHaveBeenLastCalledWith('p1', false);
  });
  it('no sticky support given: no tick', () => {
    inspector(on([['fetch', 'p1']]));
    fireEvent.click(topTab('Processor'));
    fireEvent.click(childTab('Processor', 'Metrics'));
    expect(screen.queryByRole('checkbox', { name: 'Sticky on the top bar' })).toBeNull();
  });
  it('before the first poll answers: no data, no live time', () => {
    const m = on([['fetch', 'p1']]);
    inspector({ ...m, state: { available: true, byProcessor: new Map() } });
    fireEvent.click(topTab('Processor'));
    fireEvent.click(childTab('Processor', 'Metrics'));
    expect(screen.getByText('METRICS · – · EVERY 15S · LAST 15 MIN')).toBeTruthy();
    expect(screen.getAllByText('no reading for this processor')).toHaveLength(2);
  });
  it('no chip on the processor: no Metrics tab', () => {
    inspector(on([['fetch', 'p9']]));
    fireEvent.click(topTab('Processor'));
    expect(childNames('Processor')).toEqual([]);
  });
});
