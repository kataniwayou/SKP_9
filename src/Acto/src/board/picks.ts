import type { LiveStatus } from '../api/liveStatus';
import type { BoardState } from '../design/board';
import { deleteCaches, deleteSteps, removeEntries, removeWires, unlinkCaches, withoutWorkflow } from '../design/edits';
import { schemaStates } from '../design/schemaStates';
import type { Id } from '../model/graph';
import type { Pick } from './selection';

export type { Pick };

/** A stable key of a pick, one per thing. */
export function pickKey(p: Pick): string {
  switch (p.kind) {
    case 'workflow': return `wf:${p.id}`;
    case 'step': return `st:${p.id}`;
    case 'cache': return `ca:${p.id}`;
    case 'wire': return `wi:${p.from}>${p.to}`;
    case 'entry': return `en:${p.workflowId}:${p.stepId}`;
    case 'cacheLink': return `cl:${p.workflowId}:${p.cacheId}`;
    case 'schema': return `sc:${p.id}`;
    case 'processor': return `pr:${p.id}`;
    case 'ghost': return `gh:${p.key}`;
  }
}

export function togglePick(picks: readonly Pick[], p: Pick): Pick[] {
  const k = pickKey(p);
  return picks.some((x) => pickKey(x) === k) ? picks.filter((x) => pickKey(x) !== k) : [...picks, p];
}

export const lastPick = (picks: readonly Pick[]): Pick | null => picks[picks.length - 1] ?? null;

const exists = (b: BoardState, p: Pick): boolean => {
  switch (p.kind) {
    case 'workflow': return !!b.workflows[p.id];
    case 'step': return !!b.steps[p.id];
    case 'cache': return !!b.caches[p.id];
    case 'wire': return !!b.steps[p.from]?.nextStepIds.includes(p.to);
    case 'entry': return !!b.workflows[p.workflowId]?.entryStepIds.includes(p.stepId);
    case 'cacheLink': return !!b.workflows[p.workflowId]?.cacheIds.includes(p.cacheId);
    case 'schema': return !!b.schemas[p.id];
    case 'processor': return !!b.processors[p.id];
    case 'ghost': return true; // a ghost's life is decided elsewhere
  }
};

/**
 * Whether BaseAPI holds the picked thing (it is in the base): only then is Remove offered [user, 2026-12-17]. A ghost, a
 * processor (never deleted) and a schema that is not an orphan are not removable.
 */
export function heldByBase(p: Pick, base: BoardState): boolean {
  if (p.kind === 'ghost' || p.kind === 'processor') return false;
  if (p.kind === 'schema') return !!base.schemas[p.id] && schemaStates(base)[p.id] === 'orphan';
  return exists(base, p);
}

const nameOfStep = (b: BoardState, id: Id) => b.steps[id]?.name ?? id;
const nameOfWf = (b: BoardState, id: Id) => b.workflows[id]?.name ?? id;
/** "step fetch-orders", "the wire a → b", ... */
function pickLabel(p: Pick, b: BoardState): string {
  switch (p.kind) {
    case 'workflow': return `workflow ${nameOfWf(b, p.id)}`;
    case 'step': return `step ${nameOfStep(b, p.id)}`;
    case 'cache': return `cache ${b.caches[p.id]?.name ?? p.id}`;
    case 'schema': return `schema ${b.schemas[p.id]?.name ?? p.id}`;
    case 'wire': return `the wire ${nameOfStep(b, p.from)} → ${nameOfStep(b, p.to)}`;
    case 'entry': return `the entry arrow ${nameOfWf(b, p.workflowId)} → ${nameOfStep(b, p.stepId)}`;
    case 'cacheLink': return `the cache line ${nameOfWf(b, p.workflowId)} ⇢ ${b.caches[p.cacheId]?.name ?? p.cacheId}`;
    case 'processor': return `processor ${b.processors[p.id]?.name ?? p.id}`;
    case 'ghost': return 'a ghost';
  }
}
const count = (n: number, one: string, many = `${one}s`) => (n === 1 ? `${one}` : `${n} ${many}`);
const listing = (parts: string[]) => (parts.length <= 1 ? parts.join('') : `${parts.slice(0, -1).join(', ')} and ${parts[parts.length - 1]}`);
/** What goes with a lone pick that BaseAPI holds as rows of their own or on its neighbours: "wire, 2 entry arrows and 2 payloads". */
function goesWith(p: Pick, b: BoardState): string[] {
  const parts: string[] = [];
  if (p.kind === 'step') {
    const wires = (b.steps[p.id]?.nextStepIds.length ?? 0) + Object.values(b.steps).filter((s) => s.nextStepIds.includes(p.id)).length;
    const entries = Object.values(b.workflows).filter((w) => w.entryStepIds.includes(p.id)).length;
    const payloads = Object.values(b.assignments).filter((a) => a.stepId === p.id).length;
    if (wires) parts.push(count(wires, 'wire'));
    if (entries) parts.push(count(entries, 'entry arrow'));
    if (payloads) parts.push(count(payloads, 'payload'));
  } else if (p.kind === 'cache') {
    const lines = Object.values(b.workflows).filter((w) => w.cacheIds.includes(p.id)).length;
    if (lines) parts.push(count(lines, 'cache line'));
  } else if (p.kind === 'workflow') {
    const w = b.workflows[p.id];
    const own = (w?.assignmentIds ?? []).filter((a) => !Object.values(b.workflows).some((o) => o.id !== p.id && o.assignmentIds.includes(a))).length;
    if (own) parts.push(count(own, 'payload'));
  }
  return parts;
}

/** How many picks the selection bar's Remove question names; the rest are counted, the Inspector lists them all. */
export const QUESTION_NAMES = 3;

/**
 * The toolbar's question before a Remove [user, 2026-12-17]. Several picks name the first 3 and count the rest: a question
 * naming every pick ran the selection bar off the board, Remove · Cancel with it [user, 2026-12-20].
 */
export function removeQuestion(picks: readonly Pick[], b: BoardState): string {
  if (picks.length > 1) {
    const named = picks.slice(0, QUESTION_NAMES).map((p) => pickLabel(p, b)).join(', ');
    const more = picks.length > QUESTION_NAMES ? ` and ${picks.length - QUESTION_NAMES} more` : '';
    return `Remove these ${picks.length} items from BaseAPI now (${named}${more})? What goes with them goes too. This cannot be undone.`;
  }
  const p = picks[0]!;
  const parts = goesWith(p, b);
  // one thing (no count) goes; a count or a list go
  const one = parts.length === 1 && !/^\d/.test(parts[0]!);
  const along = parts.length ? ` Its ${listing(parts)} ${one ? 'goes' : 'go'} too.` : '';
  return `Remove ${pickLabel(p, b)} from BaseAPI now?${along} This cannot be undone.`;
}

/** Output's line once a Remove went through. */
export function removedLine(picks: readonly Pick[], b: BoardState): string {
  const parts = picks.length === 1 ? goesWith(picks[0]!, b) : [];
  return `Removed ${picks.map((p) => pickLabel(p, b)).join(', ')} from BaseAPI${parts.length ? `, with its ${listing(parts)}` : ''}`;
}

/** The picks whose thing is still on the board, in order. */
export const livePicks = (picks: readonly Pick[], b: BoardState): Pick[] => picks.filter((p) => exists(b, p));

/**
 * Why a Delete of these picks must not happen: one line per picked workflow that runs, or whose run state is not known
 * (a running workflow cannot be deleted, so it is never ghosted [user, 2026-11-23]). Empty: the Delete may go. A workflow
 * not in `base` was never saved, so it cannot run.
 */
export function deleteRefusal(picks: readonly Pick[], b: BoardState, base: BoardState, status: (wf: Id) => LiveStatus): string[] {
  return picks.flatMap((p) => {
    if (p.kind !== 'workflow' || !base.workflows[p.id]) return [];
    const name = b.workflows[p.id]?.name ?? base.workflows[p.id]!.name;
    const s = status(p.id);
    if (s === 'stopped') return [];
    return [s === 'running' ? `${name} is running — stop it first` : `can't tell whether ${name} is running — try again`];
  });
}

/**
 * Delete of picked orphan schemas (every other schema, and every processor, is left), workflows, steps, caches, wires, entry arrows and cache lines as one board state (one history step):
 * the links first, then the workflows (with the assignments only they link), the steps (with their wires, entry arrows
 * and payloads) and the caches (with their lines). Every delete is a ghost until Save [user, 2026-11-23]; a running
 * workflow is refused before this (deleteRefusal).
 */
export function deletePicks(b: BoardState, picks: readonly Pick[]): BoardState {
  const wires: [string, string][] = [];
  const entries: [string, string][] = [];
  const links: [string, string][] = [];
  const steps: string[] = [];
  const caches: string[] = [];
  const workflows: string[] = [];
  const states = schemaStates(b);
  const schemas = new Set<string>();
  for (const p of picks) {
    if (p.kind === 'wire') wires.push([p.from, p.to]);
    else if (p.kind === 'entry') entries.push([p.workflowId, p.stepId]);
    else if (p.kind === 'cacheLink') links.push([p.workflowId, p.cacheId]);
    else if (p.kind === 'step') steps.push(p.id);
    else if (p.kind === 'cache') caches.push(p.id);
    else if (p.kind === 'workflow') workflows.push(p.id);
    else if (p.kind === 'schema' && states[p.id] === 'orphan') schemas.add(p.id); // only an orphan is deleted; processors never
  }
  let s = b;
  if (wires.length) s = removeWires(s, wires);
  if (entries.length) s = removeEntries(s, entries);
  if (links.length) s = unlinkCaches(s, links);
  for (const wf of workflows) s = withoutWorkflow(s, wf);
  if (steps.length) s = deleteSteps(s, steps);
  if (caches.length) s = deleteCaches(s, caches);
  if (schemas.size) s = { ...s, schemas: Object.fromEntries(Object.entries(s.schemas).filter(([id]) => !schemas.has(id))) };
  return s;
}
