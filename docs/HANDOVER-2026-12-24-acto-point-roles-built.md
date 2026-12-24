# Handover 2026-12-24 (evening): Acto point roles: built and on dev

Branch `feature/acto`. **Nothing is pushed.** Push only when the user says so.
Earlier context: `docs/HANDOVER-2026-12-24-acto-point-roles.md` (the request), the design `docs/superpowers/specs/2026-12-24-acto-point-roles-design.md` (approved, with the mock https://claude.ai/artifact/FPoeEPHNfwYzhg9Do2Kn9p), and the plan `docs/superpowers/plans/2026-12-24-acto-point-roles.md`.

## What the user decided (2026-12-24)
- **A + B1.** Roles come from the lines and are never stored. The bend columns are dropped by a migration.
- **One role per point.** A step point a line enters is an input; one a line leaves is an output. A chevron inside the card marks it. Mixing roles is refused.
- **Cache lines have no direction.** They mark neither the cache nor the circle point. The circle shows an outward mark only on points used by entry arrows.
- **A role is settled only once a line is joined at both ends.** A drag alone, or a refused drop, leaves the point free.
- **No bending, no arrowheads.** Lines curve on their own.
- **Loops are allowed**, including a step to itself between two different points.

## Commits (after d76e6af0)
| Commit | What |
|---|---|
| e86bd74c | The step-1 review fixes (one point per side, points hidden at rest, Remove always shown, RF 008), with the loop refusal reverted. Spec 42 flipped to "loops allowed". |
| f762f287 | `design/roles.ts` (`stepPointRoles`, `wireRefusal`, `entryRefusal`, `roleClash`, `inputPointRefusal`).<br>Used by: `addWire`/`addEntry` refusals, `connect.ts` `connectionRefusal` (isValidConnection + an Output line on an invalid drop through the Board prop `onRefuse`), chat `connect`/`set_entry` (new optional `fromPoint`/`toPoint`), `set_line_points` clash check.<br>Marks: `CardHandles` `PointMark`, `CircleNode` outs, `toFlow` `markRoles`, CSS `.pt-mark`. |
| e6d56120 | BaseAPI: bend DTOs, validators and junction code gone. Migration `20261224140000_DropBends` (hand-written Designer, `dotnet ef` not installed). Bend tests deleted. |
| 3bb0e210 | Acto: `wirePath.ts` reduced to one automatic curve (`lineHalves(start,out,end,inn)`). Removed: `useBendDrag`, the bend contexts, bends in the model, save body, merge and toModel, the chat tools `bend_*`, heads everywhere. The Kibana picture draws `mark-in`/`mark-out`. New token `--b-mark`. New e2e regression 43. Specs 16, 40 and bend.spec deleted; 17/20/28/33/38/5/8/motion adjusted (subagent, written blind; 17, 20, 28, 33, 38 and 8 passed headed). |
| 80acf2b2 | An input point is `nodrag input` with `pointer-events: all` and an `onPointerDownCapture` refusal. Before this, a press on it fell through and dragged the card. That broke 41 and 43. |
| (next) | The Step tab copy: "Drag from one of the step's points (not an input) …". |

## Verified
- Unit: 116 files, 1442 tests. `tsc -b` is clean. BaseAPI builds with 0 warnings. BaseAPI tests were not run (App Control).
- Dev Postgres had no point used both ways before the migration. 6 bent wires and 2 bent cache lines became automatic curves.
- **Deployed to dev:** BaseAPI (DropBends applied, `bend_x`/`bend_y` gone) and Acto `index-B8TmHVYa.js`. Port-forwards: `svc/acto 18083:8080`, `svc/baseapi-service 18080:8080` (the services listen on 8080, not 80).
- Live Playwright check of :18083:
  - Counts equal Postgres: 5 workflows, 32 steps, 3 caches, 45 wires, 8 entry arrows, 4 cache lines, plus 1 ghost workflow `untitled-2` and its arrow.
  - 0 heads, 0 bend leftovers.
  - 30 in and 30 out marks, none on caches, no clash.
  - 54/54 line ends on their points.
  - No console errors.
- Headed e2e, first run: 41/42/43 pass after 80acf2b2. 8, 17, 20, 28, 33, 34, 38 and motion passed. 5-rules failed 4 tests only because no workflow was running. `tools/dev-up-after-restart.ps1` has since started both chains, and **its endless feed is still running** (the PowerShell task in the old session).
- Full `e2e/regression` run: see §Regression run below.

## Resume here
1. Read §Regression run. Fix real failures. The known pre-existing failure is spec 34·1 (the cache-line pick).
2. The non-regression specs (caches, copy-items, create, draft, handles, rules, save, select) have not been re-run since the connection points. `create.spec.ts:61` still speaks of the "right handle", and `handles.spec.ts` probably needs a rewrite.
3. Whole-branch review of `8e1f0124..HEAD` on the most capable model, then one fix wave. It also covers the step-1 task-9 review that never ran.
4. Redeploy Acto/BaseAPI to dev if anything changed: `docker build -f src/<X>/Dockerfile -t <img>:local .`, then `docker save --platform linux/amd64 <img> | MSYS_NO_PATHCONV=1 docker exec -i desktop-control-plane ctr -n k8s.io images import -`, then `kubectl -n skp rollout restart deploy/<x>`.
5. Leftovers: `src/api/schema.d.ts` and `openapi/baseapi.v1.json` still list the bend fields (stale; no Swashbuckle CLI offline). The uncommitted `k8s/43-processor-analyst.yaml` and `tools/simulate-approved-feed.py` are the user's own edits and were left alone.

## Regression run
Full `e2e/regression`, headed, on `index-B8TmHVYa.js` (local vite :5180), with both chains running: **92 passed, 5 failed, 43 skipped** (14.7 min). Log: the old session's scratchpad `e2e-regression.log`.
1. `10-placement.spec.ts:45`: "whatever is dragged is on top". The dragged step is not on top (another step is).
2. `10-placement.spec.ts:83`: "a drop slides clear by the gap". Expected x 697, got 436: the card did not move.
3. `13-schemas.spec.ts:382`: "drag, nudge and settle". S2 was not pushed aside (+150 expected).
4. `3-drafts.spec.ts:174`: "long edit session undoes and redoes". Timed out clicking Delete on the picked wire s1 → s2.
5. `7-cron-validation.spec.ts:56`: expected "Push ·", got "Push1". Probably the 12-15 top-bar copy, so likely pre-existing; check against `d76e6af0`.

**Suspect for 1–3 (check first):** 80acf2b2 gives an input point `pointer-events: all` + `nodrag`. A card drag that grabs near a used input point (left side by default: entry arrows and wires enter at 2) now lands on the point and does not drag. The fix is probably to keep the point small/visible-only for hit purposes, or to let a press that moves start the card drag (drop `nodrag`, keep the capture refusal only when no move follows). Then re-run 10, 13, 3, 41, 43 headed.
For 4, check whether the wire pick/toolbar changed (wires lost their `nopan` hit class with the bend removal).
