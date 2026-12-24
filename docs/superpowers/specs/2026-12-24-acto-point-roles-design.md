# Acto: point roles, automatic curves (design, 2026-12-24)

Branch `feature/acto`. Follows the connection points (`2026-12-24-acto-connection-points`). User: "I want to make the designer simpler."
Picked: **A + B1** (user, 2026-12-24: "I approved go ahead").

## 1. What changes for the user

1. **No bending.** Lines bend automatically, as they did before 11-29. Nobody can bend a wire, an entry arrow or a cache line. This covers both dragging and the chat.
2. **One role per point.** A point that a line comes into becomes an **input** point. A point that a line leaves from becomes an **output** point. A small arrow drawn inside the card at that point shows which one it is: pointing in for an input, pointing out for an output.
   - Drawing a line out of an input point is refused, and so is dropping a line onto an output point. The Output pane gets a red line naming the point and its card (for example: `Step "persist files": its top point is an input; a line cannot leave from it.`).
   - A point is free again once its last line is gone. Many lines can share a point when they all play the same role, for example two wires that both come into a step's left point.
   - A free point keeps today's look: hidden at rest, shown when the card is hovered or a line is being drawn.
   - **The role is settled only once a line is joined at both ends** (user, 2026-12-24: "the direction settled only when the wire is conncted on both sides"). Starting a drag gives the point no role. A drag dropped on empty board, or a refused drop, leaves the point free. Roles come only from lines on the board.
   - **Cache lines have no direction** (user, 2026-12-24: "the cache doesn't need direction arrow also from workflow to cache"). A cache line gives no role to either end, so the cache point and the circle point it uses show no mark. They show as plain used points.
3. **No arrowheads on lines.** The point's arrow already shows the direction, so lines are plain curves. Wires keep their condition colour, entry arrows stay solid grey and cache lines stay dashed gold.
4. **Loops are allowed** (user: "the approach of freestyle is determine therefore allow to user to create circular wire"). A step may wire to itself, but only between two different points, because one point cannot be both an input and an output. A chain may also lead back up. Start's dry run still checks the workflow, as it did before 12-24.

## 2. Decisions

| Topic | Decision | Why |
|---|---|---|
| Where the role lives | **A**: worked out from the lines and never stored. | A stored role could drift from the lines. With nothing stored, BaseAPI is unchanged apart from the bend drop. |
| Bend data | **B1**: a migration `DropBends` drops `bend_x`/`bend_y` from `step_next_steps`, `workflow_entry_steps` and `workflow_caches`, following the `DropRotation` pattern. The `WireBends`/`EntryBends`/`CacheBends` DTO fields and validators go. | No dead columns. Rotation was dropped the same way. |
| Workflow circle | A circle point that an entry arrow uses shows an **outward** arrow. A point used only by cache lines shows no mark. | Entry arrows only leave a workflow, and cache lines have no direction. |
| Cache card | No mark, ever. | User: a cache line needs no direction. |
| A point with both roles today | Never silently changed. Before the migration, Postgres on dev is checked for any point used both ways and the rows are listed for the user. | Classic default points (wire 0→2, entry →2, cache →3) never clash, so a clash can only come from points set by hand on 12-24. |
| Moving a line | Delete it and draw it again, as already agreed. | The step-2 reconnect was dropped. |

## 3. The rule in code

A step point's role comes from the board's lines:
- **out** if a wire leaves the step at that point (`from` on `step_next_steps`).
- **in** if a wire or an entry arrow arrives there (`to` on `step_next_steps` or `workflow_entry_steps`).
- **free** otherwise. Cache lines are skipped, so they never give a role.

The classic point stands in when a line names none.

A new `pointRoles(board)` in `board/points.ts` returns `Map<nodeId, Map<point, 'in' | 'out'>>`. It is the only source of roles, for:
- `connectionKind`/`connectionEnds` (`board/connect.ts`): refused when the source point is `in`, when the target point is `out`, or when the source and target are the same point of the same step. React Flow's `isValidConnection` uses this, so a refused target never lights up.
- `onConnect` in `Board.tsx`: when the drop is refused, it writes the Output line from §1.2.
- The chat: `connect` (when points are given), `set_line_points` and `add_entry` refuse with the same words. A circle never receives a line and a cache point has no role, so neither can clash.
- `CardHandles`/`CircleNode`: a point with a role draws its arrow mark. `CacheNode` draws none.
- `design/diagramSvg.ts` (the Kibana picture): the same marks, and no heads.

## 4. What goes away

- Drag-to-bend: `board/edges/useBendDrag.ts`, the bend contexts in `nodes/boardContext.ts`, the grips and guides (`.wire-grip`, `.wire-guide`, `.wire-bent`), and `bent()` in `board/wirePath.ts`.
- Bends in the model: in `design/board.ts`, `design/edits.ts`, `design/changes.ts`, `design/changeLines.ts`, `design/merge.ts` and `api/toModel.ts`, plus the bend fields in `api/schema.d.ts`.
- The chat tools `bend_wire`, `bend_entry` and `bend_cache_line`, the bends shown by `read`, and the bend lines in `prompt.ts`.
- Line heads: `headPath`, `.wire-head`, `.entry-head`, and the heads in the Kibana picture.
- The loop refusal built earlier on 12-24: `addWire` goes back to the duplicate check only, and the old "allows a wire from a step to itself" test comes back.
- BaseAPI: the bend DTOs, validators and service code, and the bend tests (`WireBendTests`, `EntryBendTests`, `CacheBendTests`). The bend parts of `JunctionHelperTests` are trimmed.
- e2e: `bend.spec.ts` and regression 16 and 40 are deleted. The bend steps in 17, 20, 28, 33 and 38 are cut, and the README is updated.

## 5. Tests

- Unit: `pointRoles` (classic defaults, an entry and a wire sharing an input, the same point both ways), `connectionKind` refusals, the chat refusals, the marks in `toFlow`, the Kibana picture with no heads, and a self-wire between two points that is allowed.
- e2e: a new regression 43 covers points and roles. Draw out, then refuse drawing out of the input point. Drop onto an output point and get the refusal with its Output line. Check the arrow marks on the card and circle, and that a cache line's two ends have none. A drag let go on empty board leaves the point free. Check that lines have no heads and that nothing can be bent. Draw a loop back up the chain. Spec 42's loop section is flipped so loops are allowed.
- Full headed run in the background with the whole log kept. Then deploy to dev: the BaseAPI migration first, then Acto. Then a whole-branch review, which also covers the step-1 task-9 review that never ran.

## 6. Order of work

1. Commit the uncommitted §1 work from the handover, with the loop refusal reverted, as its own commit.
2. Check dev Postgres for points used both ways and list any for the user.
3. Build the point roles and marks, remove the heads, remove bends in Acto, then in BaseAPI with the migration.
4. Tests, deploy, review. Push only when the user says so.
