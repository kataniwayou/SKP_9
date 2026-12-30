# Acto: move a line's end — design

Approved by the user 2026-12-26 on the mock https://claude.ai/artifact/EV9r2D1N5wDjvAW5z5a4Ga, with two additions: a cache line comes off at both ends, and the board takes the mock's canvas grid. Replaces the 2026-12-24 ruling "a line is moved by deleting it and drawing it again".

## Behaviour

| Topic | Rule |
|---|---|
| Which end | Both ends of every line [user, 2026-12-30; until then a wire or an entry line came off only where it arrives]. Moving an end never flips the line: the start stays the start. |
| Start | Exactly one line is picked. Its movable ends wear a blue dot with a hand cursor. Lines sharing the point stay put. A click on the dot does nothing. |
| While dragging | Points that can take the end light up blue, the others fade. A refused point shows "no entry". The line takes the colour of the step it is over. |
| Allowed | Another point of the same item, or a point of another item of the same kind. A drop on a card's body takes its nearest point. |
| Refused | For an end: an output point. For a start: an input point. For both: the line's own other point, an item the line's other end is already joined to, the wrong kind of item. The reason goes to Output and the line goes back. |
| Empty board, Esc | The line goes back, nothing changes, it stays picked. |
| After | One undo step, no ghost of the old line, an entry's cron moves with it, the line stays picked, Output says what moved. |
| Grid | 2 px dots every 20 px, in the board's existing colours (they were 1 px). |
| Card labels | The mock's: Inter Tight Regular in the card ink; names 14 px, processor names 13 px, run state 12 px [user, 2026-12-26]. |

## Approaches

1. **React Flow's own reconnect** (chosen): it knows which line is dragged, and reuses the drawing path, snapping and `isValidConnection`.
2. A drag from the point itself: more code, and a point shared by lines cannot say which one is meant.

## Parts

- `design/edits.ts` `moveLine`: takes the line off, adds it at the new ends through `addWire` / `addEntry` / `linkCache` (so their refusals hold), carries the cron.
- `boardStore` change cause `move`: the ghost store makes no ghost of what it took off.
- `board/connect.ts` `lineMove`: a connection as a move of a given line, or why not. `Board.tsx`: reconnect wiring. `MovingLine.tsx`: the dot, the line while it moves.
- No BaseAPI change.
