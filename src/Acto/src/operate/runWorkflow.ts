import type { ActoApi } from '../api/client';
import { describeError } from '../api/describeError';
import type { BoardState } from '../design/board';
import type { BoardStore } from '../design/boardStore';
import { affectedWorkflows } from '../design/changes';
import type { LiveStore } from '../live/liveClient';
import { statusOf } from '../live/liveState';
import type { Id } from '../model/graph';
import { failLine, type FailRef } from '../output/failure';
import type { OutputStore } from '../output/outputStore';
import { problemParts, splitStartProblem, START_ONLY_GATES, withRefs, type StartProblem } from '../output/problemLines';

export const RUN_TIMEOUT_MS = 30_000;
export type RunOp = 'start' | 'stop';

/** Per workflow, how many Start/Stop presses were sent: a timer only speaks for the latest press. */
const presses = new Map<Id, number>();

/** Start/Stop pressed and not yet confirmed by the live store: the toolbars show a spinner meanwhile. */
const pending = new Map<Id, RunOp>();
const watching = new Map<Id, () => void>();
const listeners = new Set<() => void>();
let changes = 0;
const changed = () => { changes++; for (const l of [...listeners]) l(); };
export const runPending = {
  get: (wf: Id): RunOp | null => pending.get(wf) ?? null,
  /** Bumps on every change: the snapshot for useSyncExternalStore. */
  version: () => changes,
  subscribe(l: () => void): () => void { listeners.add(l); return () => { listeners.delete(l); }; },
  /** A newer press replaces the older one's entry and its live-store subscription. */
  set(wf: Id, op: RunOp): void { runPending.clear(wf); pending.set(wf, op); changed(); },
  clear(wf: Id): void {
    watching.get(wf)?.(); watching.delete(wf);
    if (pending.delete(wf)) changed();
  },
};

/**
 * The fix of a refused Start/Stop's first line. A start-only gate is not in the workflow's check, so its fix is its own:
 * a failed upload points at the cache lines below it, a running workflow (or one being started already) at what to do.
 */
function refusedFix(op: RunOp, problem: StartProblem | null | undefined, boards: readonly BoardState[], workflowId: Id): { fix: string; by?: 'user' } {
  if (op === 'stop') return { fix: 'correct what the reason names, then stop it again' };
  if (problem?.gate === 'cacheUpload') return { fix: 'correct each failed cache below, then start the workflow again' };
  if (problem?.gate === 'workflowRunning') { const { fix, by } = problemParts(problem, boards, workflowId); return by ? { fix, by } : { fix }; }
  return { fix: "correct every problem the workflow's check lists, push, then start it again" };
}

/**
 * Start or Stop acts on the workflow BaseAPI holds, never on the drawing (the names come from the board). Output logs the press and BaseAPI's answer;
 * that it runs or stopped is the liveness store's own line (watchTransitions). An accepted press the live set has not
 * agreed with after RUN_TIMEOUT_MS is reported in red, unless a later Start/Stop of that workflow was pressed by then;
 * a live set that is still checking or unknown cannot confirm either way, and says that instead.
 */
export async function runWorkflow(api: ActoApi, store: BoardStore, output: OutputStore, live: LiveStore,
  workflowId: Id, op: RunOp, later: (run: () => void, ms: number) => void = (run, ms) => { setTimeout(run, ms); },
): Promise<'requested' | 'refused' | 'failed'> {
  const base = store.base();
  const present = store.state();
  const name = present.workflows[workflowId]?.name ?? base.workflows[workflowId]?.name ?? workflowId;
  const verb = op === 'start' ? 'Start' : 'Stop';
  const row = present.workflows[workflowId] ?? base.workflows[workflowId];
  // the workflow as a failure line names it [user, 2026-12-01]: the chat finds it by id
  const ref: FailRef = { kind: 'workflow', name, version: row?.version ?? null, id: workflowId };
  if (!base.workflows[workflowId]) {
    output.log(`${name}: not saved yet — BaseAPI has no such workflow`, 'warn');
    return 'refused';
  }
  // a move or a line's points alone changes nothing the run does [user, 2026-12-13]
  if (op === 'start' && affectedWorkflows(base, present, { ignoreLayout: true }).includes(workflowId)) output.log(`${name}: started the saved workflow; your unsaved changes are not part of this run`, 'warn');
  output.log(`${name}: ${verb} requested`);
  const press = (presses.get(workflowId) ?? 0) + 1;
  presses.set(workflowId, press);
  runPending.set(workflowId, op);
  let answer;
  try { answer = await (op === 'start' ? api.startWorkflow(workflowId) : api.stopWorkflow(workflowId)); }
  catch (e) {
    // a rejected request would leave the spinner (and a chat tool waiting on it) hanging: only this press's entry is cleared
    if (presses.get(workflowId) === press) runPending.clear(workflowId);
    throw e;
  }
  if (!answer.ok) {
    if (presses.get(workflowId) === press) runPending.clear(workflowId);
    output.log(answer.error.kind === 'unprocessable'
      ? failLine({ what: `${verb} refused`, ref, reason: withRefs(answer.error.detail, [store.base(), store.state()]), ...refusedFix(op, answer.error.problem, [store.base(), store.state()], workflowId) })
      : failLine({ what: `${verb} failed`, ref, reason: describeError(answer.error), fix: `${op} it again once BaseAPI answers` }), 'error');
    // the start names its first problem only: the workflow's check lists them all and sets the count [user, 2026-11-23 rev 2]
    if (op === 'start' && answer.error.kind === 'unprocessable') {
      // the gates only the Start raises (a failed upload, a running workflow) come from its own answer: Validate never lists them
      const own = answer.error.problem;
      const startOnly = own && (START_ONLY_GATES as readonly string[]).includes(own.gate ?? '') ? splitStartProblem(own) : [];
      const boards = [store.base(), store.state()];
      for (const p of startOnly) output.log(failLine({ what: 'Start problem', ref, ...problemParts(p, boards, workflowId) }), 'error');
      const before = store.state();
      const check = await api.validateWorkflow(workflowId);
      // an edit meanwhile clears the count; the check describes the stored version, so it would put back a stale one
      const editedMeanwhile = affectedWorkflows(before, store.state()).includes(workflowId);
      if (check.ok && !editedMeanwhile) {
        const problems = check.value.problems ?? [];
        // each problem named precisely from the board [user, 2026-12-01]: the stored rows first (the check is of them)
        for (const p of problems) output.log(failLine({ what: 'Start problem', ref, ...problemParts(p, [store.base(), store.state()], workflowId) }), 'error');
        store.setProblems(workflowId, problems.length + startOnly.length);
      }
    }
    return 'failed';
  }
  if (op === 'start') store.setProblems(workflowId, 0);
  const want = op === 'start' ? 'running' : 'stopped';
  if (presses.get(workflowId) === press) {
    // the board confirms the new state through the live store: clear on it, now or when it arrives
    const confirmed = () => statusOf(live.getState(), workflowId) === want;
    if (confirmed()) runPending.clear(workflowId);
    else {
      const unsub = live.subscribe(() => { if (presses.get(workflowId) === press && confirmed()) runPending.clear(workflowId); });
      watching.set(workflowId, unsub);
    }
  }
  later(() => {
    if (presses.get(workflowId) !== press) return;
    runPending.clear(workflowId);
    const now = statusOf(live.getState(), workflowId);
    if (now === want) return;
    const s = RUN_TIMEOUT_MS / 1000;
    output.log(failLine({
      what: `${verb} not confirmed`, ref,
      reason: now === 'running' || now === 'stopped' ? `accepted, but it is still not ${want} after ${s} s` : `accepted, but it could not be confirmed after ${s} s`,
      fix: `read its state; ${op} it again if it is still not ${want}`,
    }), 'error');
  }, RUN_TIMEOUT_MS);
  return 'requested';
}
