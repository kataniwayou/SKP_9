import type { ApiError, ActoApi } from '../api/client';
import { describeError } from '../api/describeError';
import type { LiveStatus } from '../api/liveStatus';
import { loadBoard } from '../board/loadBoard';
import { deletePicks, deleteRefusal, removedLine, type Pick } from '../board/picks';
import type { BoardState } from './board';
import type { Id } from '../model/graph';
import { failLine } from '../output/failure';
import type { OutputStore } from '../output/outputStore';
import { SAVING_REFUSAL, type BoardStore } from './boardStore';
import { affectedWorkflows, boardChanges } from './changes';
import { diagramSvg } from './diagramSvg';
import type { GhostStore } from './ghosts';
import { refOf, reportFailures } from './saveBoard';

const transport = (e: ApiError) => describeError(e);
/** No answer, or BaseAPI broke mid-way: it may have stored the delete (as Push treats it). */
const outcomeUnknown = (e: ApiError) => e.kind === 'network' || e.status === 0 || e.status >= 500;

/**
 * Remove [user, 2026-12-17]: the picks deleted in BaseAPI in one stage. Only that delete goes out (BaseAPI's own rows, the
 * base, against the base with the picks deleted: a step takes its wires, entry arrows and payloads, a workflow the payloads
 * only it links, a cache its lines), never the board's other unsaved edits. Once applied, the picks leave the base and every
 * undo state, so nothing is unsaved for them, no undo brings them back and they leave no ghost. A refusal changes nothing.
 * The workflows the delete changed get their Kibana diagram again.
 */
export async function removeNow(
  api: ActoApi, store: BoardStore, output: OutputStore, ghosts: GhostStore | undefined,
  picks: readonly Pick[], status: (wf: Id) => LiveStatus,
): Promise<'refused' | 'removed'> {
  if (store.saving()) { output.log(SAVING_REFUSAL, 'warn'); return 'refused'; }
  if (store.saveBlocked()) {
    output.log(failLine({ what: 'Remove refused', reason: "the last push's outcome is unknown: BaseAPI may have stored it", fix: 'reload the page, then remove again', by: 'user' }), 'error');
    return 'refused';
  }
  const base = store.base();
  const refused = deleteRefusal(picks, store.state(), base, status);
  if (refused.length) { for (const line of refused) output.log(line, 'warn'); return 'refused'; }

  const target = deletePicks(base, picks);
  const changes = boardChanges(base, target);
  if (changes.length === 0) { output.log('Nothing to remove: BaseAPI does not hold it', 'warn'); return 'refused'; }
  const line = removedLine(picks, base);
  const affected = affectedWorkflows(base, target).filter((id) => !!target.workflows[id]);

  store.setSaving(true);
  try {
    const res = await api.applyModel(changes);
    if (!res.ok) {
      if (outcomeUnknown(res.error)) {
        output.log(failLine({ what: 'Remove failed', reason: `${transport(res.error)}; BaseAPI may have deleted it`, fix: 'reload the page before pushing again', by: 'user' }), 'error');
        store.blockSave();
      } else output.log(failLine({ what: 'Remove failed', reason: transport(res.error), fix: 'correct what the reason names, then remove again' }), 'error');
      return 'refused';
    }
    if (res.value.applied !== true) {
      const map = reportFailures(res.value.results, [store.state(), base], output, 'Remove refused');
      if (map.size === 0) output.log(failLine({ what: 'Remove refused', reason: 'BaseAPI gave no reason', fix: "read BaseAPI's log for the refusal", by: 'user' }), 'error');
      return 'refused';
    }

    // the rows the delete updated (a step that lost a wire, a workflow an entry arrow) have new stamps in BaseAPI: read them,
    // or the next Push of an unsaved edit on such a row is refused as changed elsewhere
    const updated = changes.filter((c) => c.op === 'update').map((c) => [c.table, c.id] as const);
    const fresh = updated.length ? await loadBoard(api) : null;
    if (fresh && !fresh.ok) {
      output.log(failLine({ what: 'Removed, but the board could not be read back', reason: transport(fresh.error), fix: 'reload the page before pushing again', by: 'user' }), 'error');
    }
    const restamp = (b: BoardState, whole: boolean): BoardState => {
      if (!fresh?.ok) return b;
      let out = b;
      for (const [table, id] of updated) {
        const rows = out[table as keyof BoardState] as Record<string, { updatedAt: string | null; updatedBy?: unknown }> | undefined;
        const got = (fresh.value[table as keyof BoardState] as Record<string, { updatedAt: string | null; updatedBy?: unknown }> | undefined)?.[id];
        if (!rows?.[id] || !got) continue;
        out = { ...out, [table]: { ...rows, [id]: whole ? got : { ...rows[id], updatedAt: got.updatedAt, updatedBy: got.updatedBy } } };
      }
      return out;
    };

    // off the base and every undo state; what that takes off the board would be a ghost: dismissed, it was removed
    const before = new Set((ghosts?.ghosts() ?? []).map((g) => g.key));
    const atBase = restamp(target, true);
    store.dropRemoved((b) => (b === base ? atBase : restamp(deletePicks(b, picks), false)));
    const made = (ghosts?.ghosts() ?? []).map((g) => g.key).filter((k) => !before.has(k));
    if (made.length) ghosts!.remove(made);
    output.log(line, 'ok');

    const after = store.base();
    for (const id of affected) {
      const pub = await api.publishDiagram(id, diagramSvg(after, id));
      if (pub.ok) output.log(`${after.workflows[id]?.name ?? id}: Kibana diagram published`, 'ok');
      else output.log(failLine({ what: 'Kibana diagram not published', ref: refOf([after], 'workflows', id), reason: transport(pub.error), fix: 'it is published again when this workflow is next pushed with a change', by: 'user' }), 'error');
    }
    return 'removed';
  } finally {
    store.setSaving(false);
  }
}
