import { test, expect } from '../fixtures';
import { accepts, expectEvidence, expectRouteFollowsConditions, expectToFail, routeFrom, type WireSpec } from '../complex';
import type { LogRecord } from '../stack';

// Regression 51 (plan docs/superpowers/plans/2026-12-25-acto-cleanup-and-regression-since-12-17.md, Task 4) [user, 2026-12-24:
// "need to tests false positive too"]. Two kinds: the UI must not claim what the backend refused (F1-F4, live), and every reader
// the regression trusts must be able to say no (N0-N4): a check that cannot fail proves nothing.

const rec = (fmt: string, attrs: Record<string, string>, service = 'orchestrator'): LogRecord =>
  ({ at: 0, attributes: { '{OriginalFormat}': fmt, ...attrs }, body: fmt, service, level: 'Information', raw: null });

test.describe('51 · readers that can say no (no stack needed)', () => {
  test('N0 · the condition oracle is the table of src/model/entryConditions.ts', () => {
    const R = ['Completed', 'Failed', 'Cancelled'] as const;
    const table = [1, 2, 3, 4, 5].map((c) => R.map((r) => accepts(c, r)));
    expect(table).toEqual([
      [true, false, false],   // Completed
      [false, true, false],   // Failed
      [false, false, true],   // Cancelled
      [true, true, true],     // Always
      [false, false, false],  // Never
    ]);
    expect(() => accepts(9, 'Completed')).toThrow();
  });

  test('N1 · the route check refuses a hand-off its condition forbids, and a missing one its condition demands', async () => {
    const recs = [
      rec('the entry step completed with {Result}', { StepId: 'x', Result: 'Completed' }),
      rec('handed off to {NextStepId} on {NextProcessorId} with {NextEntryId}', { StepId: 'x', NextStepId: 'xc', CorrelationId: 'c1' }),
    ];
    const ids = { X: 'x', XC: 'xc', XF: 'xf' };
    const route = routeFrom(recs);
    const right: WireSpec[] = [{ from: 'X', to: 'XC', fromPt: 0, toPt: 2, cond: 1 }, { from: 'X', to: 'XF', fromPt: 1, toPt: 3, cond: 2 }];
    expect(expectRouteFollowsConditions(route, right, ids)).toEqual({ 'X->XC': 'taken ×1', 'X->XF': 'refused ×0' });
    // the same records against a Never target: the hand-off happened, so the check must fail
    await expectToFail(() => expectRouteFollowsConditions(route, [{ ...right[0]!, cond: 5 }], ids), 'a hand-off into a Never step');
    // a Failed-only target that did get the hand-off it refuses, and an Always target that never got its hand-off
    await expectToFail(() => expectRouteFollowsConditions(route, [{ ...right[0]!, cond: 2 }], ids), 'a hand-off a Failed condition refuses');
    await expectToFail(() => expectRouteFollowsConditions(route, [{ ...right[1]!, cond: 4 }], ids), 'an Always step left without its hand-off');
  });

  test('N2 · an empty window is no evidence, never a pass', async () => {
    await expectToFail(() => expectEvidence([], 'dispatches in an empty window'), 'zero records');
    await expectToFail(() => expectEvidence([1], 'two dispatches', 2), 'one record where two are needed');
    expect(() => expectEvidence([1, 2], 'two dispatches', 2)).not.toThrow();
    // and expectToFail itself fails on a check that passes
    await expect(expectToFail(() => undefined, 'a passing check')).rejects.toThrow(/false positive/);
  });
});
