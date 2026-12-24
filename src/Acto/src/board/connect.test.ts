import { describe, expect, it } from 'vitest';
import { board } from '../design/boardFixtures';
import { connectionEnds, connectionKind } from './connect';

const c = (source: string, sourceHandle: string, target: string, targetHandle: string) => ({ source, sourceHandle, target, targetHandle });

describe('connectionKind', () => {
  const b = board();
  it('step to step is a wire, from any point to any point', () => {
    expect(connectionKind(c('st:fetch', 'p0', 'st:lonely', 'p2'), b)).toBe('wire');
    expect(connectionKind(c('st:fetch', 'p1', 'st:lonely', 'p3'), b)).toBe('wire');
  });
  it('workflow to step is an entry', () => {
    expect(connectionKind(c('wf:daily', 'p4', 'st:lonely', 'p1'), b)).toBe('entry');
  });
  it('workflow to cache, or cache to workflow, is a cache link', () => {
    expect(connectionKind(c('wf:hourly', 'p6', 'ca:c1', 'p3'), b)).toBe('cacheLink');
    expect(connectionKind(c('ca:c1', 'p0', 'wf:hourly', 'p9'), b)).toBe('cacheLink');
  });
  it('step onto circle is refused', () => {
    expect(connectionKind(c('st:fetch', 'p0', 'wf:daily', 'p6'), b)).toBeNull();
    expect(connectionKind(c('ca:c1', 'p0', 'st:fetch', 'p2'), b)).toBeNull();
    expect(connectionKind(c('st:fetch', 'p0', 'ca:c1', 'p2'), b)).toBeNull();
    expect(connectionKind(c('wf:daily', 'p0', 'wf:hourly', 'p6'), b)).toBeNull();
    expect(connectionKind(c('ca:c1', 'p0', 'ca:c1', 'p2'), b)).toBeNull();
  });
  it('refuses an item the board does not have', () => {
    expect(connectionKind(c('st:ghost', 'p0', 'st:fetch', 'p2'), b)).toBeNull();
  });
});

describe('connectionEnds', () => {
  const b = board();
  it('a step drag keeps its points as drawn', () => {
    expect(connectionEnds(c('st:fetch', 'p1', 'st:lonely', 'p3'), b)).toEqual({ kind: 'wire', a: 'fetch', b: 'lonely', points: { from: 1, to: 3 } });
  });
  it('a drag from a cache onto the circle is stored workflow → cache', () => {
    expect(connectionEnds(c('ca:c1', 'p2', 'wf:hourly', 'p9'), b)).toEqual({ kind: 'cacheLink', a: 'hourly', b: 'c1', points: { from: 9, to: 2 } });
  });
  it('a refused drag has no ends', () => {
    expect(connectionEnds(c('st:fetch', 'p0', 'wf:daily', 'p6'), b)).toBeNull();
  });
});
