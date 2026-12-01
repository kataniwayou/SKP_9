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
    <button type="button" className="pbtn pull-board" disabled={saving} onClick={onPull}
      title="Bring in what changed in BaseAPI (your changes kept) and check what a push would refuse">
      Pull
    </button>
  );
}

/** The one board-wide Push (was Save; pulls first), in the top bar: disabled when nothing changed, while saving, or while blocked (outcome unknown). */
export function SaveButton({ unsaved, saving, blocked = false, onSave }: { unsaved: number; saving: boolean; blocked?: boolean; onSave: () => void }) {
  const off = unsaved === 0 || saving || blocked;
  return (
    <button type="button" className={`pbtn save-board${!off ? ' primary' : ''}`} disabled={off} onClick={onSave}
      title={blocked ? 'Push outcome unknown — reload before pushing again' : 'Pull, then send every unsaved change'}>
      {saveLabel(unsaved, saving)}
    </button>
  );
}

/**
 * Discard [user, 2026-11-25], left of Save: drops every unsaved change at once, so Save's count resets and both go disabled.
 * Disabled exactly when there is nothing to discard or a Save is running. One undo step: Ctrl+Z brings the changes back.
 */
export function DiscardButton({ unsaved, saving, onDiscard }: { unsaved: number; saving: boolean; onDiscard: () => void }) {
  return (
    <button type="button" className="pbtn discard-board" disabled={unsaved === 0 || saving} onClick={onDiscard}
      title={unsaved === 0 ? undefined : `Discard ${unsaved === 1 ? 'the unsaved change' : `all ${unsaved} unsaved changes`} (Ctrl+Z brings ${unsaved === 1 ? 'it' : 'them'} back)`}>
      Discard
    </button>
  );
}

/** Shown only while rows are in conflict (a Pull's merge, or a Push refused as changed elsewhere or gone): takes BaseAPI's version of them. */
export function TakeStoredButton({ count, saving, onTake }: { count: number; saving: boolean; onTake: () => void }) {
  if (count === 0) return null;
  return (
    <button type="button" className="pbtn take-stored" disabled={saving} onClick={onTake}
      title="Take the stored version where you and someone else changed the same thing">
      {`Take stored · ${count}`}
    </button>
  );
}

/** Beside Take stored [user, 2026-12-01]: keeps your version of the rows in conflict, so the next Push overwrites theirs. */
export function KeepMineButton({ count, saving, onKeep }: { count: number; saving: boolean; onKeep: () => void }) {
  if (count === 0) return null;
  return (
    <button type="button" className="pbtn keep-mine" disabled={saving} onClick={onKeep}
      title="Keep your version where you and someone else changed the same thing: the next Push overwrites theirs">
      {`Keep mine · ${count}`}
    </button>
  );
}
