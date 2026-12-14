import { act, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { NOT_CONFIGURED, type ChatWire } from '../../chat/kimi';
import { say, scriptedAi } from '../../test/scriptedAi';
import { ConclusionBlock } from './ConclusionBlock';

const T0 = new Date(2026, 11, 14, 12, 4, 25).getTime();
const PROMPT: ChatWire[] = [{ role: 'system', content: 's' }, { role: 'user', content: 'u' }];
const build = () => PROMPT;
const completions = (f: ReturnType<typeof scriptedAi>) => f.mock.calls.filter(([u]) => u === '/ai/chat/completions').length;
type P = Parameters<typeof ConclusionBlock>[0];
const view = (f: ReturnType<typeof scriptedAi>, over: Partial<P> = {}) =>
  <ConclusionBlock state="live" readingsKey="a" build={build} now={() => T0} fetchFn={f as unknown as typeof fetch} {...over} />;

afterEach(() => { vi.useRealTimers(); });

describe('ConclusionBlock', () => {
  it('mounting live makes exactly one call and shows the text with its time', async () => {
    const f = scriptedAi([say('Too slow.')]);
    render(view(f));
    expect(await screen.findByText('Too slow.')).toBeTruthy();
    expect(completions(f)).toBe(1);
    expect(screen.getByText('updated 12:04:25 · just now')).toBeTruthy();
  });

  it('shows placeholder bars while writing', () => {
    const f = vi.fn(() => new Promise<Response>(() => {}));
    const { container } = render(view(f as never));
    expect(container.querySelectorAll('.cb-bars > div').length).toBe(3);
  });

  it('new readings or a re-render make no call, and show the hint', async () => {
    const f = scriptedAi([say('Too slow.')]);
    const { rerender } = render(view(f));
    await screen.findByText('Too slow.');
    expect(screen.queryByText('readings have changed since this was written')).toBeNull();
    rerender(view(f, { readingsKey: 'b', build: () => [...PROMPT] }));
    rerender(view(f, { readingsKey: 'c' }));
    expect(screen.getByText('readings have changed since this was written')).toBeTruthy();
    expect(completions(f)).toBe(1);
  });

  it('Refresh makes one call, replaces the text, resets the hint and never opens the chat', async () => {
    const f = scriptedAi([say('First.')], [say('Second.')]);
    const { rerender } = render(view(f));
    await screen.findByText('First.');
    rerender(view(f, { readingsKey: 'b' }));
    fireEvent.click(screen.getByRole('button', { name: 'Refresh' }));
    expect(await screen.findByText('Second.')).toBeTruthy();
    expect(completions(f)).toBe(2);
    expect(screen.queryByText('readings have changed since this was written')).toBeNull();
    expect(screen.queryByRole('button', { name: 'Ask chat' })).toBeNull();
    expect(document.querySelector('[data-panel="chat"]')).toBeNull();
  });

  it('the timestamp moves with the clock and the text stays', async () => {
    vi.useFakeTimers({ toFake: ['setInterval', 'clearInterval'] });
    let t = T0;
    const f = scriptedAi([say('Steady.')]);
    render(view(f, { now: () => t }));
    await screen.findByText('Steady.');
    t = T0 + 3 * 60_000 + 5_000;
    await act(async () => { await vi.advanceTimersByTimeAsync(20_000); });
    expect(screen.getByText('updated 12:04:25 · 3 min ago')).toBeTruthy();
    expect(screen.getByText('Steady.')).toBeTruthy();
    expect(completions(f)).toBe(1);
  });

  it('a ChatError shows its message and Try again', async () => {
    const f = vi.fn(async () => new Response('{}', { status: 500 }));
    render(view(f as never));
    expect(await screen.findByText(NOT_CONFIGURED)).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: 'Try again' }));
    await waitFor(() => expect(f).toHaveBeenCalledTimes(2));
  });

  it('stale after a text: kept, greyed, Refresh disabled', async () => {
    const f = scriptedAi([say('Kept.')]);
    const { rerender, container } = render(view(f));
    await screen.findByText('Kept.');
    rerender(view(f, { state: 'stale' }));
    expect(container.querySelector('.cb-grey')?.textContent).toBe('Kept.');
    expect((screen.getByRole('button', { name: 'Refresh' }) as HTMLButtonElement).disabled).toBe(true);
    expect(completions(f)).toBe(1);
  });

  it('stale on mount: no call, a line, Refresh disabled; going live enables Refresh without a call', () => {
    const f = scriptedAi();
    const { rerender } = render(view(f, { state: 'stale' }));
    expect(screen.getByText('No conclusion yet: the readings are stale.')).toBeTruthy();
    expect((screen.getByRole('button', { name: 'Refresh' }) as HTMLButtonElement).disabled).toBe(true);
    rerender(view(f, { state: 'live' }));
    expect((screen.getByRole('button', { name: 'Refresh' }) as HTMLButtonElement).disabled).toBe(false);
    expect(f).not.toHaveBeenCalled();
  });

  it('no data: a line and no call', () => {
    const f = scriptedAi();
    render(view(f, { state: 'nodata' }));
    expect(screen.getByText('No conclusion: there are no readings to explain.')).toBeTruthy();
    expect(f).not.toHaveBeenCalled();
  });

  it('unmounting aborts the call', async () => {
    let signal: AbortSignal | undefined;
    const f = vi.fn(async (u: string, init?: RequestInit) => {
      if (u === '/ai/config') return new Response(JSON.stringify({ model: 'm' }));
      signal = init?.signal as AbortSignal; return new Promise<Response>(() => {});
    });
    const { unmount } = render(view(f as never));
    await waitFor(() => expect(signal).toBeDefined());
    unmount();
    expect(signal!.aborted).toBe(true);
  });
});
