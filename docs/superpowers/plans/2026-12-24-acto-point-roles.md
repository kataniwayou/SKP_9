# Acto point roles, automatic curves: implementation plan

> For agentic workers: executed natively in the session (user: "approved, go ahead with the build"). Steps use checkboxes.

**Goal:** one role per step point (input/output, from the lines), arrow marks, no line heads, no bending, loops allowed.
**Architecture:** roles are derived (`design/roles.ts`), never stored; the edits layer refuses clashes so board and chat share one rule; React Flow's `isValidConnection` and `isConnectableStart` use the same function for feedback. Bends go end to end, BaseAPI included (migration `DropBends`).
**Tech:** React 19 + @xyflow/react 12, vitest, Playwright; .NET 8 BaseAPI + EF Core (Postgres).
**Spec:** `docs/superpowers/specs/2026-12-24-acto-point-roles-design.md`

## Global constraints
- Only step points have roles. The workflow circle shows an outward mark only on points used by entry arrows. Caches never show a mark, and cache lines give no role.
- A role exists only for a line on the board, never for a drag in progress. Points left in the draft for deleted lines do not count.
- Refusal copy: `Step "<name>": its <side> point is an input; a line cannot leave from it.` / `... is an output; a line cannot come into it.` / `Step "<name>": one point cannot be both an input and an output.` / `Step "<name>": its <side> point would be both an input and an output.` Sides: 0 right, 1 bottom, 2 left, 3 top.
- Push only when the user says so.

## Review focus
1. A board from BaseAPI that already has a clash (dev has none) must still load and draw. Roles report `both` and draw no mark, and only new edits are refused.
2. Ghosts (deleted lines) must not give roles.
3. Undo/redo restores roles, because they are derived and nothing is stored.
4. Chat `connect`/`set_entry` with classic points onto a clashing point is refused with the copy above. Optional `fromPoint`/`toPoint` give the chat a way through.
5. A self-wire dropped on its own card body takes the nearest point, and is refused only when that is the same point.

## Tasks
- [x] **0.** Revert the loop refusal, flip spec 42, commit the uncommitted §1 work (`e86bd74c`). Check dev Postgres for clashes: none.
- [ ] **1. Roles.** `design/roles.ts`: `stepPointRoles(b): Map<Id, Map<number, 'in'|'out'|'both'>>`, `wireRefusal(b, from, fromPt, to, toPt): string|null`, `entryRefusal(b, step, toPt): string|null`, `roleClash(b): string|null`. Used by `addWire`/`addEntry` (refused), chat `set_line_points` (clash check before applying), chat `connect`/`set_entry` (new optional points), `connect.ts` `isValidConnection` and `connectEnd` (an invalid drop onto a handle logs the refusal through the new Board prop `onRefuse`). Tests: roles.test.ts, edits.test.ts, connect.test.ts, chat design tests.
- [ ] **2. Marks.** `toFlow` passes `roles: Record<number,'in'|'out'>` on step nodes and `outs: number[]` on circles (entry points only). `CardHandles` draws a chevron inside the card and sets `isConnectableStart={false}` on input points, with an onPointerDown that reports the refusal through `PointRefuseContext`. `CircleNode` draws outward chevrons. CSS `.pt-mark` with a halo. Tests: toFlow.test, CardHandles test.
- [ ] **3. No heads.** Remove `headPath`, `.wire-head`, `.entry-head`, and the end stand-off in `lineEnds`. In the Kibana picture `diagramSvg`: no heads, the same marks. Tests: diagramSvg.test.
- [ ] **4. No bends in Acto.** Remove: `useBendDrag`, the bend contexts, `bent()`/the grips in `wirePath`, `bend`/`cacheBends`/`entryBends` in the model, edits, changes, changeLines, merge, toModel, schema.d.ts (hand-edited), the chat tools `bend_*`, read, prompt, App props, CSS. e2e: delete bend.spec, 16, 40, and cut the bend steps in 17/20/28/33/38. Unit tests updated.
- [ ] **5. BaseAPI.** Drop the bend DTOs, validators, mapper ignores and junction code. Migration `20261224140000_DropBends` drops `bend_x`/`bend_y` on the three tables (Down adds them back as nullable double). Snapshot updated. Delete the bend tests and trim `JunctionHelperTests`. `dotnet build`; tests are blocked by App Control on this machine.
- [ ] **6.** New regression 43 (roles, marks, no heads, no bending, loops). Full headed run in the background with the log kept. Deploy BaseAPI, then Acto, to dev. Whole-branch review. Handover and memory.
