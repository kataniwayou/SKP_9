import { readFileSync } from 'node:fs';
import { fireEvent, render, screen } from '@testing-library/react';
import { describe, expect, it, vi } from 'vitest';
import type { LiveStatus } from '../../api/liveStatus';
import type { BoardState } from '../../design/board';
import { scheduledBoard } from '../../design/boardFixtures';
import type { GhostItem } from '../../design/ghosts';
import type { Readings } from '../../metrics/derive';
import type { MetricsState, ProcessorMetrics } from '../../metrics/useMetrics';
import { Board, LIFTED_Z } from '../Board';
import { STEP_W } from '../geometry';
import type { BoardView } from '../toFlow';
import { chipProcessorIds, chipStepsOf } from './chipSteps';
import { chipFace, chipLabel } from './EntranceChips';

const R = (over: Partial<Readings> = {}): Readings => ({
  waiting: 0, consumers: 1, waitingTrend: 0, waitingRise: 1, handled: 0, out: 0,
  parked15: 0, requeued15: 0, consumed15: 0, failed15: 0, sends15: 0, deadLetter: 0,
  workAvg: null, workP95: null, queueWaitP95: null, memory: null, memoryLimit: null, memoryTrend: 0,
  restarts15: 0, gateOpen: true, copies: 1, ...over,
});
const live = (r: Readings | null, state: ProcessorMetrics['state'] = 'live'): ProcessorMetrics =>
  ({ state, readings: r, at: 1, staleSince: state === 'stale' ? 1 : null });
const metricsOf = (by: Record<string, ProcessorMetrics>): MetricsState => ({ available: true, byProcessor: new Map(Object.entries(by)) });

const runs = (...ids: string[]) => (wf: string): LiveStatus => (ids.includes(wf) ? 'running' : 'stopped');

/** fetch → expand → lonely and fetch → lonely (lonely has two wires in), far enough apart that no chip is raised. */
function chain(): BoardState {
  const b = scheduledBoard();
  b.steps.fetch = { ...b.steps.fetch!, at: { x: 300, y: 200 }, nextStepIds: ['expand', 'lonely'] };
  b.steps.expand = { ...b.steps.expand!, at: { x: 700, y: 200 }, nextStepIds: ['lonely'] };
  b.steps.lonely = { ...b.steps.lonely!, at: { x: 1100, y: 200 } };
  return b;
}

function show(o: { present?: BoardState; base?: BoardState; status?: (wf: string) => LiveStatus; metrics?: MetricsState | null; ghosts?: GhostItem[]; onOpen?: (s: string) => void; onPick?: () => void } = {}) {
  const base = o.base ?? chain();
  const present = o.present ?? base;
  const status = o.status ?? runs('daily');
  const view: BoardView = { workflows: [], picks: [], live: status, ...(o.ghosts ? { ghosts: o.ghosts } : {}) };
  const m = o.metrics === undefined ? metricsOf({ p1: live(R({ waiting: 41, waitingTrend: 0.5, handled: 9.8 })) }) : o.metrics;
  return render(<Board state={present} view={view} onPick={o.onPick ?? (() => {})} initialZoom={1}
    {...(m ? { metrics: { state: m, steps: chipStepsOf(base, status) } } : {})} {...(o.onOpen ? { onMetricsChip: o.onOpen } : {})} />);
}

const chipOf = (stepId: string) => document.querySelector(`.entrance-chip[data-step="${stepId}"]`) as HTMLElement | null;
const chips = () => document.querySelectorAll('.entrance-chip');
const nums = (c: HTMLElement) => [c.querySelector('.chip-waiting')!, c.querySelector('.chip-handled')!] as HTMLElement[];

describe('chipStepsOf / chipProcessorIds', () => {
  it('maps the running saved steps to their saved processor', () => {
    const steps = chipStepsOf(chain(), runs('daily'));
    expect([...steps]).toEqual([['fetch', 'p1'], ['expand', 'p1'], ['lonely', 'p1']]);
    expect(chipProcessorIds(steps)).toEqual(['p1']);
  });
  it('nothing for a stopped workflow', () => {
    expect(chipStepsOf(chain(), runs()).size).toBe(0);
  });
  it('no step without a stamp (a draft) and none without a processor', () => {
    const b = chain();
    b.steps.expand = { ...b.steps.expand!, updatedAt: null };
    b.steps.lonely = { ...b.steps.lonely!, processorId: null };
    expect([...chipStepsOf(b, runs('daily')).keys()]).toEqual(['fetch']);
  });
  it('unique ids in first-seen order', () => {
    const b = chain();
    b.steps.expand = { ...b.steps.expand!, processorId: 'p2' };
    expect(chipProcessorIds(chipStepsOf(b, runs('daily')))).toEqual(['p1', 'p2']);
  });
});

describe('EntranceChips', () => {
  it('a click on a link chip calls onOpen with its step and picks nothing on the board', () => {
    const onOpen = vi.fn(); const onPick = vi.fn();
    show({ onOpen, onPick });
    expect(chipOf('expand')).toHaveClass('link', 'nodrag', 'nopan');
    fireEvent.click(chipOf('expand')!);
    expect(onOpen).toHaveBeenCalledWith('expand');
    expect(onPick).not.toHaveBeenCalled();
  });
  it('a chip is a link only when given onOpen; without it, it is not a button', () => {
    show();
    expect(chipOf('fetch')).not.toHaveClass('link');
    expect(chipOf('fetch')!.getAttribute('role')).toBeNull();
    expect(chipOf('fetch')!.hasAttribute('tabindex')).toBe(false);
  });
  it('a link chip is named by its step name and says its numbers in words', async () => {
    const b = chain();
    b.steps.expand = { ...b.steps.expand!, name: 'Unpack archives' };
    show({ base: b, onOpen: vi.fn() });
    await screen.findByText('lonely');
    expect(chipOf('expand')).toHaveAttribute('aria-label', 'Unpack archives: 41 waiting, rising; 9.8/s handled. Open Metrics');
  });
  it('the label says falling, nothing for a flat queue, stale, and no data', () => {
    expect(chipLabel('s', live(R({ waiting: 18, waitingTrend: -0.2, handled: 14.1 })))).toBe('s: 18 waiting, falling; 14/s handled. Open Metrics');
    expect(chipLabel('s', live(R({ waiting: 0, handled: 2 })))).toBe('s: 0 waiting; 2/s handled. Open Metrics');
    expect(chipLabel('s', live(R({ waiting: 5, handled: 2 }), 'stale'))).toMatch(/^s: 5 waiting; 2\/s handled, not current\. Open Metrics$/);
    expect(chipLabel('s', live(null, 'nodata'))).toBe('s: no readings. Open Metrics');
    expect(chipLabel('s', undefined)).toBe('s: no readings. Open Metrics');
  });
  it('a drag that starts on a link chip goes to the wire under it; the chip does not open', () => {
    const onOpen = vi.fn();
    show({ onOpen });
    const c = chipOf('expand')!;
    const wire = document.createElementNS('http://www.w3.org/2000/svg', 'path');
    wire.setAttribute('class', 'wire-hit');
    document.body.appendChild(wire);
    const got = vi.fn();
    wire.addEventListener('pointerdown', (e) => got((e as MouseEvent).clientX, (e as MouseEvent).clientY, (e as MouseEvent).button));
    const under = vi.fn(() => [c, wire]);
    (document as unknown as { elementsFromPoint: typeof under }).elementsFromPoint = under;
    fireEvent.pointerDown(c, { clientX: 100, clientY: 50, button: 0, pointerId: 1 });
    fireEvent.pointerMove(window, { clientX: 102, clientY: 51, pointerId: 1 }); // within the slop: still a click
    expect(got).not.toHaveBeenCalled();
    fireEvent.pointerMove(window, { clientX: 100, clientY: 70, pointerId: 1 });
    expect(under).toHaveBeenCalledWith(100, 50);
    expect(got).toHaveBeenCalledWith(100, 50, 0); // pressed where the drag started
    fireEvent.pointerUp(window, { clientX: 100, clientY: 70, pointerId: 1 });
    fireEvent.click(c);
    expect(onOpen).not.toHaveBeenCalled();
    fireEvent.pointerDown(c, { clientX: 100, clientY: 50, button: 0, pointerId: 2 }); // a still press is a click again
    fireEvent.pointerUp(window, { clientX: 100, clientY: 50, pointerId: 2 });
    fireEvent.click(c);
    expect(onOpen).toHaveBeenCalledWith('expand');
    wire.remove();
  });
  it('a drag on a link chip with no wire under it does nothing', () => {
    const onOpen = vi.fn();
    show({ onOpen });
    const c = chipOf('expand')!;
    (document as unknown as { elementsFromPoint: () => Element[] }).elementsFromPoint = () => [c];
    fireEvent.pointerDown(c, { clientX: 100, clientY: 50, button: 0, pointerId: 1 });
    fireEvent.pointerMove(window, { clientX: 100, clientY: 80, pointerId: 1 });
    fireEvent.pointerUp(window, { clientX: 100, clientY: 80, pointerId: 1 });
    fireEvent.click(c);
    expect(onOpen).not.toHaveBeenCalled();
  });
  it('a link chip is reached with Tab and opens on Enter or Space, without the board seeing the key', () => {
    const onOpen = vi.fn(); const onPick = vi.fn(); const boardKey = vi.fn();
    show({ onOpen, onPick });
    document.addEventListener('keydown', boardKey);
    const c = chipOf('expand')!;
    expect(c.tabIndex).toBe(0);
    c.focus();
    expect(document.activeElement).toBe(c);
    const enter = fireEvent.keyDown(c, { key: 'Enter' });
    expect(onOpen).toHaveBeenLastCalledWith('expand');
    const space = fireEvent.keyDown(c, { key: ' ' });
    expect(onOpen).toHaveBeenCalledTimes(2);
    expect(enter).toBe(false); // default prevented: no form submit or page scroll
    expect(space).toBe(false);
    fireEvent.keyDown(c, { key: 'a' });
    expect(onOpen).toHaveBeenCalledTimes(2);
    expect(boardKey).toHaveBeenCalledTimes(1); // only the 'a'
    expect(onPick).not.toHaveBeenCalled();
    document.removeEventListener('keydown', boardKey);
  });

  describe('chips shown', () => {
    it('one chip per running saved step, even with two wires in', async () => {
      show();
      await screen.findByText('lonely');
      expect(chips()).toHaveLength(3);
      expect(document.querySelectorAll('.entrance-chip[data-step="lonely"]')).toHaveLength(1);
    });
    it('a ghost that is saved and running keeps its chip', async () => {
      const base = chain();
      const present = chain();
      delete present.steps.expand;
      present.steps.fetch = { ...present.steps.fetch!, nextStepIds: ['lonely'] };
      show({ base, present, ghosts: [{ key: 'step:expand', kind: 'step', row: base.steps.expand! }] });
      await screen.findByText('lonely');
      expect(document.querySelector('.react-flow__node-step.ghost, .ghost .node, .node.ghost')).not.toBeNull();
      expect(chipOf('expand')).not.toBeNull();
    });
    it('two steps on the same processor show the same numbers', async () => {
      show();
      await screen.findByText('lonely');
      expect(chipOf('fetch')!.textContent).toBe(chipOf('expand')!.textContent);
    });
  });

  describe('no chip', () => {
    it('on a draft step (not saved)', async () => {
      const base = chain();
      const present = chain();
      present.steps.draft = { ...present.steps.lonely!, id: 'draft', name: 'draft', updatedAt: null, at: { x: 1500, y: 200 } };
      present.steps.lonely = { ...present.steps.lonely!, nextStepIds: ['draft'] };
      show({ base, present });
      await screen.findByText('draft');
      expect(chipOf('draft')).toBeNull();
      expect(chips()).toHaveLength(3);
    });
    it('on a step of a stopped workflow', async () => {
      show({ status: runs() });
      await screen.findByText('lonely');
      expect(chips()).toHaveLength(0);
    });
    it('on a step without a processor', async () => {
      const b = chain();
      b.steps.expand = { ...b.steps.expand!, processorId: null };
      show({ base: b });
      await screen.findByText('lonely');
      expect(chipOf('expand')).toBeNull();
      expect(chipOf('fetch')).not.toBeNull();
    });
    it('anywhere with Metrics off', async () => {
      show({ metrics: null });
      await screen.findByText('lonely');
      expect(chips()).toHaveLength(0);
    });
  });

  describe('text and colour', () => {
    it('falling behind: 41 ↑ red over 9.8/s green; the frame has no tone', async () => {
      show();
      await screen.findByText('lonely');
      const [w, h] = nums(chipOf('fetch')!);
      expect(w).toHaveTextContent('41 ↑');
      expect(w).toHaveClass('tone-red');
      expect(h).toHaveTextContent('9.8/s');
      expect(h).toHaveClass('tone-green');
      expect(chipOf('fetch')!.className).not.toMatch(/tone-/);
    });
    it('draining: 18 ↓; nothing waiting: no arrow', async () => {
      show({ metrics: metricsOf({ p1: live(R({ waiting: 18, waitingTrend: -0.2, handled: 14.1 })) }) });
      await screen.findByText('lonely');
      expect(nums(chipOf('fetch')!)[0]).toHaveTextContent(/^18 ↓$/);
    });
    it('steady (trend up, but no rise past the earlier swing): no arrow, green, as the tab says steady', () => {
      const p = live(R({ waiting: 20, waitingTrend: 0.4, waitingRise: -3, handled: 5 }));
      expect(chipFace(p)).toMatchObject({ waiting: '20', tones: { waiting: 'green' } });
      expect(chipLabel('s', p)).toBe('s: 20 waiting; 5/s handled. Open Metrics');
    });
    it('the arrow follows growing: ↑ only with the rise, and with the trend alone while the rise is unknown', () => {
      expect(chipFace(live(R({ waiting: 20, waitingTrend: 0.4, waitingRise: 2 }))).waiting).toBe('20 ↑');
      expect(chipFace(live(R({ waiting: 20, waitingTrend: 0.4, waitingRise: null }))).waiting).toBe('20 ↑');
      expect(chipFace(live(R({ waiting: 20, waitingTrend: -0.4, waitingRise: 5 }))).waiting).toBe('20 ↓');
    });
    it('a stale processor keeps its text, grey', async () => {
      show({ metrics: metricsOf({ p1: live(R({ waiting: 41, waitingTrend: 0.5, handled: 9.8 }), 'stale') }) });
      await screen.findByText('lonely');
      const [w, h] = nums(chipOf('fetch')!);
      expect(w).toHaveTextContent('41 ↑');
      expect(h).toHaveTextContent('9.8/s');
      expect(w).toHaveClass('tone-grey');
      expect(h).toHaveClass('tone-grey');
    });
    it('no data, a stale processor never read, and one not polled yet read – / –', async () => {
      for (const p of [live(null, 'nodata'), live(null, 'stale'), null]) {
        const { unmount } = show({ metrics: metricsOf(p ? { p1: p } : {}) });
        await screen.findByText('lonely');
        const [w, h] = nums(chipOf('fetch')!);
        expect(w).toHaveTextContent(/^–$/);
        expect(h).toHaveTextContent(/^–$/);
        expect(w).toHaveClass('tone-grey');
        unmount();
      }
    });
    it('12400 reads 12.4K ↑', async () => {
      show({ metrics: metricsOf({ p1: live(R({ waiting: 12400, waitingTrend: 3, handled: 12400 })) }) });
      await screen.findByText('lonely');
      expect(nums(chipOf('fetch')!)[0]).toHaveTextContent('12.4K ↑');
      expect(nums(chipOf('fetch')!)[1]).toHaveTextContent('12.4K/s');
    });
  });

  describe('placement', () => {
    it('beside the entrance when nothing is close in front', async () => {
      show();
      await screen.findByText('lonely');
      const c = chipOf('expand')!;
      expect(c).not.toHaveAttribute('data-raised', 'true');
      expect(document.querySelector('.chip-leader[data-step="expand"]')).toBeNull();
      expect(c.style.left).toBe(`${700 - 11 - 50}px`);
    });
    it('raised, with a leader line, for a step 50px behind another', async () => {
      const b = chain();
      b.steps.expand = { ...b.steps.expand!, at: { x: 300 + STEP_W + 50, y: 200 } };
      show({ base: b });
      await screen.findByText('lonely');
      const c = chipOf('expand')!;
      expect(c).toHaveAttribute('data-raised', 'true');
      expect(document.querySelector('.chip-leader[data-step="expand"]')).not.toBeNull();
      expect(chipOf('fetch')).not.toHaveAttribute('data-raised', 'true');
    });
  });
});

describe('chip layer', () => {
  // React Flow lifts a picked card to 1000; a dragged card goes to LIFTED_Z: the chips sit between the two
  it('draws above picked cards and wires but below a dragged card', () => {
    const chipCss = readFileSync('src/board/metrics/chip.css', 'utf8');
    const z = (sel: string) => Number(new RegExp(`\\${sel} \\{[^}]*z-index: (\\d+)`).exec(chipCss)?.[1]);
    for (const sel of ['.entrance-chip', '.chip-leader']) {
      expect(z(sel)).toBeGreaterThan(1000);
      expect(z(sel)).toBeLessThan(LIFTED_Z);
    }
  });
});
