import type { Id } from '../model/graph';
import type { BoardState } from '../design/board';
import { schemaStates, type SchemaState } from '../design/schemaStates';

/** Where the Show state is remembered, per browser. */
const KEY = 'acto.shown';
/** The Schemas toggle's old key [2026-11-26]; '1' migrates to every schema ticked. */
const OLD_KEY = 'acto.schemas';

/** The "workflow" that holds the steps no workflow reaches; hidden by id like a workflow. */
export const NO_WORKFLOW = 'no-workflow';

/**
 * What the board shows: workflows are shown unless hidden, schemas are hidden unless ticked. A cache is shown unless
 * hidden, and then only while its workflows let it be drawn: its own tick only hides [user, 2026-12-13].
 */
export interface Shown { hiddenWorkflows: string[]; shownSchemas: Id[]; schemaGroupsAll: SchemaState[]; hiddenCaches: Id[] }

export const DEFAULT_SHOWN: Shown = { hiddenWorkflows: [], shownSchemas: [], schemaGroupsAll: [], hiddenCaches: [] };

const GROUPS: readonly SchemaState[] = ['orphan', 'held', 'wired'];
const isStrings = (v: unknown): v is string[] => Array.isArray(v) && v.every((x) => typeof x === 'string');

/** The stored state; the default when nothing, junk or an unreadable storage is there. */
export function readShown(storage: Storage | null): Shown {
  try {
    const raw = storage?.getItem(KEY);
    if (raw === null || raw === undefined) {
      if (storage?.getItem(OLD_KEY) === '1') {
        // kept under the new key before the old one goes, so a first load that fails cannot lose it
        const migrated: Shown = { hiddenWorkflows: [], shownSchemas: [], schemaGroupsAll: [...GROUPS], hiddenCaches: [] };
        writeShown(storage, migrated);
        storage.removeItem(OLD_KEY);
        return migrated;
      }
      return DEFAULT_SHOWN;
    }
    const v: unknown = JSON.parse(raw);
    if (typeof v !== 'object' || v === null) return DEFAULT_SHOWN;
    const { hiddenWorkflows, shownSchemas, schemaGroupsAll, hiddenCaches = [] } = v as Record<string, unknown>;
    if (!isStrings(hiddenWorkflows) || !isStrings(shownSchemas) || !isStrings(schemaGroupsAll)) return DEFAULT_SHOWN;
    if (!schemaGroupsAll.every((g) => (GROUPS as readonly string[]).includes(g))) return DEFAULT_SHOWN;
    // stored before the Caches section [2026-12-13]: no hiddenCaches, every cache ticked
    return { hiddenWorkflows, shownSchemas, schemaGroupsAll: schemaGroupsAll as SchemaState[], hiddenCaches: isStrings(hiddenCaches) ? hiddenCaches : [] };
  } catch { return DEFAULT_SHOWN; }
}

/** Remembers the state; a storage that refuses is ignored. */
export function writeShown(storage: Storage | null, s: Shown): void {
  try { storage?.setItem(KEY, JSON.stringify(s)); } catch { /* not remembered */ }
}

export function isDefault(s: Shown): boolean {
  return s.hiddenWorkflows.length === 0 && s.shownSchemas.length === 0 && s.hiddenCaches.length === 0;
}

const dedupe = <T,>(xs: readonly T[]): T[] => [...new Set(xs)];

/** Shows or hides workflows (hidden ids are listed); order kept, no duplicates. */
export function setWorkflows(s: Shown, ids: readonly string[], show: boolean): Shown {
  const drop = new Set(ids);
  return { ...s, hiddenWorkflows: show ? s.hiddenWorkflows.filter((x) => !drop.has(x)) : dedupe([...s.hiddenWorkflows, ...ids]) };
}

/** Ticks or unticks schemas; order kept, no duplicates. */
export function setSchemas(s: Shown, ids: readonly Id[], show: boolean): Shown {
  const drop = new Set(ids);
  return { ...s, shownSchemas: show ? dedupe([...s.shownSchemas, ...ids]) : s.shownSchemas.filter((x) => !drop.has(x)) };
}

/** Ticks or unticks caches (hidden ids are listed); order kept, no duplicates. */
export function setCaches(s: Shown, ids: readonly Id[], show: boolean): Shown {
  const drop = new Set(ids);
  return { ...s, hiddenCaches: show ? s.hiddenCaches.filter((x) => !drop.has(x)) : dedupe([...s.hiddenCaches, ...ids]) };
}

const same = (a: readonly string[], b: readonly string[]) => a.length === b.length && a.every((x, i) => x === b[i]);

/** The groups every schema of which is ticked (a group with no schema is never "all"). */
function fullGroups(b: BoardState, ticked: ReadonlySet<Id>, states: Record<Id, SchemaState> = schemaStates(b)): SchemaState[] {
  return GROUPS.filter((g) => {
    const ids = Object.keys(b.schemas).filter((id) => states[id] === g);
    return ids.length > 0 && ids.every((id) => ticked.has(id));
  });
}

/**
 * Recomputes which schema groups are fully ticked, after a tick from the menu, the chat or a jump: the next Pull reads them
 * to tick a schema that arrives in such a group [spec rule 7]. Nothing else changes; the same object when the groups do not.
 */
export function withGroups(s: Shown, b: BoardState): Shown {
  const schemaGroupsAll = fullGroups(b, new Set(s.shownSchemas));
  return same(schemaGroupsAll, s.schemaGroupsAll) ? s : { ...s, schemaGroupsAll };
}

/**
 * Brings the state in line with the board: drops workflow and cache ids that are gone, ticks a new schema that arrives in a group
 * whose schemas were all ticked, and recomputes which groups are fully ticked. `prevSchemaIds` is the schema ids
 * seen last time (null: every unticked schema counts as new). A deleted schema keeps its tick while its ghost waits
 * (`ghostSchemaIds`), so deleting the ticked orphans leaves the mode on and their ghosts drawn, and Undo finds them
 * ticked [spec rule 3]; the tick goes with the ghost (Push, Discard, Remove). The same object when nothing changes.
 */
export function reconcile(s: Shown, b: BoardState, prevSchemaIds: ReadonlySet<Id> | null, ghostSchemaIds: ReadonlySet<Id> = new Set()): Shown {
  const states = schemaStates(b);
  const hiddenWorkflows = s.hiddenWorkflows.filter((id) => id === NO_WORKFLOW || Object.hasOwn(b.workflows, id));
  const hiddenCaches = s.hiddenCaches.filter((id) => Object.hasOwn(b.caches, id));
  const ticked = new Set(s.shownSchemas.filter((id) => Object.hasOwn(b.schemas, id) || ghostSchemaIds.has(id)));
  const shownSchemas = [...ticked];
  for (const id of Object.keys(b.schemas)) {
    if (ticked.has(id) || (prevSchemaIds !== null && prevSchemaIds.has(id))) continue;
    if (s.schemaGroupsAll.includes(states[id]!)) shownSchemas.push(id);
  }
  const schemaGroupsAll = fullGroups(b, new Set(shownSchemas), states);
  if (same(hiddenWorkflows, s.hiddenWorkflows) && same(shownSchemas, s.shownSchemas) && same(schemaGroupsAll, s.schemaGroupsAll)
    && same(hiddenCaches, s.hiddenCaches)) return s;
  return { hiddenWorkflows, shownSchemas, schemaGroupsAll, hiddenCaches };
}

/**
 * After an untick (the menu, set_shown): the ticks a deleted schema keeps while its ghost waits do not keep the mode on by
 * themselves, so None (or unticking the last schema on the board) turns it off. The same object when nothing goes.
 */
export function dropLoneGhostTicks(s: Shown, b: BoardState): Shown {
  if (s.shownSchemas.length === 0 || s.shownSchemas.some((id) => Object.hasOwn(b.schemas, id))) return s;
  return { ...s, shownSchemas: [] };
}
