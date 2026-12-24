import type { Id, Processor, Schema } from '../model/graph';
import type { Point } from '../model/geometry';
import { reachableStepIds } from '../model/reachability';

/** The board is a plain mirror of BaseAPI's rows. updatedAt null = created on the board, not saved yet. */
/** Read-only audit fields as BaseAPI sent them (null on a row made on the board); shown under "show all", never sent. */
/**
 * Where a line leaves and enters, by connection point: `from` on the line's start item, `to` on its end item. A card has
 * sides 0-3, the workflow circle points 0-11; an absent end is the natural side (chosen by where the other end stands).
 */
export interface LinePoints { from?: number; to?: number }
export interface RowAudit { createdAt: string | null; createdBy: string | null; updatedBy: string | null }
export interface StepRow extends RowAudit {
  id: Id; name: string; version: string; description: string | null; processorId: Id | null;
  nextStepIds: Id[]; entryCondition: number; at: Point | null; updatedAt: string | null;
  /**
   * The bent outgoing wires, by the step each leads into: how far the wire's middle is pulled from its natural curve.
   * Absent (a step drawn here, an older draft) is the same as none. A bend may outlive its wire in the draft, so
   * restoring a deleted wire's ghost brings its bend back; Save sends only the bends of wires that exist.
   */
  bends?: Record<Id, Point>;
  /** The connection points of the outgoing wires, by the step each leads into; kept like `bends` (may outlive the wire in the draft). */
  points?: Record<Id, LinePoints>;
}
/** The unsaved item changes of a cache: pairs to set (added or overwritten) and keys to remove. */
export interface ItemEdits { set: Record<string, string>; removed: string[] }
export interface CacheRow extends RowAudit {
  id: Id; name: string; version: string; description: string | null; root: string;
  /** How many items the server holds, and this session's unsaved changes to them. */
  itemCount: number; itemEdits: ItemEdits;
  at: Point | null; updatedAt: string | null;
}
export interface WorkflowRow extends RowAudit {
  id: Id; name: string; version: string; description: string | null;
  entryStepIds: Id[]; assignmentIds: Id[]; cacheIds: Id[]; at: Point | null; updatedAt: string | null;
  /** The cron of an entry arrow, by entry step; only the entries that run on their own cron have a key. */
  entryCrons: Record<Id, string>;
  /**
   * The bent cache lines, by cache: how far the line's middle is pulled from its natural curve. As a step's bends:
   * absent is none, a bend may outlive its line in the draft (a restored ghost gets it back), Save sends only the
   * bends of lines that exist.
   */
  cacheBends?: Record<Id, Point>;
  /** The bent entry arrows, by entry step [user, 2026-12-23: the not-scheduled arrow did not bend]: as cacheBends. */
  entryBends?: Record<Id, Point>;
  /** The connection points of the entry arrows, by entry step, and of the cache lines, by cache; kept like the bends. */
  entryPoints?: Record<Id, LinePoints>;
  cachePoints?: Record<Id, LinePoints>;
}
export interface AssignmentRow extends RowAudit {
  id: Id; stepId: Id; name: string; version: string; description: string | null; payload: string;
  updatedAt: string | null;
}
export interface ProcessorRow extends Processor { updatedAt: string; at: Point | null }
export interface SchemaRow extends Schema { updatedAt: string | null; at: Point | null }

export interface BoardState {
  workflows: Record<Id, WorkflowRow>;
  steps: Record<Id, StepRow>;
  caches: Record<Id, CacheRow>;
  assignments: Record<Id, AssignmentRow>;
  processors: Record<Id, ProcessorRow>;
  schemas: Record<Id, SchemaRow>;
}

export type Edit = { state: BoardState } | { refused: string };
export type ItemRef = { kind: 'step' | 'cache' | 'workflow' | 'schema' | 'processor'; id: Id };

/** Steps reachable from the workflow's entry steps over the wires. */
export function reachOf(b: BoardState, workflowId: Id): Set<Id> {
  const wf = b.workflows[workflowId];
  if (!wf) return new Set();
  return new Set(reachableStepIds(wf.entryStepIds, new Map(Object.entries(b.steps))));
}

export function deepEqual(a: unknown, b: unknown): boolean {
  if (a === b) return true;
  if (typeof a !== 'object' || typeof b !== 'object' || !a || !b) return false;
  if (Array.isArray(a) !== Array.isArray(b)) return false;
  const ka = Object.keys(a);
  const kb = Object.keys(b);
  if (ka.length !== kb.length) return false;
  return ka.every((k) => k in b && deepEqual((a as Record<string, unknown>)[k], (b as Record<string, unknown>)[k]));
}

/** The audit fields of a row made on the board. */
export const NO_AUDIT: RowAudit = { createdAt: null, createdBy: null, updatedBy: null };

export type Slot = 'input' | 'output' | 'config';
export interface SchemaCopy { id: Id; name: string; version: string; description: string | null; definition: string }
/** The processor field that holds a slot's schema id (the same keys WorkflowStudio sends). */
export const SLOT_FIELD: Readonly<Record<Slot, 'inputSchemaId' | 'outputSchemaId' | 'configSchemaId'>> = {
  input: 'inputSchemaId', output: 'outputSchemaId', config: 'configSchemaId',
};
