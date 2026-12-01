# Acto: Save = fetch, merge field by field, push (the git pattern)

Date: 2026-12-01. User: "every saving there will be background reload from db … the chat should be aligned to this
pattern". Replaces the row-level `rebaseDraft` of 2026-11-23 (a touched row kept the draft's whole copy, so fields changed
elsewhere stayed stale on the board and Save dead-ended).

## The model (as git)

| git | Acto |
|---|---|
| common ancestor | `base`: the rows as Acto last read them (stamp included) |
| local commits | `present`: the board as edited (the draft) |
| remote | BaseAPI now (`fresh`) |
| a line | a field of a row |
| pull = fetch + three-way merge | load, and the first step of every Save |
| push rejected | 409 stale (a race after the merge) |
| conflict | the designer and someone else changed the same field differently |

## Buttons (user, 2026-12-01: option 1, approved)

**Discard · Pull · Push** in the top bar; there is no local Save (every edit is already kept in the browser).
- **Pull**: read BaseAPI, merge field by field, list conflicts, then **dry-run** the unsaved changes with
  `POST /model/validate` (rolled back): Output names every row a push would refuse ("Push would be refused · …").
  Stores nothing.
- **Push**: Pull (with its dry run); a conflict or a dry-run refusal stops it with nothing sent; otherwise
  `POST /model/apply`, all or nothing (still the final check: a race between the dry run and the apply is refused there).
- **Take stored · N** / **Keep mine · N** appear while rows are in conflict.
- The button reads "Pushing…" through the whole push (pull, dry run, apply, read back).

## Rules

1. **Save fetches first.** Every Save (button or chat) reads BaseAPI, merges, then pushes. The board shows the merged state
   whether the push goes through or not.
2. **Merge per field** of each row, against `base` (B), the board (M) and BaseAPI now (T):
   - M = B → T (theirs); T = B → M (mine); M = T → that value; else **conflict** on that field.
   - Id lists (`nextStepIds`, `entryStepIds`, `assignmentIds`, `cacheIds`) merge as sets: theirs, plus what I added, minus
     what I removed (no conflict). Maps (`entryCrons`, `bends`, `cacheBends`) merge per key by the field rule.
   - A cache's unsaved item edits are mine only (never merged); its item count is theirs.
   - Stamps are never compared: a merged row takes T's stamp, so the push is checked against what was just read.
3. **Rows:**
   - created elsewhere → appears; created here → stays.
   - deleted elsewhere, untouched here → goes (from the board too).
   - deleted elsewhere, **changed here** → conflict (gone): only Take stored (drop my change).
   - deleted here, untouched elsewhere → my delete goes out with T's stamp.
   - deleted here, **changed elsewhere** → conflict: Take stored (bring it back as stored) or Keep mine (delete it anyway).
4. **Conflicts block the push** (git does not push an unresolved merge). Output gets one red line per conflicting row naming
   the row and each field (mine vs theirs), with ids. Two buttons beside Save: **Take stored · N** (theirs) and
   **Keep mine · N** (mine, overwriting theirs). Both undoable. Then Save again.
5. **Undo history is merged too:** every past and future state of the history goes through the same merge (conflicts as
   mine), so an undo never brings back a field someone else changed.
6. **Load uses the same merge** (the draft against a fresh read); conflicts found at load are listed the same way.
7. **Ghost restore** of a row BaseAPI still has brings back BaseAPI's current row (with the ghost's place), not the old
   snapshot: a restore never reverts someone else's change.
8. A 409 at the push (changed in the moment between fetch and push) is handled as today: Take stored / Keep mine.
9. A refusal of any other kind is unchanged (correct and save; Discard remains the way back).

## Chat

- `save` goes through the same fetch, merge, push. Its result says how many changes made elsewhere were merged and lists
  conflicts; the chat reads the board again before it describes it.
- `take_stored` and new `keep_mine` act on the conflicting rows (all, or the ids given); both ask the user with buttons.
  The chat never picks theirs or mine on its own.
- Conflict lines are failure lines (`failLine`): every row and field named with its id, fix "take the stored version, or
  keep yours (it overwrites theirs), then save".

## Tests

- merge unit tests: every field case, id-list set merge, map per key, row create/delete cases, stamps from T, item edits.
- store: load merges; `merge` applies to history; Take stored / Keep mine on conflicts.
- saveBoard: fetches before the push; merged changes from elsewhere are not pushed back; a conflict refuses without a push.
- ghosts: restoring a row BaseAPI holds takes its current fields.
- chat: keep_mine asks, applies; save reports merged count.
- e2e live: a draft edit in Acto, a different field of the same row changed in BaseAPI directly; Save goes through and both
  changes are stored; the same field changed on both sides is a conflict, Keep mine saves mine.
