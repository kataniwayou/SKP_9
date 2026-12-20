import { act, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { App } from '../App';
import { workflowDto } from '../api/fixtures';
import type { Readings } from '../metrics/derive';
import { boardApi } from '../board/testApi';
import { liveStub } from '../test/liveStub';
import { memoryStorage } from '../test/memoryStorage';

const fetchR = vi.fn();
const ready = vi.fn();
vi.mock('../metrics/prom', async (orig) => ({
  ...(await orig<typeof import('../metrics/prom')>()),
  promReady: () => ready(),
  fetchReadings: (...a: unknown[]) => fetchR(...a),
  fetchSeries: () => new Promise(() => {}),
}));

const R = { waiting: 41, waitingTrend: 0.5, waitingRise: 1, handled: 9.8 } as Readings;
beforeEach(() => {
  ready.mockReset().mockResolvedValue(true);
  fetchR.mockReset().mockImplementation(async (ids: string[]) => new Map(ids.map((i) => [i, R])));
});

const at = (x: number, y: number) => ({ boardX: x, boardY: y }) as object;
// daily's entry arrow has a cron, so a running daily reaches fetch and expand (processor p1)
const api = () => boardApi({
  workflows: [
    workflowDto({ id: 'daily', name: 'daily', entryStepIds: ['fetch'], entryCrons: { fetch: '0 * * * * *' }, cacheIds: ['c1'], assignmentIds: ['a-daily-fetch'], ...at(0, 0) }),
    workflowDto({ id: 'hourly', name: 'hourly', entryStepIds: ['fetch'], assignmentIds: ['a-hourly-fetch'], ...at(0, 200) }),
  ],
});
const storage = (metrics: boolean, sticky?: string[]) => memoryStorage({
  'acto.view': JSON.stringify({ x: 0, y: 0, zoom: 1, selection: null }),
  'acto.layers': JSON.stringify({ metrics, intervalS: 15 }),
  ...(sticky ? { 'acto.sticky': JSON.stringify(sticky) } : {}),
});
const bar = () => screen.queryByRole('group', { name: 'Sticky metrics' });

async function start(store: Storage) {
  const live = liveStub();
  render(<App api={api()} live={live} storage={store} session={memoryStorage()} />);
  await screen.findByText('Board loaded: 2 workflows');
  act(() => live.known(['daily']));
  return live;
}

describe('App with sticky metrics [user, 2026-12-17]', () => {
  it('the Metrics tab tick puts the processor on the top bar, remembered; unticking takes it off', async () => {
    const st = storage(true);
    await start(st);
    expect(bar()).toBeNull();
    fireEvent.click(screen.getByText('expand', { selector: '.sn' }));
    fireEvent.click(screen.getByRole('tab', { name: 'Processor' }));
    fireEvent.click(await screen.findByRole('tab', { name: 'Metrics' }));
    fireEvent.click(screen.getByRole('checkbox', { name: 'Sticky on the top bar' }));
    await waitFor(() => expect(bar()).not.toBeNull());
    expect(st.getItem('acto.sticky')).toBe('["p1"]');
    await waitFor(() => expect(bar()).toHaveTextContent('41 ↑'));
    expect(bar()!.closest('.topbar')).not.toBeNull();
    fireEvent.click(screen.getByRole('checkbox', { name: 'Sticky on the top bar' }));
    await waitFor(() => expect(bar()).toBeNull());
    expect(st.getItem('acto.sticky')).toBe('[]');
  });

  it('a click on an entry opens Processor › Metrics of the processor, with no step card picked', async () => {
    await start(storage(true, ['p1']));
    await waitFor(() => expect(bar()).toHaveTextContent('41 ↑'));
    fireEvent.click(bar()!.querySelector('button.sk') as HTMLElement);
    await waitFor(() => expect(screen.getByRole('tab', { name: 'Processor' })).toHaveAttribute('aria-selected', 'true'));
    expect(screen.getByRole('tab', { name: 'Metrics' })).toHaveAttribute('aria-selected', 'true');
    expect(screen.getByRole('tabpanel', { name: 'Metrics' })).toBeInTheDocument();
    expect(screen.queryByRole('tab', { name: 'Step' }), 'the processor alone, no step').toBeNull();
    expect(document.querySelector('.react-flow__node.selected, .node.sel'), 'no card lights up').toBeNull();
  });

  it('Metrics unticked: no box, though processors are sticky', async () => {
    await start(storage(false, ['p1']));
    await act(async () => {});
    expect(bar()).toBeNull();
  });
});
