import { render } from '@testing-library/react';
import { describe, expect, it } from 'vitest';
import { ringMotion } from '../ringMotion';
import { nextPhase, ringStatus, RunRing } from './RunRing';

describe('RunRing [user, 2026-12-26]', () => {
  it('speeds up only on a start and slows down only on a stop seen on this board', () => {
    expect(nextPhase('stopped', 'running')).toBe('up');
    expect(nextPhase('running', 'stopped')).toBe('down');
    // the first reading, and a lost and regained one, are no start or stop
    expect(nextPhase('checking', 'running')).toBe('steady');
    expect(nextPhase('unknown', 'running')).toBe('steady');
    expect(nextPhase('running', 'unknown')).toBe('off');
    expect(nextPhase('checking', 'stopped')).toBe('off');
  });
  it('holds still until the press is over, whatever the live state says already', () => {
    expect(ringStatus('running', 'start')).toBe('stopped');
    expect(ringStatus('stopped', 'stop')).toBe('running');
    expect(ringStatus('running', null)).toBe('running');
    expect(ringStatus('running', 'stop')).toBe('running');
    expect(ringStatus('unknown', 'start')).toBe('unknown');
  });
  it('without an animation (reduced motion) the ring just comes and goes', () => {
    const ui = (status: 'running' | 'stopped') => <svg><RunRing id="w" status={status} c={60} r={59} /></svg>;
    const { container, rerender, unmount } = render(ui('stopped'));
    const ring = () => container.querySelector('.tri-ring');
    expect(ring()).toBeNull();
    rerender(ui('running')); expect(ring()).not.toBeNull();
    expect(ringMotion.pending('w', 'running')).toBeNull(); // nothing to wait for
    rerender(ui('stopped')); expect(ring()).toBeNull();
    expect(ringMotion.pending('w', 'stopped')).toBeNull();
    unmount();
    expect(ringMotion.pending('w', 'running')).toBeNull(); // no circle, no wait
  });
});
