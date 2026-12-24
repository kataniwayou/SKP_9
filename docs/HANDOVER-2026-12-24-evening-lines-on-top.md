# Handover 2026-12-24 evening: review fix, lines on top, specs 45 + live cycle

Branch `feature/acto`, main checkout SK_P11 (leave the user's uncommitted `k8s/43-processor-analyst.yaml` and
`tools/simulate-approved-feed.py` alone). **Push only when the user says so.**

## Done this session

| Commit | What |
|---|---|
| 5b04437b | Review fix: `newRoleClash(before, after)` (roles.ts). Restore ghost refuses, Push stops before dry run, chat `set_line_points` compares before/after. A point stored "both" stays tolerated. Pushed (1230bf9d..5b04437b). |
| 50a65e3e | Lines drawn above cards (`LINE_Z` in toFlow.ts); pick band trimmed 18 screen px from each end (`hitPath` in wirePath.ts, `HIT_TRIM`/`zoomOf` in edges/lineEnds.ts). Regression 45, live `e2e/live/cycle-refused.spec.ts`. **Not pushed.** |
| c2a3b790 | Every line always on top: `LINE_Z = 4000` (above dragged card `LIFTED_Z` 3000); ghost lines too (`ghostLine` in toFlow); `.react-flow__connectionline { z-index: 4000 !important }` (RF sets 1001 inline); ghost cards no longer zIndex -1. **Not pushed.** |

## User decisions (2026-12-24)

- Curves: keep today's curve ("the left column named Now as mock shows"), NOT smooth step / circle. Mock:
  https://claude.ai/artifact/PbrVtMXidPSLowNyZMrBhc (its right column was rejected).
- "the wire always be on top and not under"; "ghost steps, wire, etc. must behave the same as non ghost" (layering done;
  ghosts still not connectable: restore first; ask if they meant more than layering).
- New wire's toolbar: Remove greyed "Not saved yet": leave it.
- Run the regression suite again before the real (live) suite.

## Verified

- vitest 1448 pass, `tsc -b` clean.
- Headed: regression 43, 44, 45, handles, rules, select, ghosts pass after the change.
- Live cycle spec passed once with `ACTO_E2E_LIVE=1` (before c2a3b790; rerun).

## Resume here

1. Read the full regression run result: `C:/Users/katan/AppData/Local/Temp/claude/s/785973827311/scratchpad/regression-run.log`
   (`npx playwright test e2e/regression --headed`, started after c2a3b790). Fix real failures; lines on top can catch
   clicks on cards where a line crosses (expected) — check failures for that pattern first.
2. Then the live suite: `ACTO_E2E_LIVE=1 npx playwright test e2e/live/cycle-refused.spec.ts --headed` (run.spec /
   practical.spec only if the user wants the whole live suite).
3. Redeploy Acto to dev (dev currently `index-BLwOSBbw.js` = 50a65e3e, without c2a3b790):
   `docker build -f src/Acto/Dockerfile -t acto:local .`, `docker save --platform linux/amd64 acto:local |
   MSYS_NO_PATHCONV=1 docker exec -i desktop-control-plane ctr -n k8s.io images import -`,
   `kubectl -n skp rollout restart deploy/acto`; then `kubectl -n skp port-forward svc/acto 18083:8080` (dropped by restarts).
4. Push when the user says so.

## Leftovers

- Stale bend fields in `src/api/schema.d.ts` and `openapi/baseapi.v1.json`.
- Open: a wire dropped on a card's middle takes the top point (curve crosses the corner).

## Regression result after c2a3b790 (full `e2e/regression`, headed): 91 passed, 8 failed, 43 skipped

- 2-shared ×5 (`link()` cache line never appears), 42 (self loop a→a never appears), 1-build (`pickStep` click on `.sn`
  caught by a line): likely all one cause, not yet confirmed on screen. Lines above every card take hover and clicks
  wherever they cross a card, so the card is never hovered, its points never show, and a click on it hits the line.
- 10-placement:57 (`topAt` expects the dragged card on top; now a line there): adjust the test's `topAt` to ignore edges.
- Proposed fix (not built, user not yet asked): keep the visible stroke on top (pointer-events none, as now), but cut the
  pick band (`hitPath`) wherever it passes over any card box (all nodes, ghosts too), so cards keep hover and clicks there and
  a line is still pickable outside cards. Watch render cost: read node boxes with a cheap, equality-checked store selector.
- Then rerun the 8, the full regression, then the live cycle spec, then redeploy.

## Update: fix built (7ffcea7a), all green

- Pick band cut over every card (`hitPath(h, trim, boxes)`, `useCardBoxes` in edges/lineEnds.ts); spec 10 `topAt` looks
  through lines; spec 45 checks the card takes the press where its loop crosses it.
- Full `e2e/regression` headed: 99 passed, 43 skipped, 0 failed. Live `cycle-refused` (ACTO_E2E_LIVE=1): passed.
- Acto on dev: `index-9WS8Ej91.js` (7ffcea7a); port-forward 18083 re-opened. Not pushed: 50a65e3e..HEAD waits for the user.
