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

## Next (step 2)

- Push `feature/acto` when the user agrees.
- Silence the dev-only 008 warning.
- Re-run the wider e2e suite (`handles.spec.ts` especially) against the new points.
