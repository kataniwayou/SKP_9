import type { Id } from '../model/graph';
import type { BoardState, CacheRow } from './board';
import { deepEqual } from './board';
import { changedKeys } from './changes';

/** One unsaved row in short, for the list behind Push's count [user, 2026-12-13]: one line per key of `changedKeys`. */
export interface ChangeLine {
  /** The `changedKeys` key: `step:<id>`, `cache:<id>`, ... */
  key: string;
  op: 'new' | 'changed' | 'deleted';
  kind: 'workflow' | 'step' | 'cache' | 'assignment' | 'processor' | 'schema';
  id: Id;
  name: string;
  version: string;
  /** For an assignment: its step, and the workflows that link it. */
  stepId?: Id;
  workflowIds?: Id[];
  /** What changed that a workflow runs on, in words: `next steps`, `payload`, `3 items set`, ... */
  fields: string[];
  /** What changed only on the board, in words: `moved`, `wire bends`, `cache line bends`. */
  layout: string[];
  /**
   * `workflow`: the row is new, deleted, or has a field a workflow runs on changed. `layout`: only where it sits on the
   * board changed, which changes nothing a workflow runs [user, 2026-12-13].
   */
  effect: 'workflow' | 'layout';
}

const KINDS = ['workflow', 'step', 'cache', 'assignment', 'processor', 'schema'] as const;
type Kind = (typeof KINDS)[number];
const TABLE = { workflow: 'workflows', step: 'steps', cache: 'caches', assignment: 'assignments', processor: 'processors', schema: 'schemas' } as const;
const OPS = { new: 0, changed: 1, deleted: 2 } as const;

/** Field words; a field not named here shows by its own name. */
const WORDS: Record<string, string> = {
  at: 'moved', bends: 'wire bends', cacheBends: 'cache line bends', entryBends: 'entry arrow bends',
  points: 'moved wire ends', entryPoints: 'moved entry arrow ends', cachePoints: 'moved cache line ends',
  nextStepIds: 'next steps', processorId: 'processor', entryCondition: 'entry condition',
  entryStepIds: 'entry steps', entryCrons: 'entry cron', assignmentIds: 'assignments', cacheIds: 'caches',
  stepId: 'step', sourceHash: 'source', instanceId: 'instance',
  inputSchemaId: 'input schema', outputSchemaId: 'output schema', configSchemaId: 'config schema',
};
/** The fields that only place a row on the board. */
const LAYOUT = new Set(['at', 'bends', 'cacheBends', 'entryBends', 'points', 'entryPoints', 'cachePoints']);
/** Not the row's content: the stamp and audit, and item edits (which get their own words). */
const SKIP = new Set(['id', 'updatedAt', 'createdAt', 'createdBy', 'updatedBy', 'audit', 'itemEdits']);

const trimmed = (k: string, v: unknown) =>
  k === 'entryCrons' && v ? Object.fromEntries(Object.entries(v as Record<string, string>).map(([a, b]) => [a, b.trim()])) : v;

/** The fields that differ between the two rows, in words, in the row's own field order: content apart from layout. */
function fieldWords(was: object, now: object): { fields: string[]; layout: string[] } {
  const a = was as Record<string, unknown>, b = now as Record<string, unknown>;
  const out = { fields: [] as string[], layout: [] as string[] };
  for (const k of [...new Set([...Object.keys(b), ...Object.keys(a)])]) {
    if (SKIP.has(k)) continue;
    if (!deepEqual(trimmed(k, a[k]) ?? null, trimmed(k, b[k]) ?? null)) (LAYOUT.has(k) ? out.layout : out.fields).push(WORDS[k] ?? k);
  }
  return out;
}

function itemWords(c: CacheRow): string[] {
  const set = Object.keys(c.itemEdits.set).length, removed = c.itemEdits.removed.length;
  const out: string[] = [];
  if (set) out.push(`${set} item${set === 1 ? '' : 's'} set`);
  if (removed) out.push(`${removed} item${removed === 1 ? '' : 's'} removed`);
  return out;
}

/** Every unsaved row as a line, exactly the rows Push's count counts: workflow changes first, then by kind, op and name. */
export function changeLines(base: BoardState, cur: BoardState, keys: ReadonlySet<string> = changedKeys(base, cur)): ChangeLine[] {
  const lines: ChangeLine[] = [];
  for (const key of keys) {
    const i = key.indexOf(':');
    const kind = key.slice(0, i) as Kind, id = key.slice(i + 1);
    const t = TABLE[kind];
    const was = base[t][id] as { name: string; version: string } | undefined;
    const now = cur[t][id] as { name: string; version: string; updatedAt: string | null } | undefined;
    const row = (now ?? was)!;
    const op: ChangeLine['op'] = !now ? 'deleted' : !was && now.updatedAt === null && kind !== 'processor' ? 'new' : 'changed';
    let fields: string[] = [], layout: string[] = [];
    if (op === 'changed') {
      if (was) ({ fields, layout } = fieldWords(was, now!));
      if (kind === 'cache') fields.push(...itemWords(now as unknown as CacheRow));
    } else if (op === 'new' && kind === 'cache') fields = itemWords(now as unknown as CacheRow);
    // only a changed row whose every difference is layout is layout only; one with no difference found is a content change
    const effect = op === 'changed' && fields.length === 0 && layout.length > 0 ? 'layout' : 'workflow';
    const line: ChangeLine = { key, op, kind, id, name: row.name, version: row.version, fields, layout, effect };
    if (kind === 'assignment') {
      line.stepId = (row as unknown as { stepId: Id }).stepId;
      const wf = new Set<Id>();
      for (const w of [...Object.values(cur.workflows), ...Object.values(base.workflows)]) if (w.assignmentIds.includes(id)) wf.add(w.id);
      line.workflowIds = [...wf];
    }
    lines.push(line);
  }
  return lines.sort((a, b) => (a.effect === b.effect ? 0 : a.effect === 'workflow' ? -1 : 1) || KINDS.indexOf(a.kind) - KINDS.indexOf(b.kind) || OPS[a.op] - OPS[b.op] || a.name.localeCompare(b.name));
}
