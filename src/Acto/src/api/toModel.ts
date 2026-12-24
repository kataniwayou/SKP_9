import type { Audit, Cache, Processor, Schema, Step, Workflow } from '../model/graph';
import type { Point } from '../model/geometry';
import type { AssignmentRow, CacheRow, LinePoints, RowAudit, ProcessorRow, SchemaRow, StepRow, WorkflowRow } from '../design/board';
import type { AssignmentReadDto, CacheReadDto, ProcessorReadDto, SchemaReadDto, StepReadDto, WorkflowReadDto } from './types';

// The generated DTO types mark almost every field optional (see api/types.ts). These helpers state
// once what the server actually guarantees, so the model never carries undefined.

function required(value: string | null | undefined, field: string): string {
  if (value === null || value === undefined || value === '') throw new Error(`The server sent no ${field}.`);
  return value;
}
const text = (value: string | null | undefined): string => value ?? '';
const optional = (value: string | null | undefined): string | null => value ?? null;
const list = (value: (string | null | undefined)[] | null | undefined): string[] =>
  (value ?? []).filter((v): v is string => typeof v === 'string' && v !== '');

type Audited = { createdAt?: string; createdBy?: string | null; updatedAt?: string; updatedBy?: string | null };
const audit = (dto: Audited): Audit => ({
  createdAt: text(dto.createdAt), createdBy: optional(dto.createdBy),
  updatedAt: text(dto.updatedAt), updatedBy: optional(dto.updatedBy),
});

export function workflowFromDto(dto: WorkflowReadDto): Workflow {
  return {
    id: required(dto.id, 'workflow id'),
    name: text(dto.name),
    version: text(dto.version),
    description: optional(dto.description),
    entryStepIds: list(dto.entryStepIds),
    assignmentIds: list(dto.assignmentIds),
    cacheIds: list(dto.cacheIds),
    updatedAt: text(dto.updatedAt),
    audit: audit(dto),
  };
}

export function stepFromDto(dto: StepReadDto): Step {
  return {
    id: required(dto.id, 'step id'),
    name: text(dto.name),
    version: text(dto.version),
    description: optional(dto.description),
    processorId: text(dto.processorId),
    nextStepIds: list(dto.nextStepIds),
    entryCondition: typeof dto.entryCondition === 'number' ? dto.entryCondition : 0,
    updatedAt: text(dto.updatedAt),
    audit: audit(dto),
  };
}

export function processorFromDto(dto: ProcessorReadDto): Processor {
  return {
    id: required(dto.id, 'processor id'),
    name: text(dto.name),
    version: text(dto.version),
    description: optional(dto.description),
    sourceHash: text(dto.sourceHash),
    instanceId: optional(dto.instanceId),
    inputSchemaId: optional(dto.inputSchemaId),
    outputSchemaId: optional(dto.outputSchemaId),
    configSchemaId: optional(dto.configSchemaId),
    audit: audit(dto),
  };
}

export function schemaFromDto(dto: SchemaReadDto): Schema {
  return {
    id: required(dto.id, 'schema id'), name: text(dto.name), version: text(dto.version),
    description: optional(dto.description), definition: optional(dto.definition), audit: audit(dto),
  };
}

export function cacheFromDto(dto: CacheReadDto): Cache {
  return {
    id: required(dto.id, 'cache id'), name: text(dto.name), version: text(dto.version),
    description: optional(dto.description), root: text(dto.root), itemCount: dto.itemCount ?? 0, audit: audit(dto),
  };
}

// ---- The board's rows (design/board.ts): a plain mirror of BaseAPI's CRUD lists ----

/** A card's location: both coordinates or none. */
function atOf(dto: { boardX?: number | null; boardY?: number | null }): Point | null {
  return typeof dto.boardX === 'number' && typeof dto.boardY === 'number' ? { x: dto.boardX, y: dto.boardY } : null;
}
/** updatedAt exactly as received: it is the concurrency stamp sent back on Save. */
const stamp = (dto: { updatedAt?: string }): string => text(dto.updatedAt);
/** The read-only audit fields a row keeps for "show all" (never sent back). */
const rowAudit = (dto: Audited): RowAudit => ({
  createdAt: optional(dto.createdAt), createdBy: optional(dto.createdBy), updatedBy: optional(dto.updatedBy),
});

export function workflowRowFromDto(dto: WorkflowReadDto): WorkflowRow {
  return {
    id: required(dto.id, 'workflow id'), name: text(dto.name), version: text(dto.version), description: optional(dto.description),
    entryStepIds: list(dto.entryStepIds), assignmentIds: list(dto.assignmentIds),
    cacheIds: list(dto.cacheIds), entryCrons: { ...(dto.entryCrons ?? {}) }, at: atOf(dto), updatedAt: stamp(dto), ...rowAudit(dto),
    cacheBends: cacheBendsOf(dto.cacheBends), entryBends: entryBendsOf(dto.entryBends),
    entryPoints: pointsOf(dto.entryPoints, 'stepId', 11, 3), cachePoints: pointsOf(dto.cachePoints, 'cacheId', 11, 3),
  };
}

export function stepRowFromDto(dto: StepReadDto): StepRow {
  return {
    id: required(dto.id, 'step id'), name: text(dto.name), version: text(dto.version), description: optional(dto.description),
    processorId: dto.processorId ? dto.processorId : null, nextStepIds: list(dto.nextStepIds),
    entryCondition: typeof dto.entryCondition === 'number' ? dto.entryCondition : 0, at: atOf(dto), updatedAt: stamp(dto), ...rowAudit(dto),
    bends: bendsOf(dto.wireBends), points: pointsOf(dto.wirePoints, 'nextStepId', 3, 3),
  };
}

/**
 * The stored connection points of a line list, keyed by the id each entry names; an entry with no id, an end that is
 * outside its item's points (a card has sides 0-3, the workflow circle points 0-11), or no end at all is skipped (the server sends only lines with a point, so a bare entry is malformed).
 */
function pointsOf<K extends string>(list: ({ from?: number | null; to?: number | null } & Partial<Record<K, string>>)[] | null | undefined, key: K, maxFrom: number, maxTo: number): Record<string, LinePoints> {
  const out: Record<string, LinePoints> = {};
  const end = (v: unknown, max: number) => typeof v === 'number' && Number.isInteger(v) && v >= 0 && v <= max;
  for (const p of list ?? []) {
    const id = p[key];
    if (!id) continue;
    const bad = (p.from != null && !end(p.from, maxFrom)) || (p.to != null && !end(p.to, maxTo));
    if (bad || (p.from == null && p.to == null)) continue;
    out[id] = { ...(p.from != null ? { from: p.from } : {}), ...(p.to != null ? { to: p.to } : {}) };
  }
  return out;
}

/** A workflow's stored cache-line bends, keyed by cache; a malformed entry is skipped. */
function cacheBendsOf(list: WorkflowReadDto['cacheBends']): Record<string, Point> {
  const out: Record<string, Point> = {};
  for (const c of list ?? []) {
    if (c.cacheId && typeof c.x === 'number' && typeof c.y === 'number') out[c.cacheId] = { x: c.x, y: c.y };
  }
  return out;
}

/** A workflow's stored entry-arrow bends, keyed by entry step; a malformed entry is skipped. */
function entryBendsOf(list: WorkflowReadDto['entryBends']): Record<string, Point> {
  const out: Record<string, Point> = {};
  for (const e of list ?? []) {
    if (e.stepId && typeof e.x === 'number' && typeof e.y === 'number') out[e.stepId] = { x: e.x, y: e.y };
  }
  return out;
}

/** The stored bends, keyed by the step each wire leads into; a malformed entry is skipped. */
function bendsOf(list: StepReadDto['wireBends']): Record<string, Point> {
  const out: Record<string, Point> = {};
  for (const w of list ?? []) {
    if (w.nextStepId && typeof w.x === 'number' && typeof w.y === 'number') out[w.nextStepId] = { x: w.x, y: w.y };
  }
  return out;
}

export function cacheRowFromDto(dto: CacheReadDto): CacheRow {
  return {
    id: required(dto.id, 'cache id'), name: text(dto.name), version: text(dto.version), description: optional(dto.description),
    root: text(dto.root), itemCount: dto.itemCount ?? 0, itemEdits: { set: {}, removed: [] }, at: atOf(dto), updatedAt: stamp(dto), ...rowAudit(dto),
  };
}

export function assignmentRowFromDto(dto: AssignmentReadDto): AssignmentRow {
  return {
    id: required(dto.id, 'assignment id'), stepId: text(dto.stepId), name: text(dto.name), version: text(dto.version),
    description: optional(dto.description), payload: text(dto.payload), updatedAt: stamp(dto), ...rowAudit(dto),
  };
}

export function processorRowFromDto(dto: ProcessorReadDto): ProcessorRow {
  return { ...processorFromDto(dto), at: atOf(dto), updatedAt: stamp(dto) };
}

export function schemaRowFromDto(dto: SchemaReadDto): SchemaRow {
  return { ...schemaFromDto(dto), at: atOf(dto), updatedAt: stamp(dto) };
}
