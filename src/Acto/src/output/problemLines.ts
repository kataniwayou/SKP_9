import type { BoardState } from '../design/board';
import type { BoardTable } from '../design/changes';
import { reachOf } from '../design/board';
import type { Id } from '../model/graph';
import { refText, type FailRef } from './failure';

/**
 * Precise failure wording [user, 2026-12-01]: a line names every row it is about by kind, name, version and id, and says
 * where the problem comes from (which processor, which schema, which field), never a generic title. BaseAPI's problems
 * carry ids only; the board holds the rows, so the names come from it. A row not on the board keeps its id alone and is
 * said to be missing — a name is never guessed.
 */

const KIND: Record<BoardTable, string> = {
  workflows: 'workflow', steps: 'step', caches: 'cache', assignments: 'payload', processors: 'processor', schemas: 'schema',
};
const TABLES = Object.keys(KIND) as BoardTable[];

type Row = { id: Id; name?: string; version?: string };

function rowIn(boards: readonly BoardState[], table: BoardTable, id: Id): Row | undefined {
  for (const b of boards) {
    const r = (b[table] as Record<Id, Row>)[id];
    if (r) return r;
  }
  return undefined;
}

/** The row as a line names it: `<kind> <name> <version> [id <id>]`; not on the board: `<kind> [id <id>] (not on the board)`. */
export function named(boards: readonly BoardState[], table: BoardTable, id: Id): string {
  const r = rowIn(boards, table, id);
  if (!r?.name) return `${KIND[table]} [id ${id}] (not on the board)`;
  return refText({ kind: KIND[table], name: r.name, version: r.version ?? null, id } satisfies FailRef);
}

const GUID = /'?\b([0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12})\b'?/gi;

/**
 * BaseAPI's own text with every id of a row on the board replaced by that row as a line names it. An id inside an
 * `[id …]` mark already is left alone, and so is an id the board does not hold.
 */
export function withRefs(text: string, boards: readonly BoardState[]): string {
  return text.replace(GUID, (whole, id: string, at: number, all: string) => {
    if (all.slice(Math.max(0, at - 4), at) === '[id ') return whole;
    for (const t of TABLES) {
      if (!rowIn(boards, t, id)?.name) continue;
      const full = named(boards, t, id);
      // "Step '<id>'" reads "Step fetch 1.0.0 [id …]", not "Step step fetch …"
      const before = all.slice(0, at).toLowerCase();
      const kindBefore = before.endsWith(`${KIND[t]} `) || (t === 'assignments' && before.endsWith('assignment '));
      return kindBefore ? full.slice(KIND[t].length + 1) : full;
    }
    return whole;
  });
}

/** A start problem as BaseAPI's workflow check and refused start give it. */
export interface StartProblem { gate?: string | null; title?: string | null; detail?: string | null; offending?: unknown }

/** The gates only the Start itself raises: Validate never reports them, so a refused Start's own line is the only one. */
export const START_ONLY_GATES = ['cacheUpload', 'workflowRunning'] as const;

/** A cacheUpload problem becomes one problem per cache it lists, so each cache gets its own line; any other stays whole. */
export function splitStartProblem(p: StartProblem): StartProblem[] {
  if (p.gate !== 'cacheUpload') return [p];
  const o = (p.offending && typeof p.offending === 'object' ? p.offending : {}) as Record<string, unknown>;
  if (!Array.isArray(o.caches) || o.caches.length === 0) return [p];
  return o.caches.map((c) => ({ ...p, offending: { workflowId: o.workflowId, caches: [c] } }));
}

export interface ProblemParts { reason: string; fix: string; by?: 'user' }

const AGAIN = 'push, then start the workflow again';
const str = (v: unknown): string | null => (typeof v === 'string' && v ? v : null);
const strs = (v: unknown): string[] => (Array.isArray(v) ? v.filter((x): x is string => typeof x === 'string') : []);

/**
 * The reason and fix of one start problem, worded from the board. `boards` lists the stored board first (the check is of
 * the saved workflow), then the board as drawn.
 */
export function problemParts(p: StartProblem, boards: readonly BoardState[], workflowId: Id): ProblemParts {
  const o = (p.offending && typeof p.offending === 'object' ? p.offending : {}) as Record<string, unknown>;
  const step = (id: Id) => named(boards, 'steps', id);
  const processorOf = (stepId: Id): Id | null => (rowIn(boards, 'steps', stepId) as { processorId?: Id | null } | undefined)?.processorId ?? null;
  const proc = (id: Id | null) => (id ? named(boards, 'processors', id) : 'no processor');
  const slot = (procId: Id | null, key: 'inputSchemaId' | 'outputSchemaId' | 'configSchemaId'): Id | null =>
    procId ? (rowIn(boards, 'processors', procId) as Record<string, Id | null> | undefined)?.[key] ?? null : null;
  const schema = (id: Id | null) => (id ? named(boards, 'schemas', id) : 'no schema');
  /** "the config schema x 1.0.0 [id …] of processor p …"; a processor whose config slot the board does not hold: "the config schema of processor p …". */
  const configOf = (pid: Id | null) => { const c = slot(pid, 'configSchemaId'); return `the config ${c ? schema(c) : 'schema'} of ${proc(pid)}`; };
  const fallback = (): ProblemParts => ({
    reason: withRefs([p.title, p.detail].filter(Boolean).join(': ') || p.gate || 'problem', boards),
    fix: `correct what the reason names, ${AGAIN}`,
  });

  switch (p.gate) {
    case 'cycle': {
      const chain = strs(o.stepChain);
      if (chain.length === 0) return fallback();
      return {
        reason: `its steps run in a loop: ${chain.map(step).join(' → ')}`,
        fix: `delete one wire of that loop, ${AGAIN}`,
      };
    }
    case 'missingStep': {
      const parent = str(o.parentStepId), child = str(o.missingChildId);
      if (!parent || !child) return fallback();
      return {
        reason: `${step(parent)} has a wire to step [id ${child}], which BaseAPI does not have`,
        fix: `delete that wire from ${step(parent)}, or restore the step it leads to; ${AGAIN}`,
      };
    }
    case 'schemaEdge': {
      const parent = str(o.parentStepId), child = str(o.childStepId);
      if (!parent || !child) return fallback();
      const pp = processorOf(parent), cp = processorOf(child);
      const out = slot(pp, 'outputSchemaId'), inn = slot(cp, 'inputSchemaId');
      return {
        reason: `on the wire ${step(parent)} → ${step(child)}, ${proc(pp)} outputs ${schema(out)} but ${proc(cp)} takes ${schema(inn)}`,
        fix: `wire ${step(child)} after a step whose processor outputs ${schema(inn)}, or give it a processor that takes ${schema(out)}; ${AGAIN}`,
      };
    }
    case 'payloadConfigSchema': {
      const aid = str(o.assignmentId);
      if (!aid) return fallback();
      const a = rowIn(boards, 'assignments', aid) as { stepId?: Id } | undefined;
      const sid = a?.stepId ?? null;
      const pid = sid ? processorOf(sid) : null;
      const cfg = slot(pid, 'configSchemaId');
      const errors = strs(o.errors).map((e) => withRefs(e, boards));
      const where = sid ? ` on ${step(sid)}` : '';
      const against = pid ? configOf(pid) : 'its config schema';
      return {
        reason: `${named(boards, 'assignments', aid)}${where} does not fit ${against}${errors.length ? `: ${errors.join('; ')}` : ''}`,
        fix: sid ? `correct that payload on ${step(sid)} so it fits ${cfg ? `the config ${schema(cfg)}` : 'its config schema'}; ${AGAIN}` : `correct that payload so it fits its config schema; ${AGAIN}`,
      };
    }
    case 'missingPayload': {
      const sid = str(o.stepId);
      if (!sid) return fallback();
      const required = strs(o.required);
      const pid = processorOf(sid);
      const keys = required.length ? required.join(', ') : 'its required fields';
      return {
        reason: `${step(sid)} has no payload in this workflow, but ${configOf(pid)} requires: ${keys}`,
        fix: `add a payload on ${step(sid)} in this workflow with ${keys}; ${AGAIN}`,
      };
    }
    case 'processorLiveness': {
      const pid = str(o.procId);
      if (!pid) return fallback();
      const reach = [...boards.flatMap((b) => (b.workflows[workflowId] ? [...reachOf(b, workflowId)] : []))];
      const steps = [...new Set(reach)].filter((s) => processorOf(s) === pid).map(step);
      const reason = str(o.reason);
      return {
        reason: `${proc(pid)}${steps.length ? `, run by ${steps.join(', ')},` : ''} is not live${reason ? `: ${reason}` : ''}`,
        fix: `get that processor's pod running and healthy, then start the workflow again`,
        by: 'user',
      };
    }
    case 'missingCache': {
      const ids = strs(o.cacheIds);
      if (ids.length === 0) return fallback();
      return {
        reason: `it is bound to ${ids.map((id) => named(boards, 'caches', id)).join(', ')}, which BaseAPI does not have`,
        fix: `unbind that cache from the workflow; ${AGAIN}`,
      };
    }
    case 'cacheUpload': {
      const c = (Array.isArray(o.caches) ? o.caches[0] : null) as Record<string, unknown> | null;
      const cid = str(c?.cacheId);
      if (!c || !cid) return fallback();
      const reason = str(c.reason) ?? '';
      const oom = reason.startsWith('Redis refused the write: out of memory');
      return {
        reason: `${named(boards, 'caches', cid)} did not upload to L2: ${String(c.written)} of ${String(c.expected)} items written; ${reason}`,
        fix: oom ? 'free Redis memory or shrink the cache, then start the workflow again' : 'start the workflow again',
        ...(oom ? { by: 'user' as const } : {}),
      };
    }
    case 'noEntryStep':
      return { reason: 'it has no entry step: no arrow leads from the workflow to a step', fix: `draw an entry arrow from the workflow to its first step; ${AGAIN}` };
    case 'workflowDeleting':
      return { reason: 'it is being deleted', fix: 'nothing to start: wait for the delete to finish', by: 'user' };
    case 'workflowRunning':
      // the same gate answers a start already under way: BaseAPI's detail tells them apart
      if (/is being started already/.test(p.detail ?? '')) return { reason: 'it is being started already', fix: 'wait for that start to finish', by: 'user' };
      return { reason: 'it is running', fix: 'stop it first, then try again' };
    default:
      return fallback();
  }
}
