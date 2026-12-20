import { act, fireEvent, render, screen, within } from '@testing-library/react';
import { useState } from 'react';
import { describe, expect, it, vi } from 'vitest';
import type { Readings } from '../metrics/derive';
import type { MetricsState, ProcessorMetrics } from '../metrics/useMetrics';
import { StickyMetrics, shiftOf } from './StickyMetrics';

const R = (over: Partial<Readings> = {}): Readings => ({
  waiting: 0, consumers: 1, waitingTrend: 0, waitingRise: 1, handled: 12, out: 12,
  parked15: 0, requeued15: 0, consumed15: 0, failed15: 0, sends15: 0, deadLetter: 0,
  workAvg: 0.01, workP95: 0.02, queueWaitP95: 0.01, memory: 1, memoryLimit: 2, memoryTrend: 0,
  restarts15: 0, gateOpen: true, copies: 1, ...over,
});
const pm = (r: Readings): ProcessorMetrics => ({ state: 'live', readings: r, at: 1, staleSince: null });
const metrics: MetricsState = { available: true, byProcessor: new Map([
  ['ff', pm(R({ waiting: 23, waitingTrend: 0.5, waitingRise: 3 }))], ['ax', pm(R({ waiting: 4, waitingTrend: -1, handled: 3.4 }))],
]) };
const NAMES: Record<string, string> = { ff: 'file-fetcher', ax: 'archive-expander', ke: 'kafka-exporter' };

function Harness({ start, onOpen = () => {}, canOpen = () => true, onMoveSpy }: { start: string[]; onOpen?: (id: string) => void; canOpen?: (id: string) => boolean; onMoveSpy?: (ids: string[]) => void }) {
  const [ids, setIds] = useState(start);
  return <StickyMetrics ids={ids} metrics={metrics} nameOf={(id) => NAMES[id]!} canOpen={canOpen} onOpen={onOpen}
    onMove={(n) => { onMoveSpy?.(n); setIds(n); }} />;
}
const order = () => [...screen.getByTestId('sticky-metrics').querySelectorAll('button.sk')].map((b) => b.getAttribute('data-processor'));
/** jsdom has no layout: each entry gets a 100 px box, left to right. */
function lay() {
  [...document.querySelectorAll<HTMLElement>('button.sk')].forEach((b, i) => {
    b.getBoundingClientRect = () => ({ left: i * 100, right: i * 100 + 100, top: 10, bottom: 38, width: 100, height: 28, x: i * 100, y: 10, toJSON: () => ({}) });
  });
}

describe('StickyMetrics', () => {
  it('shows nothing with no sticky processor', () => {
    const { container } = render(<Harness start={[]} />);
    expect(container).toBeEmptyDOMElement();
  });

  it('shows each processor as a column: name above waiting and rate, in the chip colours', () => {
    render(<Harness start={['ff', 'ax', 'ke']} />);
    expect(screen.getByRole('group', { name: 'Sticky metrics' })).toHaveClass('tb-grp');
    const ff = screen.getByRole('button', { name: 'file-fetcher: 23 waiting, rising; 12/s handled. Open Metrics' });
    expect(ff.querySelector('.sk-nm')).toHaveTextContent('file-fetcher');
    expect(within(ff).getByText('23 ↑')).toHaveClass('tone-red');
    expect(within(ff).getByText('12/s')).toHaveClass('tone-green');
    const ke = screen.getByRole('button', { name: /^kafka-exporter: no readings/ });
    expect(within(ke).getAllByText('–')).toHaveLength(2);
    expect(order()).toEqual(['ff', 'ax', 'ke']);
  });

  it('a click opens Metrics when a running step uses the processor; otherwise nothing', () => {
    const onOpen = vi.fn();
    render(<Harness start={['ff', 'ke']} onOpen={onOpen} canOpen={(id) => id === 'ff'} />);
    fireEvent.click(screen.getByRole('button', { name: /^file-fetcher/ }));
    expect(onOpen).toHaveBeenCalledWith('ff');
    const ke = screen.getByRole('button', { name: /^kafka-exporter: no readings\. Not running now$/ });
    fireEvent.click(ke);
    expect(onOpen).toHaveBeenCalledTimes(1);
  });

  it('Alt+← and Alt+→ move the focused entry, which keeps the focus', () => {
    render(<Harness start={['ff', 'ax', 'ke']} />);
    const ke = screen.getByRole('button', { name: /^kafka-exporter/ });
    ke.focus();
    fireEvent.keyDown(ke, { key: 'ArrowLeft', altKey: true });
    expect(order()).toEqual(['ff', 'ke', 'ax']);
    expect(screen.getByRole('button', { name: /^kafka-exporter/ })).toHaveFocus();
    fireEvent.keyDown(document.activeElement!, { key: 'ArrowLeft', altKey: true });
    fireEvent.keyDown(document.activeElement!, { key: 'ArrowLeft', altKey: true });
    expect(order()).toEqual(['ke', 'ff', 'ax']);
    fireEvent.keyDown(document.activeElement!, { key: 'ArrowRight', altKey: true });
    expect(order()).toEqual(['ff', 'ke', 'ax']);
    fireEvent.keyDown(document.activeElement!, { key: 'ArrowRight' });
    expect(order()).toEqual(['ff', 'ke', 'ax']);
  });

  it('a drag lifts the entry, leaves its place as a slot, the passed ones step aside, and it drops there without opening', () => {
    const onOpen = vi.fn(), onMoveSpy = vi.fn();
    render(<Harness start={['ff', 'ax', 'ke']} onOpen={onOpen} onMoveSpy={onMoveSpy} />);
    lay();
    const ke = screen.getByRole('button', { name: /^kafka-exporter/ });
    fireEvent.pointerDown(ke, { button: 0, clientX: 250, clientY: 20, pointerId: 1 });
    fireEvent.pointerMove(ke, { clientX: 120, clientY: 20, pointerId: 1 });
    expect(ke).toHaveClass('from');
    expect(screen.getByTestId('sticky-lift')).toHaveTextContent('kafka-exporter');
    const box = screen.getByTestId('sticky-metrics');
    expect(box).toHaveAttribute('data-drag', 'inside');
    expect(box).toHaveAttribute('data-landing', '1');
    expect(screen.getByRole('button', { name: /^archive-expander/ }).style.transform, 'ax steps right').toBe('translateX(100px)');
    expect(ke.style.transform, 'its slot slides to the landing place').toBe('translateX(-100px)');
    expect(screen.getByRole('button', { name: /^file-fetcher/ }).style.transform).toBe('');
    fireEvent.pointerUp(ke, { clientX: 120, clientY: 20, pointerId: 1 });
    fireEvent.click(ke);
    expect(order()).toEqual(['ff', 'ke', 'ax']);
    expect(onMoveSpy).toHaveBeenCalledWith(['ff', 'ke', 'ax']);
    expect(onOpen).not.toHaveBeenCalled();
    expect(screen.queryByTestId('sticky-lift')).toBeNull();
  });

  it('the lifted entry follows the pointer off the top bar, but a release there glides it back and moves nothing', () => {
    vi.useFakeTimers();
    try {
      const onOpen = vi.fn(), onMoveSpy = vi.fn();
      render(<Harness start={['ff', 'ax', 'ke']} onOpen={onOpen} onMoveSpy={onMoveSpy} />);
      lay();
      const ke = screen.getByRole('button', { name: /^kafka-exporter/ });
      fireEvent.pointerDown(ke, { button: 0, clientX: 250, clientY: 20, pointerId: 1 });
      fireEvent.pointerMove(ke, { clientX: 120, clientY: 300, pointerId: 1 });
      const box = screen.getByTestId('sticky-metrics');
      expect(box).toHaveAttribute('data-drag', 'outside');
      const lift = screen.getByTestId('sticky-lift');
      expect(lift).toHaveClass('away');
      expect(lift.style.top, 'it follows the pointer down').toBe(`${10 + 280 - 3}px`);
      expect(lift.style.left).toBe(`${200 - 130}px`);
      expect(screen.getByRole('button', { name: /^archive-expander/ }).style.transform, 'nothing steps aside').toBe('');
      fireEvent.pointerUp(ke, { clientX: 120, clientY: 300, pointerId: 1 });
      fireEvent.click(ke);
      expect(box).toHaveAttribute('data-drag', 'back');
      expect(screen.getByTestId('sticky-lift').style.left, 'gliding to its place').toBe('200px');
      act(() => { vi.advanceTimersByTime(200); });
      expect(screen.queryByTestId('sticky-lift')).toBeNull();
      expect(order()).toEqual(['ff', 'ax', 'ke']);
      expect(onMoveSpy).not.toHaveBeenCalled();
      expect(onOpen).not.toHaveBeenCalled();

      // back over the bar before releasing: it drops
      fireEvent.pointerDown(ke, { button: 0, clientX: 250, clientY: 20, pointerId: 1 });
      fireEvent.pointerMove(ke, { clientX: 30, clientY: 300, pointerId: 1 });
      fireEvent.pointerMove(ke, { clientX: 30, clientY: 22, pointerId: 1 });
      fireEvent.pointerUp(ke, { clientX: 30, clientY: 22, pointerId: 1 });
      expect(order()).toEqual(['ke', 'ff', 'ax']);
    } finally { vi.useRealTimers(); }
  });

  it('shiftOf: the passed entries step by width + gap, the slot slides to the landing place', () => {
    const rects = [0, 1, 2, 3].map((i) => ({ left: i * 110, right: i * 110 + 100, top: 0, bottom: 28 }));
    expect([0, 1, 2, 3].map((k) => shiftOf(rects, 0, 3, k))).toEqual([220, -110, -110, 0]);
    expect([0, 1, 2, 3].map((k) => shiftOf(rects, 3, 1, k))).toEqual([0, 110, 110, -220]);
    expect([0, 1, 2, 3].map((k) => shiftOf(rects, 1, 2, k)), 'landing just after itself').toEqual([0, 0, 0, 0]);
    expect([0, 1, 2, 3].map((k) => shiftOf(rects, 1, 4, k))).toEqual([0, 220, -110, -110]);
  });

  it('Esc during a drag glides it back; a small press is a click', () => {
    vi.useFakeTimers();
    const onOpen = vi.fn(), onMoveSpy = vi.fn();
    render(<Harness start={['ff', 'ax']} onOpen={onOpen} onMoveSpy={onMoveSpy} />);
    lay();
    const ax = screen.getByRole('button', { name: /^archive-expander/ });
    fireEvent.pointerDown(ax, { button: 0, clientX: 150, clientY: 20, pointerId: 1 });
    fireEvent.pointerMove(ax, { clientX: 20, clientY: 20, pointerId: 1 });
    fireEvent.keyDown(window, { key: 'Escape' });
    expect(screen.getByTestId('sticky-metrics')).toHaveAttribute('data-drag', 'back');
    fireEvent.pointerUp(ax, { clientX: 20, clientY: 20, pointerId: 1 });
    act(() => { vi.advanceTimersByTime(200); });
    vi.useRealTimers();
    expect(screen.queryByTestId('sticky-lift')).toBeNull();
    fireEvent.click(ax);
    expect(onOpen, 'the release after Esc is no click').not.toHaveBeenCalled();
    expect(order()).toEqual(['ff', 'ax']);
    expect(onMoveSpy).not.toHaveBeenCalled();

    fireEvent.pointerDown(ax, { button: 0, clientX: 150, clientY: 20, pointerId: 1 });
    fireEvent.pointerMove(ax, { clientX: 153, clientY: 21, pointerId: 1 });
    fireEvent.pointerUp(ax, { clientX: 153, clientY: 21, pointerId: 1 });
    fireEvent.click(ax);
    expect(onOpen).toHaveBeenCalledWith('ax');
  });
});
