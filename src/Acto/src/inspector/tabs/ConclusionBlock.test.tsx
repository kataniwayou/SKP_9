import { act, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { StrictMode } from 'react';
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

  it('writes under StrictMode: the text appears and the one live call is not aborted', async () => {
    const signals: AbortSignal[] = [];
    const inner = scriptedAi([say('Strict.')], [say('Strict.')]);
    const f = vi.fn((u: string, init?: RequestInit) => {
      if (u === '/ai/chat/completions') signals.push(init?.signal as AbortSignal);
      return inner(u, init);
    });
    render(<StrictMode>{view(f as never)}</StrictMode>);
    expect(await screen.findByText('Strict.')).toBeTruthy();
    expect(signals.filter((s) => !s.aborted).length).toBe(1);
  });

  it('while writing, Refresh shows the toolbar spinner and Refreshing…, disabled and busy', () => {
    const f = vi.fn(() => new Promise<Response>(() => {}));
    render(view(f as never));
    const b = screen.getByRole('button', { name: /Refreshing…/ }) as HTMLButtonElement;
    expect(b.disabled).toBe(true);
    expect(b.getAttribute('aria-busy')).toBe('true');
    expect(b.querySelector('.spin')?.textContent).toBe('◌');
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
    expect(screen.getByText('readings have changed since this was written')).toBeTruthy();
    expect(screen.getByText('Too slow.')).toBeTruthy();
    expect(screen.getByText('updated 12:04:25 · just now')).toBeTruthy();
    rerender(view(f, { readingsKey: 'c' }));
    expect(screen.getByText('readings have changed since this was written')).toBeTruthy();
    expect(screen.getByText('Too slow.')).toBeTruthy();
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

  it('stale on mount: no call, a line, Refresh disabled; first going live writes once, later polls do not', async () => {
    const f = scriptedAi([say('Now live.')]);
    const { rerender } = render(view(f, { state: 'stale' }));
    expect(screen.getByText('No conclusion yet: the readings are stale.')).toBeTruthy();
    expect((screen.getByRole('button', { name: 'Refresh' }) as HTMLButtonElement).disabled).toBe(true);
    expect(f).not.toHaveBeenCalled();
    rerender(view(f, { state: 'live' }));
    expect(await screen.findByText('Now live.')).toBeTruthy();
    expect(completions(f)).toBe(1);
    rerender(view(f, { state: 'stale', readingsKey: 'b' }));
    rerender(view(f, { state: 'live', readingsKey: 'c' }));
    await act(async () => { await new Promise((r) => setTimeout(r, 10)); });
    expect(completions(f)).toBe(1);
  });

  it('opened before the first reading: no call while nodata, one call on the first live reading, none on later polls', async () => {
    const f = scriptedAi([say('First reading.')]);
    const { rerender } = render(view(f, { state: 'nodata', readingsKey: 'null' }));
    rerender(view(f, { state: 'nodata', readingsKey: 'null' }));
    expect(f).not.toHaveBeenCalled();
    rerender(view(f, { state: 'live', readingsKey: 'a' }));
    expect(await screen.findByText('First reading.')).toBeTruthy();
    expect(completions(f)).toBe(1);
    rerender(view(f, { state: 'live', readingsKey: 'b' }));
    rerender(view(f, { state: 'nodata', readingsKey: 'null' }));
    rerender(view(f, { state: 'live', readingsKey: 'c' }));
    await act(async () => { await new Promise((r) => setTimeout(r, 10)); });
    expect(completions(f)).toBe(1);
  });

  it('a failed first write is not retried by later polls', async () => {
    const f = vi.fn(async () => new Response('{}', { status: 500 }));
    const { rerender } = render(view(f as never, { state: 'nodata' }));
    rerender(view(f as never, { state: 'live' }));
    expect(await screen.findByText(NOT_CONFIGURED)).toBeTruthy();
    const calls = f.mock.calls.length;
    rerender(view(f as never, { state: 'live', readingsKey: 'b' }));
    await act(async () => { await new Promise((r) => setTimeout(r, 10)); });
    expect(f.mock.calls.length).toBe(calls);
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
