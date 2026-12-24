# Handover 2026-12-24: Acto connection points

Spec: `docs/superpowers/specs/2026-12-24-acto-connection-points-design.md`. Plan: `docs/superpowers/plans/2026-12-24-acto-connection-points.md`.
Branch `feature/acto`, commits `92773725..e61c83c2` plus this doc. **Not pushed.**

## What shipped

- **BaseAPI:** line points stored as `from_point`/`to_point` (smallint) on `step_next_steps`, `workflow_entry_steps`,
  `workflow_caches`. Card `rotation` dropped; its turns were kept as line points.
  Migrations: `20261224120000_AddLinePoints`, `20261224130000_DropRotation`.
- **Acto:**
  - Step and cache cards have four points: `p0` right, `p1` bottom, `p2` left, `p3` top.
  - The workflow is a circle with twelve points, `p0..p11`, clockwise from 3 o'clock. Unused points are hidden until hover or drawing.
  - React Flow Loose mode: you can draw from any point. A drop on a card's body takes the nearest point. A step dropped on the circle is refused.
  - Ends that share a side spread 16 px apart. Heads are paths fixed per side.
  - Wires, entry arrows, cache lines and their ghosts all share one hover glow and one selected look (`.sel`, accent, 3.6).
  - Rotate is removed everywhere.
  - Chat has a new `set_line_points` tool.
  - The Kibana picture draws the circle and each line's points.

## Deployed to dev (docker-desktop, ns skp)

- BaseAPI `baseapi-service:local`: built, imported into `desktop-control-plane`, rolled out.
  - `__EFMigrationsHistory` (column `migration_id`) shows the two migrations above at the top.
  - `rotation` is gone from the schema.
- Acto `acto:local`: rolled out. It serves bundle **`assets/index-CHBTF9AU.js`** (css `index-5u6qFq6k.css`).
- Port-forwards restarted: 18083 → svc/acto, 18080 → svc/baseapi-service.
- Live look at http://localhost:18083:
  - The real chain loads: 5 workflows, 32 steps, 3 caches.
  - Every line is drawn: 46 wires, 8 entry arrows and 4 cache lines, the same counts as Postgres.
  - Classic sides: the workflow circles have entries leaving on the right.
  - No console errors or warnings (production build).

## Tests (headed)

| Spec | Result |
|---|---|
| 41 connection points (new) | pass |
| 8 board look | 4/4 pass. The published-diagram test was re-pinned: one circle (the workflow), and a hollow `wire-head` path instead of a marker |
| 16 wire bends | 5 pass, 1 chat test skipped (as before) |
| 17 cache bends and crons | 6 pass, 1 chat test skipped (as before) |
| 38 wire grab / toolbox | 2/2 pass |
| 40 entry bend / gentle hover | 2/2 pass |

Other changes:
- `e2e/helpers.ts`: `drawWire`, `drawEntry` and `drawCacheLink` now grab `p0`, circle `p0` and circle `p6`. The old `source`, `tip` and `back` handles no longer exist.
- `39-rotate.spec.ts` is deleted.

Known pre-existing failures, not re-run: spec 34·1 (cache-line pick) and `e2e/bend.spec.ts`.

## Noted

- Under the vite dev server, React Flow logs `Couldn't create edge for target handle id "pN"` (error 008) once per edge on first load.
  - Likely cause: the first render runs before the store takes `connectionMode=Loose`, so target lookup is Strict and finds no target handle.
  - The lines render right after, every e2e that checks them passes, and the production bundle logs nothing.
  - It is noise, but worth silencing.
- The non-regression e2e specs that used the old handles (caches, copy-items, create, draft, handles, rules, save, select) were not re-run. They go through the updated helpers, except `handles.spec.ts`, which probably needs a rewrite for the new points.

## Where the build process stopped (resume here)

The build ran task by task from `docs/superpowers/plans/2026-12-24-acto-connection-points.md`, with one implementer and one reviewer per task. The ledger is `.superpowers/sdd/2026-12-24-acto-connection-points/progress.md` (git-ignored). It holds the pre-flight scan, every ruling and each task's commits.

| Task | Commits | Review |
|---|---|---|
| 1 BaseAPI points | 92773725 | clean |
| 2 drop rotation | 0971d6e9 | clean |
| 3 Acto model | 88b20e60 | clean |
| 4 geometry | c3ad4962 | clean |
| 5 board + circle | 6e4e1456, 0e594453 | clean after 1 polish round |
| 6 hover/select | 6b93263a | clean |
| 7 Kibana picture | 92c2b254 | clean |
| 8 chat set_line_points | 3d6f86fc, dc28a69f | clean after 1 fix round |
| 9 regression 41 + deploy | e61c83c2, 3503efbb | **not reviewed yet** |

Still to do, in order:
1. **Task 9 review.** The diff is packaged at `.superpowers/sdd/2026-12-24-acto-connection-points/review-dc28a69f..3503efbb.diff`, and the brief and report are `task-9-brief.md` and `task-9-report.md` in the same folder.
2. **Whole-branch final review** of `8e1f0124..HEAD`, on the most capable model, followed by its one fix wave. Include the two open points above: the dev-only 008 warning, and re-running or rewriting the old-handle e2e specs, especially `handles.spec.ts`.
3. **Delete the SDD workspace** once the final review is clean.
4. **Push `feature/acto`** only when the user says so.

Minor findings left from the task reviews (none blocking):
- PointTests has no workflow-side tests for "whole set" or "dropped".
- `clipboard.ts` has one joined line.
- `pointOfHandle` has no bounds check.
- Two ghost `.sel` wire CSS rules are duplicated.
- A picked line stays 3.6 px wide while being bent.
- The Kibana picture has no test for spread, or for entry/cache points.
- `openapi/baseapi.v1.json` is stale. `gen:api` can't run offline (the Swashbuckle CLI isn't in the feeds), so `schema.d.ts` was edited by hand.
- Two migrations had their Designer and snapshot files written by hand (no `dotnet ef` here). Both applied cleanly on skp-test-pg and on dev.

## Next (step 2)

Step 2 is moving a line's end from one point to another without deleting the line (React Flow `onReconnect`). It needs its own brainstorm and mock first, as agreed with the user.

Approved mock for step 1: https://claude.ai/artifact/E6FR1zM1agooVRLZ5pAaLQ. The spec is `docs/superpowers/specs/2026-12-24-acto-connection-points-design.md`.
