import { Count, I_DISCARD, I_PULL, I_PUSH, Icon } from './icons';

/** The Push button's words [user, 2026-12-01: Discard · Pull · Push]: `Push`, `Push · N` with N changed rows, `Pushing…` while it runs. */
export function saveLabel(unsaved: number, saving: boolean): string {
  if (saving) return 'Pushing…';
  return unsaved === 0 ? 'Push' : `Push · ${unsaved}`;
}

/**
 * Pull [user, 2026-12-01]: reads BaseAPI, merges it into the board field by field and dry-runs the unsaved changes. Usable
 * whenever nothing is running, with or without unsaved changes.
 */
export function PullButton({ saving, onPull }: { saving: boolean; onPull: () => void }) {
  return (
    <button type="button" className="tb-b pull-board" disabled={saving} onClick={onPull}
      title="Bring in what changed in BaseAPI (your changes kept) and check what a push would refuse">
      <Icon d={I_PULL} />Pull
    </button>
  );
}

/**
 * The one board-wide Push (was Save; pulls first), in the top bar: disabled when nothing changed, while saving, while
 * blocked (outcome unknown), or while rows are in conflict (a push would stop on them anyway) [top bar strip, 2026-12-15].
 * The only solid button of the bar, when it can push; its count is a pill, its name still "Push · N".
 */
export function SaveButton({ unsaved, saving, blocked = false, conflicts = 0, onSave }: {
  unsaved: number; saving: boolean; blocked?: boolean; conflicts?: number; onSave: () => void;
}) {
  const off = unsaved === 0 || saving || blocked || conflicts > 0;
  const title = blocked ? 'Push outcome unknown — reload before pushing again'
    : conflicts > 0 ? 'Settle the conflicts first: Take stored or Keep mine' : 'Pull, then send every unsaved change';
  return (
    <button type="button" className={`tb-b save-board${!off ? ' pri primary' : ''}`} disabled={off} onClick={onSave}
      aria-label={saveLabel(unsaved, saving)} title={title}>
      <Icon d={I_PUSH} />{saving ? 'Pushing…' : 'Push'}{!saving && unsaved > 0 && <Count n={unsaved} />}
    </button>
  );
}

/**
 * Discard [user, 2026-11-25], left of Save: drops every unsaved change at once, so Save's count resets and both go disabled.
 * Disabled exactly when there is nothing to discard or a Save is running. One undo step: Ctrl+Z brings the changes back.
 */
export function DiscardButton({ unsaved, saving, onDiscard }: { unsaved: number; saving: boolean; onDiscard: () => void }) {
  return (
    <button type="button" className="tb-b discard-board" disabled={unsaved === 0 || saving} onClick={onDiscard}
      title={unsaved === 0 ? undefined : `Discard ${unsaved === 1 ? 'the unsaved change' : `all ${unsaved} unsaved changes`} (Ctrl+Z brings ${unsaved === 1 ? 'it' : 'them'} back)`}>
      <Icon d={I_DISCARD} />Discard
    </button>
  );
}

/**
 * Shown only while rows are in conflict (a Pull's merge, or a Push refused as changed elsewhere or gone): one amber group,
 * left of the Changes group, saying how many, with Take stored (BaseAPI's version of them) and Keep mine (yours, so the
 * next Push overwrites theirs) [user, 2026-12-01; one group, top bar strip, 2026-12-15].
 */
export function ConflictGroup({ count, saving, onTake, onKeep }: { count: number; saving: boolean; onTake: () => void; onKeep: () => void }) {
  if (count === 0) return null;
  return (
    <div className="tb-grp warn" role="group" aria-label="Conflicts">
      <span className="tb-warn">{`${count} changed elsewhere`}</span>
      <button type="button" className="tb-b take-stored" disabled={saving} onClick={onTake}
        title="Take the stored version where you and someone else changed the same thing">Take stored</button>
      <button type="button" className="tb-b keep-mine" disabled={saving} onClick={onKeep}
        title="Keep your version where you and someone else changed the same thing: the next Push overwrites theirs">Keep mine</button>
    </div>
  );
}
