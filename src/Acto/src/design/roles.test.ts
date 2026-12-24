import { describe, expect, it } from 'vitest';
import type { BoardState } from './board';
import { board } from './boardFixtures';
import { entryRefusal, newRoleClash, roleClash, stepPointRoles, wireRefusal } from './roles';

/** board(): daily and hourly enter fetch (classic: left, 2); fetch → expand (classic: right 0 → left 2); c1 linked by daily. */
const withPoints = (b: BoardState, step: string, to: string, from?: number, toPt?: number): BoardState => ({
  ...b, steps: { ...b.steps, [step]: { ...b.steps[step]!, points: { ...b.steps[step]!.points, [to]: { ...(from !== undefined ? { from } : {}), ...(toPt !== undefined ? { to: toPt } : {}) } } } },
});

describe('stepPointRoles', () => {
  it('classic points: a wire leaves at the right and enters at the left, entry arrows enter at the left', () => {
    const r = stepPointRoles(board());
    expect(Object.fromEntries(r.get('fetch')!)).toEqual({ 0: 'out', 2: 'in' });
    expect(Object.fromEntries(r.get('expand')!)).toEqual({ 2: 'in' });
    expect(r.get('lonely')).toBeUndefined();
  });
  it('a point used both ways (a board from BaseAPI) reads both; a cache line gives no role', () => {
    const b = withPoints(board(), 'fetch', 'expand', 2);
    expect(stepPointRoles(b).get('fetch')!.get(2)).toBe('both');
    expect(roleClash(b)).toBe('Step "fetch-orders": its left point would be both an input and an output.');
    expect(roleClash(board())).toBeNull();
  });
  it('points kept in the draft for a deleted wire give no role', () => {
    const b = withPoints(board(), 'fetch', 'lonely', 1, 3); // fetch has no wire to lonely
    expect(stepPointRoles(b).get('lonely')).toBeUndefined();
    expect(stepPointRoles(b).get('fetch')!.get(1)).toBeUndefined();
  });
});

describe('wireRefusal', () => {
  it('refuses leaving from an input point, entering an output point, and one point both ways', () => {
    expect(wireRefusal(board(), 'fetch', 2, 'lonely', 2)).toBe('Step "fetch-orders": its left point is an input; a line cannot leave from it.');
    expect(wireRefusal(board(), 'lonely', 0, 'fetch', 0)).toBe('Step "fetch-orders": its right point is an output; a line cannot come into it.');
    expect(wireRefusal(board(), 'lonely', 1, 'lonely', 1)).toBe('Step "lonely": one point cannot be both an input and an output.');
  });
  it('allows a loop back up the chain and a step to itself between two points', () => {
    expect(wireRefusal(board(), 'expand', 0, 'fetch', 2)).toBeNull();
    expect(wireRefusal(board(), 'lonely', 1, 'lonely', 3)).toBeNull();
    // many lines share a point that plays one role
    expect(wireRefusal(board(), 'lonely', 0, 'expand', 2)).toBeNull();
  });
});

describe('entryRefusal', () => {
  it('refuses an entry arrow onto an output point only', () => {
    expect(entryRefusal(board(), 'fetch', 0)).toBe('Step "fetch-orders": its right point is an output; a line cannot come into it.');
    expect(entryRefusal(board(), 'fetch', 2)).toBeNull();
    expect(entryRefusal(board(), 'lonely', 1)).toBeNull();
  });
});

describe('newRoleClash', () => {
  it('names a point a change makes both, and tolerates one that was both already', () => {
    const both = withPoints(board(), 'fetch', 'expand', 2);
    expect(newRoleClash(board(), both)).toBe('Step "fetch-orders": its left point would be both an input and an output.');
    expect(newRoleClash(both, both)).toBeNull();
    expect(newRoleClash(board(), board())).toBeNull();
  });
});
