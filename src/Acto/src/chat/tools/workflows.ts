import { describeError } from '../../api/describeError';
import { deletePicks, deleteRefusal } from '../../board/picks';
import { boardChanges } from '../../design/changes';
import { addWorkflow, setWorkflowField } from '../../design/edits';
import { keepMine, nameOf, pullAll, saveBoard, takeStored } from '../../design/saveBoard';
import { runPending, runWorkflow, type RunOp } from '../../operate/runWorkflow';
import { statusOf } from '../../live/liveState';
import { USER_ONLY } from '../../output/failure';
import { problemParts } from '../../output/problemLines';
import type { ToolContext, ToolDef, ToolOutcome } from '../toolTypes';
import { applyState, done, fail, linesSince, NO_ARGS, target, textOf, withOutput, WORKFLOW_ID } from './common';

const ARG = { type: 'object', properties: { workflow_id: WORKFLOW_ID }, required: ['workflow_id'], additionalProperties: false };

const newWorkflow: ToolDef = {
  name: 'new_workflow',
  description: 'Make a new triangle on free board, named `name` or untitled, untitled-2, … (version 1.0.0, no entry arrows, so it is not scheduled). It exists only on the board until the board is saved. Answers its id.',
  parameters: { type: 'object', properties: { name: { type: 'string' } }, additionalProperties: false },
  async run(ctx, args) {
    const id = ctx.newId();
    const wanted = typeof args.name === 'string' ? args.name.trim() : '';
    ctx.store.edit((b) => {
      const made = addWorkflow(b, ctx.commands.newWorkflowAt(), id);
      return wanted === '' ? made : setWorkflowField(made, id, 'name', wanted);
    });
    const name = ctx.store.state().workflows[id]?.name;
    if (!name) return fail('the board refused the new workflow (it is saving)', 'new workflow failed');
    ctx.output.log(`${name} created — it is stored only when you push`, 'ok');
    ctx.commands.focus(id);
    return done(true, `made workflow ${name} (id ${id}); it is not saved yet`, `new workflow ${name}`);
  },
};

const save: ToolDef = {
  name: 'push',
  description: "Push the whole board, all or nothing (the Push button): it pulls first (BaseAPI's changes made elsewhere merged in field by field, a dry run of the unsaved changes), stops on a conflict or a row the dry run refuses, then sends every unsaved change of every workflow, step, cache, payload and processor as drawn (free style: cycles, schema edges and payloads are checked only at Start). Deleted items (ghosts) are deleted then. The user is asked first. Read the board again afterwards: the pull may have brought in other people's changes.",
  parameters: NO_ARGS,
  async run(ctx, _args, answer) {
    const base = ctx.store.base();
    const n = boardChanges(base, ctx.store.state()).length;
    if (n === 0) return done(true, 'nothing to push: the board has no unsaved changes', 'push: nothing to push');
    if (answer === undefined) return { kind: 'ask', question: { text: `Push the board: ${n} change${n === 1 ? '' : 's'}?`, choices: ['Push', 'Cancel'] } };
    if (answer !== 'Push') return fail('the user declined', 'user declined: push');
    const before = ctx.output.lines().at(-1);
    const present = ctx.store.state();
    let made: Readonly<Record<string, string>> = {};
    let affected: readonly string[] = [];
    const r = await saveBoard(ctx.api, ctx.store, ctx.output, ctx.ghosts, (m, a) => { made = m; affected = a; });
    const lines = linesSince(ctx, before);
    const entries = lines.map((l) => ({ kind: 'output' as const, text: l.text, level: l.level, name: 'board' }));
    const said = textOf(lines, r);
    if (r === 'saved') {
      // the created rows have BaseAPI's ids now: every id read before the save that is in this map is gone
      const after = ctx.store.state();
      const ids = Object.entries(made).map(([client, id]) => {
        const name = present.workflows[client]?.name ?? present.steps[client]?.name ?? present.caches[client]?.name ?? present.assignments[client]?.name;
        return `${name ?? client}: ${client} -> ${id}`;
      });
      const wfs = affected.map((id) => `${after.workflows[id]?.name ?? id} (id ${id})`);
      return done(true, `pushed. ${said}`
        + `${ids.length ? ` New ids (client id -> BaseAPI id): ${ids.join('; ')}.` : ''}${wfs.length ? ` Affected workflows: ${wfs.join(', ')}.` : ''}`, 'pushed the board', entries);
    }
    return fail(`the board was not pushed (${r}): ${said}`, 'push failed', entries);
  },
};

/** Resolves once the workflow's pending press is cleared (confirmed by the board, or the 30 s timer): at once if it already is. */
function untilSettled(id: string): Promise<void> {
  return new Promise((resolve) => {
    if (runPending.get(id) === null) { resolve(); return; }
    const off = runPending.subscribe(() => { if (runPending.get(id) === null) { off(); resolve(); } });
  });
}

async function press(ctx: ToolContext, id: string, name: string, op: RunOp): Promise<ToolOutcome> {
  ctx.commands.focus(id);
  // waits inside withOutput so the 30 s timer's red line is part of the result
  const { value, lines, entries } = await withOutput(ctx, name, async () => {
    const r = await runWorkflow(ctx.api, ctx.store, ctx.output, ctx.live, id, op);
    if (r === 'requested') await untilSettled(id);
    return r;
  }, id);
  if (value === 'requested') {
    const want = op === 'start' ? 'running' : 'stopped';
    return statusOf(ctx.live.getState(), id) === want
      ? done(true, op === 'start' ? `start of ${name}: started, Running. ${textOf(lines)}` : `stop of ${name}: stopped, Stopped. ${textOf(lines)}`, `${op} ${name}`, entries)
      : done(true, `${op} of ${name} accepted but not confirmed after 30 s: read list_workflows. ${textOf(lines)}`, `${op} ${name}`, entries);
  }
  return fail(`${op} of ${name} did not go through: ${textOf(lines, value)}`, `${op} ${name} failed`, entries);
}

const start: ToolDef = {
  name: 'start',
  description: "Start the saved workflow in BaseAPI (what its Start button does). It runs the saved version: unsaved changes do not block it and are not run. A workflow never pushed is refused (push it first). Not undoable. The user is asked first. It first uploads the workflow's caches to L2 (up to 30 s) and is refused while the workflow runs or is being started: stop it first. Answers once the board shows it Running, or that it was not confirmed. Answers BaseAPI's refusal reason otherwise.",
  parameters: ARG,
  async run(ctx, args, answer, pin) {
    const t = target(ctx, args, 'start', answer === undefined ? undefined : pin);
    if ('out' in t) return t.out;
    // a never-saved workflow cannot be started [user, 2026-11-23 rev 2]
    if (!ctx.store.base().workflows[t.id]) return fail(`${t.name} was never pushed: push it first`, `start ${t.name} refused`);
    if (answer === undefined) return { kind: 'ask', question: { text: `Start ${t.name}?`, choices: ['Start', 'Cancel'], pin: t.id } };
    if (answer !== 'Start') return fail('the user declined', `user declined: start ${t.name}`);
    return press(ctx, t.id, t.name, 'start');
  },
};

const stop: ToolDef = {
  name: 'stop',
  description: 'Stop the workflow in BaseAPI (what its Stop button does). Answers once the board shows it Stopped; start it again only after that. Not undoable. The user is asked first.',
  parameters: ARG,
  async run(ctx, args, answer, pin) {
    const t = target(ctx, args, 'stop', answer === undefined ? undefined : pin);
    if ('out' in t) return t.out;
    if (answer === undefined) return { kind: 'ask', question: { text: `Stop ${t.name}?`, choices: ['Stop', 'Cancel'], pin: t.id } };
    if (answer !== 'Stop') return fail('the user declined', `user declined: stop ${t.name}`);
    return press(ctx, t.id, t.name, 'stop');
  },
};

const deleteWorkflow: ToolDef = {
  name: 'delete_workflow',
  description: 'Delete the workflow from the board: it becomes a ghost until Save pushes the delete (with the payloads no other workflow uses); its steps and caches stay, and Undo or Restore brings it back. Refused while it runs (or while its run state is not known). The user is asked first.',
  parameters: ARG,
  async run(ctx, args, answer, pin) {
    const t = target(ctx, args, 'delete workflow', answer === undefined ? undefined : pin);
    if ('out' in t) return t.out;
    // a running workflow is never ghosted [user, 2026-11-23]: refused before the question and again on the answer
    const refused = deleteRefusal([{ kind: 'workflow', id: t.id }], ctx.store.state(), ctx.store.base(), (wf) => statusOf(ctx.live.getState(), wf));
    if (refused.length) {
      for (const line of refused) ctx.output.log(line, 'warn');
      return fail(refused.join('; '), `delete ${t.name} refused`);
    }
    if (answer === undefined) return { kind: 'ask', question: { text: `Delete ${t.name}? It is a ghost until Save; its steps and caches stay.`, choices: ['Delete', 'Cancel'], pin: t.id } };
    if (answer !== 'Delete') return fail('the user declined', `user declined: delete ${t.name}`);
    ctx.commands.reveal([{ kind: 'workflow', id: t.id }]);
    return applyState(ctx, (b) => deletePicks(b, [{ kind: 'workflow', id: t.id }]), `delete ${t.name}`, `deleted ${t.name}: a ghost until Save (Undo brings it back)`);
  },
};

const IDS = {
  type: 'object',
  properties: { ids: { type: 'array', items: { type: 'string' }, description: 'The ids of the rows in conflict to act on (from their red lines); all of them when left out.' } },
  additionalProperties: false,
};
const idsOf = (args: unknown): string[] | undefined => {
  const v = (args as { ids?: unknown } | null)?.ids;
  return Array.isArray(v) && v.length ? v.filter((x): x is string => typeof x === 'string') : undefined;
};

/** Theirs or mine on rows in conflict [user, 2026-12-01]: always the user's choice, asked with buttons. */
function resolveTool(name: 'take_stored' | 'keep_mine'): ToolDef {
  const take = name === 'take_stored';
  return {
    name,
    description: take
      ? "For rows in conflict (a pull or push found that you and someone else changed the same thing, or a push was refused as changed elsewhere or gone): take the stored version (BaseAPI's), what the Take stored button does. On a field conflict only the conflicting fields take theirs; your other changes stay. One undoable edit. The user is asked first."
      : "For rows in conflict: keep your version (what the Keep mine button does), so the next push overwrites the stored one. A row gone from BaseAPI cannot be kept. The user is asked first.",
    parameters: IDS,
    async run(ctx, args, answer) {
      const ids = idsOf(args);
      const rows = ctx.store.stale().filter((r) => !ids || ids.includes(r.id));
      if (rows.length === 0) return fail(`nothing to resolve: no row is in conflict${ids ? ' among those ids' : ''}`, name);
      const names = rows.map((r) => nameOf([ctx.store.state(), ctx.store.base()], r.table, r.id));
      const choice = take ? 'Take stored' : 'Keep mine';
      if (answer === undefined) {
        return { kind: 'ask', question: { text: take
          ? `Take the stored ${names.join(', ')}? Your conflicting changes to ${rows.length === 1 ? 'it' : 'them'} are dropped.`
          : `Keep yours for ${names.join(', ')}? The next push overwrites the stored version.`, choices: [choice, 'Cancel'] } };
      }
      if (answer !== choice) return fail('the user declined', `user declined: ${name}`);
      const before = ctx.output.lines().at(-1);
      const act = rows.map((r) => r.id);
      await (take ? takeStored(ctx.api, ctx.store, ctx.output, act) : keepMine(ctx.api, ctx.store, ctx.output, act));
      const lines = linesSince(ctx, before);
      const entries = lines.map((l) => ({ kind: 'output' as const, text: l.text, level: l.level, name: 'board' }));
      const left = ctx.store.stale().filter((r) => act.includes(r.id));
      return left.length === 0
        ? done(true, textOf(lines, take ? 'took the stored rows' : 'kept yours'), name, entries)
        : fail(textOf(lines, `${left.length} row(s) still in conflict`), `${name} failed`, entries);
    },
  };
}

/** Pull [user, 2026-12-01]: BaseAPI's changes merged in, the unsaved changes dry-run; nothing stored, so no question. */
const pull: ToolDef = {
  name: 'pull',
  description: "Pull (the Pull button): read BaseAPI, merge what changed elsewhere into the board field by field (your unsaved changes kept), name every conflict, then dry-run your unsaved changes and name every row a push would refuse. It also reads the actual live state from BaseAPI (which workflows run, every processor's health), so run states and health are current afterwards. Stores nothing. Read the board again afterwards.",
  parameters: NO_ARGS,
  async run(ctx) {
    const before = ctx.output.lines().at(-1);
    const r = await pullAll(ctx.api, ctx.store, ctx.output, ctx.live);
    const lines = linesSince(ctx, before);
    const entries = lines.map((l) => ({ kind: 'output' as const, text: l.text, level: l.level, name: 'board' }));
    const said = textOf(lines, r === 'clean' ? 'pulled: a push would go through' : r === 'nothing' ? 'pulled: nothing to push' : `pull: ${r}`);
    return r === 'clean' || r === 'nothing' ? done(true, said, 'pulled', entries) : fail(said, `pull: ${r}`, entries);
  },
};

/** What a Start would refuse, asked of BaseAPI without starting (Save checks only the design rules) [user, 2026-11-23 rev 2]. */
const checkWorkflow: ToolDef = {
  name: 'check_workflow',
  description: "Ask BaseAPI what a Start of the saved workflow would refuse — cycles, missing steps, missing caches, schema-edge mismatches, payloads off their config schema, missing required payloads, processor liveness — without starting it. It checks the saved version: push first to check unsaved changes. It cannot check the cache upload or whether the workflow runs: only a Start reports those. Answers every problem it can check, or that there is none.",
  parameters: ARG,
  async run(ctx, args) {
    const t = target(ctx, args, 'check workflow');
    if ('out' in t) return t.out;
    if (!ctx.store.base().workflows[t.id]) return fail(`${t.name} was never pushed: push it first`, `check ${t.name} refused`);
    const r = await ctx.api.validateWorkflow(t.id);
    if (!r.ok) return fail(`could not check ${t.name}: ${describeError(r.error)}`, `check ${t.name} failed`);
    const problems = r.value.problems ?? [];
    return done(true, problems.length === 0
      ? `${t.name}: nothing a Start would refuse`
      : `${t.name}: ${problems.length} problem${problems.length === 1 ? '' : 's'} a Start would refuse: ${problems.map((p) => {
        // the same wording as Output's Start problem lines: every row named with its id [user, 2026-12-01]
        const { reason, fix, by } = problemParts(p, [ctx.store.base(), ctx.store.state()], t.id);
        return `${reason}. Fix: ${fix}${by === 'user' ? ` ${USER_ONLY}` : ''}`;
      }).join('; ')}`, `checked ${t.name}`);
  },
};

export const WORKFLOW_TOOLS: ToolDef[] = [newWorkflow, save, pull, start, stop, deleteWorkflow, resolveTool('take_stored'), resolveTool('keep_mine'), checkWorkflow];
