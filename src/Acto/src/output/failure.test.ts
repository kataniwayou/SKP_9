import { describe, expect, it } from 'vitest';
import { failLine, ID_MARK, refText, USER_ONLY } from './failure';

describe('failLine: a failure worded so it can be pasted into the chat as it is [user, 2026-12-01]', () => {
  const ref = { kind: 'step', name: 'fetch', version: '1.0.0', id: '3f2a9c1e-0000-4000-8000-000000000001' };

  it('reads: what failed · the entity by kind, name, version and id — the reason. Fix: the fix', () => {
    expect(failLine({ what: 'Save refused', ref, reason: 'Name is too long', fix: 'shorten it, then save' }))
      .toBe('Save refused · step fetch 1.0.0 [id 3f2a9c1e-0000-4000-8000-000000000001] — Name is too long. Fix: shorten it, then save');
  });

  it('a fix only the user can do says so; a line about the whole board names no entity', () => {
    expect(failLine({ what: 'Could not load the board', reason: '503: unavailable', fix: 'reload the page', by: 'user' }))
      .toBe(`Could not load the board — 503: unavailable. Fix: reload the page ${USER_ONLY}`);
  });

  it("a reason or fix that already ends in a full stop gets one, not two; a row with no version is named without one", () => {
    expect(failLine({ what: 'Save refused', ref: { kind: 'cache', name: 'c1', id: 'c1' }, reason: 'root already exists.', fix: 'rename it. ' }))
      .toBe('Save refused · cache c1 [id c1] — root already exists. Fix: rename it');
    expect(refText({ kind: 'workflow', name: 'daily', version: null, id: 'w1' })).toBe('workflow daily [id w1]');
  });

  it('ID_MARK finds every id in a line, whole', () => {
    const line = `${failLine({ what: 'Start problem', ref, reason: 'cycle', fix: 'cut it' })} and [id w2]`;
    expect([...line.matchAll(ID_MARK)].map((m) => m[1])).toEqual([ref.id, 'w2']);
  });
});
