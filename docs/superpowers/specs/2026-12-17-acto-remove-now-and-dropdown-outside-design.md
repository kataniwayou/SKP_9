# Acto: Remove in one step, and dropdowns that close on any outside click

Approved by the user 2026-12-17 from the mock https://claude.ai/artifact/ACd3h8uTGZ2KaYAgdCcXeE ("based on mock all approved").

## Why

Delete is two stages: the item becomes a ghost, and only Push deletes it in BaseAPI. The user wants to delete an item
entirely in one stage. Separately, the Layers and Show ▾ dropdowns stay open when the user clicks the board.

## What

**Remove**, next to Delete on every toolbar that has Delete: workflow, step, cache, wire, entry arrow, cache line, orphan
schema, and the selection bar (several picks).

- Asks once, on the toolbar itself: `Remove <kind> <name> from BaseAPI now? <what goes with it> go too. This cannot be undone.`
  with Remove · Cancel. Picking something else cancels it.
- Then sends only that delete (and what it takes along: a step's wires, entry arrows and payloads; a workflow's assignments only
  it links; a cache's lines) through `/model/apply`. Other unsaved edits stay unsaved; Push keeps their count.
- On success: gone from the base and from every undo state (as `dropWorkflow` does), so no ghost and no undo brings it back.
  Output: `Removed <kind> <name> from BaseAPI` (+ what went with it). Kibana diagrams of the workflows it changed are republished.
- Not offered on an item BaseAPI does not hold (never pushed: its Delete already leaves nothing). In the selection bar, only when
  every pick is held by BaseAPI and the picks share Delete.
- A running (or unknown-state) workflow: Remove disabled, title `Stop the workflow first` (the same rule as Delete).
- Refused by BaseAPI: nothing changes on the board; Output says why in red (`Remove refused: …`). Transport failure of unknown
  outcome blocks Push as Push does.
- Refused while a Push is running.

**Ghost toolbar**: today's Remove (hide the ghost for this session) is renamed **Dismiss**, so Remove means one thing.

**Dropdowns**: Layers and Show ▾ close on a pointerdown anywhere outside them, captured at the document (as Changes ▾ does);
the board's pane stops a bubbling mousedown, which is why a board click left them open.

## Approaches

1. **Push a subset** (chosen): diff BaseAPI's rows (base) against base-with-the-delete, apply just that, then drop the item from
   base and every undo state. Exact, leaves other edits alone.
2. Delete, then a full Push: pushes every other unsaved edit too. Rejected: the user keeps the rest unsaved.
3. Delete, then Push only the changed keys of the delete: the same as 1 but computed from the present, where the item may carry
   unsaved edits. Rejected: 1 is simpler and sends exactly BaseAPI's own rows.

## Not in scope

The chat's delete tools (they keep Delete-then-Push). A Remove of ghosts (Dismiss covers hiding one).

## Left to the builder

Exact copy of the "what goes with it" counts; the ToolbarItem shape for the confirm; tests (unit + headed e2e spec 34).
