import { afterEach, describe, expect, it, vi } from 'vitest';
import { ringMotion } from './ringMotion';

describe('ringMotion [user, 2026-12-26]', () => {
  afterEach(() => ringMotion.drop('w'));
  it('a start is pending until the ring begins to turn, a stop until it is at rest', () => {
    ringMotion.set('w', 'stopped');
    expect(ringMotion.pending('w', 'stopped')).toBeNull();
    expect(ringMotion.pending('w', 'running')).toBe('start'); // live turned, the ring not drawn yet
    ringMotion.set('w', 'moving');
    expect(ringMotion.pending('w', 'running')).toBeNull();
    ringMotion.set('w', 'running');
    expect(ringMotion.pending('w', 'running')).toBeNull();
    expect(ringMotion.pending('w', 'stopped')).toBe('stop');
    ringMotion.set('w', 'moving');
    expect(ringMotion.pending('w', 'stopped')).toBe('stop');
    ringMotion.set('w', 'stopped');
    expect(ringMotion.pending('w', 'stopped')).toBeNull();
  });
  it('holds nothing for a circle not drawn, a first reading or a lost one', () => {
    expect(ringMotion.pending('w', 'running')).toBeNull();
    ringMotion.set('w', 'checking');
    expect(ringMotion.pending('w', 'running')).toBeNull();
    ringMotion.set('w', 'moving');
    expect(ringMotion.pending('w', 'unknown')).toBeNull();
  });
  it('tells its listeners only of a change', () => {
    const l = vi.fn(), off = ringMotion.subscribe(l);
    ringMotion.set('w', 'moving'); ringMotion.set('w', 'moving');
    expect(l).toHaveBeenCalledTimes(1);
    off();
  });
});
