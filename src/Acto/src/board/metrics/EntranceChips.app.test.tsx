import { act, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { App } from '../../App';
import { workflowDto } from '../../api/fixtures';
import type { Readings } from '../../metrics/derive';
import { liveStub } from '../../test/liveStub';
import { memoryStorage } from '../../test/memoryStorage';
import { boardApi } from '../testApi';

const fetchR = vi.fn();
vi.mock('../../metrics/prom', async (orig) => ({
  ...(await orig<typeof import('../../metrics/prom')>()),
  promReady: async () => true,
  fetchReadings: (...a: unknown[]) => fetchR(...a),
}));

const R = { waiting: 41, waitingTrend: 0.5, handled: 9.8 } as Readings;
beforeEach(() => {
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

async function start(metrics: boolean) {
  const live = liveStub();
  render(<App api={api()} live={live} storage={storage(metrics)} session={memoryStorage()} />);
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
  });

  it('off: no chips and no query', async () => {
    await start(false);
    await screen.findByText('expand', { selector: '.sn' });
    await act(async () => { await new Promise((r) => setTimeout(r, 20)); });
    expect(document.querySelectorAll('.entrance-chip')).toHaveLength(0);
    expect(fetchR).not.toHaveBeenCalled();
  });
});
