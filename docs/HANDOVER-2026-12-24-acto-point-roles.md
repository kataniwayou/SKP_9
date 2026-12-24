# Handover 2026-12-24 (late): Acto, point roles and automatic curves

Branch `feature/acto`. The last commit is `d76e6af0`. Nothing new is committed, nothing is deployed and nothing is pushed.
Dev still serves the connection-points build `index-CHBTF9AU.js`. Port-forwards: 18083 → svc/acto, 18080 → svc/baseapi-service.

Earlier context: `docs/HANDOVER-2026-12-24-acto-connection-points.md`, which covers step 1 of the connection points: four points per card, the circle with twelve, and `from_point`/`to_point` in BaseAPI.

## 1. Uncommitted work in the tree (21 files + spec 42)

The user reviewed the step-1 board and asked for six changes. All six are built, but item 2 is now being undone (see §2).

| # | User's point | What was built | Files |
|---|---|---|---|
| 1 | "it always connect to one single contact point in card side. today it create gap" | The 16 px spread is gone everywhere: `spread()` in `points.ts`, `spreadEnds` in `toFlow.ts` (now `markUsed`, which only marks used points), the offsets in `edges/lineEnds.ts`, and the spread in the Kibana picture `design/diagramSvg.ts`. `LineEnds` has no offsets. | points, toFlow, lineEnds, diagramSvg |
| 2 | "you cannot circulize the wire like you cannot duplicate" | `addWire` refused loops (to itself, or back up the chain), with an Output line naming the path. **The user then reversed this: free style, loops allowed. Revert it** (see §3). | `design/edits.ts` (+ test), `changes.test.ts` (`rawWire` helper), chat `connect` description, `prompt.ts` connect line |
| 3 | "wires that toolbar only contains delete option ... inconsistent" | Remove is always shown beside Delete and greyed with "Not saved yet" until BaseAPI holds the item. This covers every kind (lone toolbar), and the selection bar shows "Not all saved yet". | `Toolbar.tsx`, `SelectionBarView.tsx` (+ tests), e2e 34 |
| 4 | "on idle the card shows four grey points ... only as a part of hover, like the workflow circle" | One CSS rule for cards and the circle: an unused point has opacity 0 and shows on node hover or while drawing; a used point always shows. | `board.css` |
| 5 | "review on all components and verify consistency" | Chat prompt and tools: "triangle" became "circle", and the chat now says lines are moved by delete-and-redraw. The dev-only React Flow **error 008** is fixed: `toFlow` declares each point as a target as well as a source. | `prompt.ts`, `chat/tools/*.ts`, `toFlow.ts` |
| 6 | "I stick with the option of delete in order of relocate the wire" | **Step 2 (onReconnect) is dropped.** A line is moved by deleting it and drawing it again. | prompt/tool text only |

Status:
- Unit tests pass: 116 files, 1462 tests. `tsc -b` is clean.
- Specs 41 and 42 pass headed.
- New spec: `e2e/regression/42-one-point-no-loops.spec.ts` covers items 1–4. **Its loop part must be flipped** once loops are allowed again.
- The broad headed run (regression 8, 16, 17, 34, 38, 40, 41, 42 plus caches, copy-items, create, draft, handles, rules, save, select) was killed by a 15-min timeout at 78/80. Only the tail of the log survived. Known failure: `select.spec.ts:102`, where a cache line's toolbar never appeared. Failures 1–15 are unknown. Run it again after the new build, in the background, keeping the full log.

## 2. New direction (user, 2026-12-24 late): make the designer simpler

User's words: "I want to make the designer simpler":
1. "on the earlier versions the user cannot curve the wire, it behave automatically". **Bending goes away** for wires, entry arrows and cache lines, both drag and chat (`bend_wire`, `bend_entry`, `bend_cache_line`).
2. "when user attach card contact point the specific point become input point with arrow image inside the card, if wire getting out from contact point it become output point with image of arrow direction of out".
3. "the approach of freestyle is determine therefore allow to user to create circular wire". **Loops are allowed.**

Settled in conversation:
- **One role per point** (user: "refuse it, one role per point"). A point a line enters is an input. Drawing out of it is refused, and so is dropping onto an output point. A point is free again once its last line is gone.
- The user: "since you mark the contact point as input therefore the direction is settled". The point's arrow shows the flow, so **the arrowheads on lines go** (plain curves). Claude proposed this; the user's wording implies it, but confirm it in the design.

Proposed, **awaiting the user's pick**: "A + B1?"
- **A (recommended):** derive the role from the lines; store nothing new. The alternative was to store a role per point in BaseAPI, which was rejected as able to drift.
- **B1 (recommended):** drop the bend columns with a migration, as rotation was dropped (`20261224130000_DropRotation` is the pattern), and remove the chat bend tools and the drag code (`useBendDrag`, the bend contexts, `bent()` in `wirePath`). **B2:** keep the columns and ignore them.
- Claude's calls, open to correction:
  - Used circle points show an outward arrow (a workflow only sends).
  - Used cache points show an inward arrow (a cache only receives).
  - Existing dev rows that have a point with lines both in and out are checked in Postgres and listed for the user, not silently changed.
  - Loops: revert the refusal.

## 3. Resume here

1. Get the answer to "A + B1?".
2. Write the full design: `docs/superpowers/specs/2026-12-24-acto-point-roles-design.md`. Run the builder check, then make a **mock** (an artifact, as for step 1, whose approved mock was https://claude.ai/artifact/E6FR1zM1agooVRLZ5pAaLQ) showing the in/out arrows inside the cards and on the circle, and lines without heads. The user approves the mock and the doc before any build.
3. Writing-plans, then build. The build includes:
   - reverting the loop refusal (`addWire` back to the duplicate check only; delete the loop test; restore the old "allows a wire from a step to itself" test; the `connect` description and prompt line say loops are checked at Start; flip spec 42's loop section)
   - removing bends end to end
   - the point-role rule in `connectionKind`/`connectionEnds` and `set_line_points`
   - the arrow marks in `CardHandles`/`CircleNode`
   - removing the line heads (`headPath`, `.wire-head`, `.entry-head`, and the Kibana picture's heads)
   - Kibana picture parity
4. Commit the §1 work first (it is still uncommitted), as its own commit, with the loop part reverted.
5. Full headed e2e, deploy to dev (BaseAPI migration + Acto), then a whole-branch review.
6. Push only when the user says so.

Leftovers carried from the step-1 handover:
- The task-9 review and the whole-branch review never ran. Fold them into step 5.
- Minor findings are listed in the step-1 handover.
- `openapi/baseapi.v1.json` is stale (no Swashbuckle CLI offline).
