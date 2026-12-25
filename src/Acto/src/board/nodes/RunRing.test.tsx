import { render } from '@testing-library/react';
import { describe, expect, it } from 'vitest';
import { nextPhase, RunRing } from './RunRing';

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
  it('without an animation (reduced motion) the ring just comes and goes', () => {
    const ui = (status: 'running' | 'stopped') => <svg><RunRing status={status} c={60} r={59} /></svg>;
    const { container, rerender } = render(ui('stopped'));
    const ring = () => container.querySelector('.tri-ring');
    expect(ring()).toBeNull();
    rerender(ui('running')); expect(ring()).not.toBeNull();
    rerender(ui('stopped')); expect(ring()).toBeNull();
  });
});
