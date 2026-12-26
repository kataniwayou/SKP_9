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
  it("a line moves as its workflow's ring, the fastest of several, and while live where no circle is drawn", () => {
    expect(ringMotion.line(['w'], [])).toBeNull();
    expect(ringMotion.line(['w'], ['w'])).toEqual({ rate: 1, gone: 0 }); // no circle: the live state alone
    ringMotion.set('w', 'stopped');
    expect(ringMotion.line(['w'], ['w'])).toBeNull(); // the ring is still held
    ringMotion.set('w', 'moving'); ringMotion.turn('w', { rate: 0.3, gone: 0 });
    expect(ringMotion.line(['w'], ['w'])).toEqual({ rate: 0.3, gone: 0 });
    expect(ringMotion.line(['w', 'v'], ['v'])).toEqual({ rate: 1, gone: 0 });
    ringMotion.set('w', 'stopped'); ringMotion.turn('w', { rate: 0, gone: 0.5 });
    expect(ringMotion.line(['w'], [])).toEqual({ rate: 0, gone: 0.5 });
    ringMotion.turn('w', null);
    expect(ringMotion.line(['w'], [])).toBeNull();
    expect(ringMotion.line([], ['w'])).toBeNull();
  });
  it('tells its listeners only of a change', () => {
    const l = vi.fn(), off = ringMotion.subscribe(l);
    ringMotion.set('w', 'moving'); ringMotion.set('w', 'moving');
    expect(l).toHaveBeenCalledTimes(1);
    off();
  });
});
