import { act, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { App } from '../../App';
import { workflowDto } from '../../api/fixtures';
import type { Readings } from '../../metrics/derive';
import { liveStub } from '../../test/liveStub';
import { memoryStorage } from '../../test/memoryStorage';
import { boardApi } from '../testApi';

const fetchR = vi.fn();
const ready = vi.fn();
vi.mock('../../metrics/prom', async (orig) => ({
  ...(await orig<typeof import('../../metrics/prom')>()),
  promReady: () => ready(),
  fetchReadings: (...a: unknown[]) => fetchR(...a),
}));

const R = { waiting: 41, waitingTrend: 0.5, waitingRise: 1, handled: 9.8 } as Readings;
beforeEach(() => {
  ready.mockReset().mockResolvedValue(true);
  fetchR.mockReset().mockImplementation(async (ids: string[]) => new Map(ids.map((i) => [i, R])));
});

const at = (x: number, y: number) => ({ boardX: x, boardY: y }) as object;
// daily's entry arrow has a cron, so a running daily reaches fetch-orders and expand; lonely stays out
const api = () => boardApi({
  workflows: [
    workflowDto({ id: 'daily', name: 'daily', entryStepIds: ['fetch'], entryCrons: { fetch: '0 * * * * *' }, cacheIds: ['c1'], assignmentIds: ['a-daily-fetch'], ...at(0, 0) }),
    workflowDto({ id: 'hourly', name: 'hourly', entryStepIds: ['fetch'], assignmentIds: ['a-hourly-fetch'], ...at(0, 200) }),
  ],
});
const storage = (metrics: boolean) => memoryStorage({
  'acto.view': JSON.stringify({ x: 0, y: 0, zoom: 1, selection: null }),
  'acto.layers': JSON.stringify({ metrics, intervalS: 15 }),
});
const chipOf = (stepId: string) => document.querySelector(`.entrance-chip[data-step="${stepId}"]`);

async function start(metrics: boolean, store: Storage = storage(metrics)) {
  const live = liveStub();
  render(<App api={api()} live={live} storage={store} session={memoryStorage()} />);
  await screen.findByText('Board loaded: 2 workflows');
  act(() => live.known(['daily']));
  return live;
}

describe('App with the Metrics overlay', () => {
  it('on: running saved steps get chips, and the board poll asks for their processors', async () => {
    await start(true);
    await waitFor(() => expect(chipOf('fetch')).not.toBeNull());
    expect(chipOf('expand')).not.toBeNull();
    expect(chipOf('lonely')).toBeNull();
    await waitFor(() => expect(chipOf('fetch')).toHaveTextContent('41 ↑'));
    expect(fetchR).toHaveBeenLastCalledWith(['p1'], expect.anything(), undefined);
  });

  it('stopping the workflow takes the chips away', async () => {
    const live = await start(true);
    await waitFor(() => expect(chipOf('fetch')).not.toBeNull());
    act(() => live.known([]));
    await waitFor(() => expect(document.querySelectorAll('.entrance-chip')).toHaveLength(0));
  });

  it('design actions still work with Metrics on: a step is picked and its toolbar shows', async () => {
    await start(true);
    await waitFor(() => expect(chipOf('expand')).not.toBeNull());
    fireEvent.click(screen.getByText('expand', { selector: '.sn' }));
    await waitFor(() => expect(within(document.querySelector('.toolbar') as HTMLElement).getByRole('button', { name: 'Delete' })).toBeInTheDocument());
    fireEvent.click(screen.getByRole('tab', { name: 'Processor' }));
    expect(screen.getByRole('tab', { name: 'Metrics' })).toBeInTheDocument();
  });

  it('clicking a chip picks its step and opens Processor › Metrics (burst-trend design, chip link)', async () => {
    await start(true);
    await waitFor(() => expect(chipOf('expand')).not.toBeNull());
    fireEvent.click(chipOf('expand') as HTMLElement);
    await waitFor(() => expect(screen.getByRole('tab', { name: 'Processor' })).toHaveAttribute('aria-selected', 'true'));
    expect(screen.getByRole('tab', { name: 'Metrics' })).toHaveAttribute('aria-selected', 'true');
    expect(document.querySelector('.react-flow__node.selected')?.textContent).toContain('expand');
  });

  it('off: no chips and no query', async () => {
    await start(false);
    await screen.findByText('expand', { selector: '.sn' });
    await act(async () => { await new Promise((r) => setTimeout(r, 20)); });
    expect(document.querySelectorAll('.entrance-chip')).toHaveLength(0);
    expect(fetchR).not.toHaveBeenCalled();
  });

  it('stored on but Prometheus not ready: Metrics is off in effect (no chips, no query, Layers · 0), and the tick can clear it', async () => {
    ready.mockResolvedValue(false);
    const store = storage(true);
    await start(true, store);
    await screen.findByText('expand', { selector: '.sn' });
    await act(async () => { await new Promise((r) => setTimeout(r, 20)); });
    expect(ready).toHaveBeenCalled();
    expect(document.querySelectorAll('.entrance-chip')).toHaveLength(0);
    expect(fetchR).not.toHaveBeenCalled();
    const layers = screen.getByRole('button', { name: /^Layers/ });
    expect(layers).toHaveAccessibleName('Layers');
    expect(layers.querySelector('.n')).toBeNull();
    // a selected running step shows no Metrics tab
    fireEvent.click(screen.getByText('expand', { selector: '.sn' }));
    await waitFor(() => expect(within(document.querySelector('.toolbar') as HTMLElement).getByRole('button', { name: 'Delete' })).toBeInTheDocument());
    fireEvent.click(screen.getByRole('tab', { name: 'Processor' }));
    expect(screen.queryByRole('tab', { name: 'Metrics' })).toBeNull();
    // the stored "on" can be cleared, and then the tick is disabled
    fireEvent.click(layers);
    const tick = screen.getByRole('checkbox', { name: 'Metrics' });
    expect(tick).toBeChecked();
    expect(tick).toBeEnabled();
    fireEvent.click(tick);
    expect(JSON.parse(store.getItem('acto.layers')!)).toEqual({ metrics: false, intervalS: 15 });
    expect(screen.getByRole('checkbox', { name: 'Metrics' })).toBeDisabled();
  });
});
