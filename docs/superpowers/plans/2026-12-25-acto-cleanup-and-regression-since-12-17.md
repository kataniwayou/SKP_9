# Acto + BaseApi cleanup, and a headed regression for everything since 2026-12-17: plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** First remove the old code that the 12-17..12-24 work left behind in Acto and BaseApi. Then pin every change since 2026-12-17 with headed Playwright regression specs. The specs check the UI with Playwright and the real workflows with the orchestrator's own records in Elasticsearch. They run on complex workflows, and every positive check is paired with a false-positive check that must come out negative.

**Architecture:** Task 1 is the cleanup. It ships alone and is guarded by the existing suite. Tasks 2–6 add four new specs: `49` (non-live UI), `50` (live, complex graph, ES), `51` (live, false positives and negative controls) and `52` (deployed pod, read-only). They share one new helper module, `e2e/complex.ts`. Task 7 is the batch run and the README. This plan supersedes `2026-12-19-acto-regression-since-12-17.md`, which was never built (there is no spec 36). Its R2, R3, R4 and R5 are folded in here.

**Tech stack:** Playwright headed (`npm run e2e:watch`, `ACTO_SLOWMO=350`), the vite dev server from the working tree, BaseAPI on `localhost:18080`, ES on `localhost:19200`, Prometheus on `localhost:19090`, and the deployed Acto pod on `localhost:18083`. `stack.ts` (`settledLogs`, `ENTRY_DISPATCHED`, `HANDED_OFF`, `ENTRY_COMPLETED`, `ADVANCED_ANYWAY`, `FROZEN_SKIPPED`, `readAll`, `realDifferences`, `stopAndWait`), `seed.ts`, `prom.ts` (`oracle`) and `metrics.ts`.

**Spec:** the user's request of 2026-12-24 ("overview on acto code and baseapi and verify cleanup of old code. gather all the modifications and plan ui in head e2e regression tests that include all the modifications. verify by es logs for real workflows and playwright for ui, also the workflows must be complex. need to tests false positive too"), plus the commits `12248a36..1f02a3a7`.

## The changes since 2026-12-17

| # | Change | Commits | Pinned today | New pin |
|---|---|---|---|---|
| C1 | Sticky metrics: pin from the Metrics tab, drag anywhere, drop on the top bar, a click opens the processor alone; narrower top-bar buttons | 277ca036, f245c16b | 30–32 (seeded) | 50 · S (vs Prometheus during a real run), 52 |
| C2 | Accent per `ACTO_ENV`; clearer dark green and pink | 79c034a9, 592f3d96, 4f96b6c1 | 35 (env faked) | 52 (deployed pod) |
| C3 | Remove beside Delete; many-pick question names 3 + "and N more", stays on the board | 69f71764..ba397c04 | 34, 37 (seeded) | 50 · R (Remove after a real run, ES quiet) |
| C4 | Memory row "growing" only if full within 24 h | 8a8be939 | unit | 50 · M (vs Prometheus) |
| C5 | Wire grab band 14 screen px, hover halo; toolbox Steps reorder by drag | ce3d13b2 | 38 | 49 · A at zoom 0.5 and 2 |
| C6 | Rotate added (bddeecf6, 76a17aed), then removed: turns became line points | 0971d6e9, 6e4e1456, e61c83c2 | 41 | 49 · B (no Rotate anywhere: toolbar, chat tool list, API row) |
| C7 | Bends dropped (migration DropBends); automatic curves, no arrowheads | 1230bf9d, e6d56120, 3bb0e210 | 41, 44 | 49 · B (no grab bends a line); Task 1 cleans the API docs |
| C8 | Line points on the model and API (from/to on wires, entry arrows, cache lines), merged, pasted, in the Kibana picture; chat `set_line_points` | 92773725, 88b20e60, c3ad4962, 92c2b254, 3d6f86fc, dc28a69f | 41, 44, 47 | 50 · G (points survive Push, Start, a run and a reload; the stored diagram SVG draws them) |
| C9 | One point per side, 12 on the circle, draw from any point, points hidden at rest | 6e4e1456, e86bd74c, 0e594453 | 41, 42, 47 | 50 (built with the mouse on non-classic sides) |
| C10 | Point roles: one role per point, chevrons, input press says why, a click never connects, never both entered and left | f762f287, 80acf2b2, 463ce431, 5b04437b, cb69adce | 43 | 51 · F2 |
| C11 | Header grab moves the card | 507f11af | 44 | 49 · C (grab on every side's catch zone edge) |
| C12 | Lines on top, never take a card's hover or press | 50a65e3e, c2a3b790, 7ffcea7a | 45 | 50 (on a dense running graph) |
| C13 | One hover glow; picked line keeps its colour with a neutral halo | 6b93263a, 2252b52e, 9e1a9a91 | 45 | 50 · L (on running lines of every condition) |
| C14 | Drawing cursor says whether the drop is taken | 13567b6f | 46 | 51 · F2 |
| C15 | Turbo look: gradient frame, heart badge (only the heart beams), running ring green, picked card halo, toolbox look | a840b120, 03e80a70, be80af28, 3c99dab5 | 8, 47 | 50 · L (green only while live, per ES), 52 |
| C16 | Points 5 px hollow ring on the edge, chevron beside, steady on hover | 7a325147, 3c99dab5, 26ff340e | 47, 48 | 50 (after a run and a reload) |
| C17 | Cycles refused at Start | 50a65e3e (live spec) | live/cycle-refused | 51 · F1 (ES shows nothing ran) |
| C18 | This plan's cleanup (Task 1) | — | — | whole suite stays green |

## Global constraints

- The write guard in `e2e/fixtures.ts` holds. Only `e2e-` rows are created or changed. A real row may change only in `boardX`, `boardY` and `updatedAt`. Start and Stop are allowed only for `e2e-` workflows this run made, and only when `ACTO_E2E_LIVE=1`.
- Every Start sits inside `try/finally` with `stopAndWait(id)`.
- Real workflows are never started, stopped or edited. Every live test ends by asserting that `realDifferences(before, after)` is empty and that the real workflows were undisturbed in ES. "Undisturbed" means: dispatches keep coming at the cron period, no gap is longer than 2 periods, there is no second start, and every dispatch older than one period has finished.
- ES windows are [action − 5 s, now], read through `settledLogs`. Allow up to 2 cron periods of jitter. Never compare exact times.
- Names: `e2e-r50-…`, `e2e-r51-…`. Cron: `*/10 * * * * *`.
- Evidence goes to `test-results/regression-{49..52}-evidence.json`: ids, windows, the ES counts per check, the UI text read, and the oracle values.
- **False-positive rule:** every positive assertion that reads ES or geometry is paired with a check that the same reader can say no. Either a negative case must give a non-zero difference, or the positive case must have a minimum count (for example "≥ 2 `HANDED_OFF` records", never "no error found" alone). An empty ES window always fails as "no evidence"; it never passes.

## Review focus

1. **A vacuous pass:** ES is empty (collector down, wrong index or window), so "no unexpected handoff" passes with nothing. Pinned by `expectEvidence()` in Task 2, used by every ES check.
2. **A wire taken against its condition:** a step whose result is Completed hands off to a Failed-only or Never successor. Pinned in 50 · E by the condition oracle, and by 51 · N1, where a sabotaged oracle must fail.
3. **Points that drift after the round trip:** Push, Start, run, reload, and the line no longer ends on its point. Pinned in 50 · G, both before and after the run.
4. **The UI says live while ES says stopped (or the other way round):** a green ring or beating heart on a stopped workflow. Pinned in 50 · L against `/orchestration/live` and the last ES dispatch.
5. **Remove after a real run leaves a schedule behind:** a dispatch after the Remove. Pinned in 50 · R over 3 periods.

---

### Task 1: Remove the old code (Acto + BaseApi)

All of it was found by the two sweeps of 2026-12-24. Each item was verified dead by greps.

**Files:**
- Regenerate: `src/Acto/openapi/baseapi.v1.json` and `src/Acto/src/api/schema.d.ts`, from the running BaseApi (`curl localhost:18080/swagger/v1/swagger.json`, then the `openapi-typescript` script in `package.json`). This removes the `*BendDto`/`*Bends` fields, the 7 removed paths and about 35 orphan types, and adds `wirePoints`, `entryPoints`, `cachePoints` and `*PointDto`.
- Modify `src/Acto/src/board/board.css`. Delete the rules that are entirely overridden: 63–64 (except the scale at 66 and the cursor at 67), 93–96, 104, 119–124, 148, 207, 212, 229 (`.on` part), 232 and 375. Rewrite the stale comments at 1–2, 118, 250 and 357–358 so they say LINE_GAP 0 and the 5 px ring.
- Modify `src/Acto/src/tokens.css:44,96`: drop `--handle-dark`.
- Modify `src/Acto/src/board/toFlow.ts:250,344`: drop `cron` from the entry-edge data, and update `toFlow.test.ts:116,138`.
- Modify `src/Acto/e2e/helpers.ts:203-206`: `dragFromHandle` drops the `.target` branch.
- Delete unused exports: `CACHE_TONE`, `SelectField`, `JsonView`, `pushDown`, `dictText`, `dictPretty`, `workflowFromDto`, `cacheFromDto` and `EntityReadDto`. Delete test-only exports together with their tests: `model/entityNames.ts`, `togglePick`, `lastPick`, `linePath`, `clearSlot`, `roleClash`. Delete `client.ts` `putEntity`, `createAssignment`, `deleteAssignment`, `getStep`, `getProcessor` and `getSchema`, with their `client.test.ts` cases, and adapt `board/testApi.ts`.
- Comments: `board/visible.ts:165`, `App.tsx:524`, `shell.css:41` (board chip).
- BaseApi: `src/BaseApi.Core/Configuration/RedisProjectionOptions.cs:9-21` and `src/BaseApi.Service/appsettings.json:33-37`. Drop `ProcessorKeyTtlDays` and `Serialization.JsonOptions`, which nothing reads.
- Docs: add a "removed 2026-11-24 (3b421fbd)" header to `docs/valence/*.md`.
- **Keep** (verified in use): `WorkflowEntity.Design` (kept on purpose, no data loss), `Layout` (`LocationFill`), the `Molecule` feature name, cache-items PUT/POST, `by-source-hash`, `{id}.svg`, `CLASSIC`, `LINE_GAP`, `.entry-cron` and `.pt-mark`.

- [ ] **Step 1:** Run `npx tsc -b && npx vitest run` in `src/Acto` before any change, and record the counts.
- [ ] **Step 2:** Regenerate the OpenAPI JSON and `schema.d.ts`. Expected: `grep -c "Bend" src/api/schema.d.ts` is 0 and `grep -c "PointDto" src/api/schema.d.ts` is at least 3. `tsc -b` stays clean. If it doesn't, the hand-edited types differed from the server, so fix the caller, not the generated file.
- [ ] **Step 3:** Make the CSS, token, export and comment deletions above. Then `tsc -b && vitest run` gives the same pass count, minus the deleted tests.
- [ ] **Step 4:** Visual guard. The geometry and look specs run headed: `npx playwright test --headed e2e/regression/8-board-look.spec.ts 41-* 42-* 43-* 44-* 45-* 46-* 47-* 48-* e2e/handles.spec.ts`. Expected: all pass. A dead-CSS deletion that was not dead shows up here as a size, colour or cursor failure.
- [ ] **Step 5:** BaseApi: `dotnet build` the solution. The unit tests are blocked by App Control on this machine (see memory `dev-machine-quirks`), so run `dotnet test --filter RemovedEndpoints|PointTests` only if the quirk allows it, and otherwise note that it was skipped. Redeploy BaseApi only if appsettings changed in the image.
- [ ] **Step 6:** Commit Acto and BaseApi as two commits: `chore(acto): drop dead CSS, exports and stale API types; regenerate from BaseApi` and `chore(baseapi): drop unread Redis projection options`.

### Task 2: `e2e/complex.ts`, the complex graph and the readers that can say no

**Files:** create `src/Acto/e2e/complex.ts`, and test it in `src/Acto/e2e/regression/50-complex-live.spec.ts` (Task 3).

**Interfaces (produces):**
- `buildComplex(page, P: string): Promise<Complex>`. The graph is built with the real mouse, point to point (`dragFromHandle` from `pt(node, n)`), so the new points are exercised. It uses these real processors:
  - `W1` (circle p0) → `E` = `archive-expander`, payload `{"maxDepth": 2}`, cron `*/10`.
  - `W2` (circle p3, bottom) → `N` = `sk-normalizer`, cron `*/10`; a second entry `W2` → `R0` = `outcome-recorder`.
  - `E` p0 → `C` = `archive-collapser` p2, condition Completed.
  - `E` p1 (bottom) → `RF` = `outcome-recorder` p3, condition Failed.
  - `E` p3 (top) → `RA` = `outcome-recorder` p1, condition Always.
  - `C` p0 → `RN` = `outcome-recorder` p2, condition Never.
  - `N` p0 → `RC` = `outcome-recorder`, condition Completed; `N` p1 → `RX` = `outcome-recorder`, condition Failed.
  - One cache `K` on `W1`, from circle p6 to cache p1.
  - `W3` → `E` (a shared entry step), so one graph is entered by 3 workflows.

  That gives 3 workflows, 9 steps, 4 conditions plus Never, a cache line and lines on all 4 sides. `Complex` = `{ ids: Record<string,string>, wires: { from: string; to: string; cond: 1|2|3|4|5; fromPt: number; toPt: number }[], entries, cacheLines }`.
- `accepts(cond: number, result: 'Completed'|'Failed'|'Cancelled'): boolean`, the oracle for the condition table in `src/model/entryConditions.ts`: Completed 1, Failed 2, Cancelled 3, Always 4 (any result), Never 5 (none).
- `routeOf(workflowId, from, to): Promise<{ results: Map<stepId, Result[]>; handoffs: Array<{ from: stepId; to: stepId; corr: string }> }>`. It reads `ENTRY_COMPLETED`/`HANDED_OFF`/`ADVANCED_ANYWAY` and the step outcome records through `settledLogs`. Results come from the `{Result}` attribute.
- `expectEvidence(records: unknown[], what: string, min = 1)`. It fails with "no evidence: …" when there are fewer than `min` records. Every ES assertion calls it first.
- `expectToFail(fn: () => Promise<void>, why: string)`. It runs a check against sabotaged input and fails if the check passes. This is the negative-control helper.
- `lineOnPoints(page, edge, fromPt, toPt, tol = 1.5)`, lifted from spec 47 (`lineEnds` + `centreOf`) and shared.

- [ ] **Step 1:** Write `accepts` with an inline table test in 51 · N0: `accepts(4,'Failed')` is true, `accepts(5,'Completed')` is false, `accepts(1,'Failed')` is false.
- [ ] **Step 2:** Implement `buildComplex`. Lay the steps 340 px apart on a grid, so every line runs clear (the `draw` helper of spec 47, then `clickEmptyBoard`).
- [ ] **Step 3:** Implement `routeOf`, `expectEvidence`, `expectToFail` and `lineOnPoints`. `expectToFail` uses `try { await fn() } catch { return } throw new Error('false positive: ' + why)`.
- [ ] **Step 4:** Commit `test(acto): complex graph builder and ES readers that can say no`.

### Task 3: Spec 50, the complex graph run live (ES + Playwright)

**Files:** create `src/Acto/e2e/regression/50-complex-live.spec.ts` (`ACTO_E2E_LIVE=1`, serial, `actionTimeout 60_000`).

- [ ] **50 · G, geometry and round trip.** `buildComplex`, then Push. For every wire, entry and cache line, `lineOnPoints` gives the stored `fromPt`/`toPt` (read back from `/workflows`, `/steps`, `wirePoints`/`entryPoints`/`cachePoints`). After a reload, the same. `GET /workflows/{W1}.svg` contains one marker per used point (count equal to `Complex`). For each point at rest (C16): it is 5 px, sits on the edge mid-side, and its centre moves < 0.2 px on hover.
- [ ] **50 · E, it runs as drawn (ES).** Start `W1`, `W2` and `W3` from the toolbar. Wait 3 periods (30 s plus settle). Then, for each workflow:
  - `expectEvidence(dispatched, 'W1 dispatches', 2)`.
  - For every wire `a → b` where `a` reported a result `r`: if `accepts(cond, r)`, at least one `HANDED_OFF` `a → b` exists for that correlation; otherwise none does. The `RN` (Never) wire must have 0 handoffs while `C` has ≥ 1 Completed, so it is a positive and a negative in the same run.
  - Cache `K` was uploaded before the start (spec 22's verify record).
  - The shared step `E` entered by `W1` and `W3` has dispatches carrying both workflow ids.
- [ ] **50 · L, the look follows the truth.** While running: each running workflow's circle has the green ring and its steps' hearts beat (`.beat` animation name not `none`) only for processors that are healthy in `/processors/liveness`. Hover each line (one of each condition colour): the glow appears, and the line keeps its `color` when picked, with `.line-halo` stroke set. Press on the middle of a card that a line crosses: the card is picked, not the line (C12). After Stop (`stopAndWait`): the rings go out within 2 s, and ES has no `ENTRY_DISPATCHED` for these workflows after the stop + 1 period.
- [ ] **50 · S, sticky vs Prometheus (C1).** Pin `archive-expander` and `outcome-recorder` from the Metrics tab, then drag them to the other order. At 3 polls during 50 · E, each entry's text equals `stickyFor(oracle(pid, t))`, and at least one poll shows handled > 0 while ES has a completion in that minute. A click opens Processor › Metrics alone.
- [ ] **50 · M, Memory row (C4).** For each running processor, the Memory row is red "full in …" only when `(limit − mem) / trend < 24 h` and `trend > 0` (extend `prom.ts` `oracle` with `memory`, `memoryLimit` and `memoryTrend`). Allow up to 3 polls.
- [ ] **50 · R, Remove after a real run (C3).** While `W2` runs, Remove is disabled with the title "Stop the workflow first". After Stop, multi-pick `W2`, `RC` and `RX` → Remove. The question names 3. The rows answer 404 and no ghost is shown. ES over the next 3 periods has no dispatch for `W2`'s id. `W1` and `W3` (stopped) are untouched in BaseAPI.
- [ ] **50 · Z, real workflows undisturbed:** `realDifferences` is empty, and every real live workflow passes the "undisturbed" check from the Global constraints for the whole spec window.
- [ ] Run `ACTO_E2E_LIVE=1 npm run e2e:watch -- e2e/regression/50-complex-live.spec.ts`. Expected: pass, with the evidence file written. Then commit.

### Task 4: Spec 51, false positives and negative controls (live)

**Files:** create `src/Acto/e2e/regression/51-false-positives-live.spec.ts`.

The UI must not claim success when the backend refuses (F), and every reader must be able to fail (N).

- [ ] **F1, cycle refused, nothing runs.** Build an `E → C → E` loop with points. Push stores it. Start is refused, Output names the cycle, and the circle shows a count. ES over 2 periods has 0 `ENTRY_DISPATCHED` for that id, and `/orchestration/live` does not list it.
- [ ] **F2, refused connections leave nothing.** Drag onto an output point, onto the start point itself, step onto circle, and into a point already used as an output (C10). For each: the cursor is `not-allowed` during the drag (C14), no edge appears, the unsaved count is unchanged, and Push sends no wire (`/model/apply` is not called for it).
- [ ] **F3, a press is not a drag.** A click on an input point shows its reason in Output and moves nothing (`flowPos` unchanged). A click on any point never connects.
- [ ] **F4, a stopped workflow never looks live.** A seeded `e2e-r51-idle` workflow that was never started has no green ring and no beating heart for 3 polls, and ES has 0 dispatches for it.
- [ ] **N0, oracle table** (Task 2 Step 1).
- [ ] **N1, the route check can fail.** Feed `routeOf` output from 50 · E-style data (a fresh small `E → RC` run) into the route assertion with the condition swapped to Never. `expectToFail` must catch it.
- [ ] **N2, the evidence check can fail.** `expectEvidence` over a window in the future (empty) must throw "no evidence".
- [ ] **N3, the geometry check can fail.** `page.addStyleTag('.react-flow__handle.port{margin-left:2px}')`, then `expectToFail(() => lineOnPoints(...))`. Remove the tag and it passes again.
- [ ] **N4, the undisturbed check can fail.** Run it for a seeded e2e workflow that was stopped mid-window. It must report the gap.
- [ ] Run headed and live, then commit.

### Task 5: Spec 49, UI without the stack running anything (non-live)

**Files:** create `src/Acto/e2e/regression/49-since-12-17-ui.spec.ts` (seeded, nothing started).

- [ ] **A (C5):** the grab band and hover halo at zoom 0.5, 1 and 2. A press 6 px off a line picks it; 9 px off does not. Toolbox Steps drag-reorder survives a reload.
- [ ] **B (C6, C7):** the toolbar of a step, a workflow and a cache has no Rotate. The chat's tool list (from `src/chat/tools`) has no `rotate_blocks` or `bend_*`. A stored row has no `rotation` or `*Bends` field. Dragging a line's middle moves nothing and stores nothing.
- [ ] **C (C11):** on each side, a header press 8 px inside the frame drags the card, and a press on the point's outer catch zone starts a line.
- [ ] **D (C8, chat):** `set_line_points` through the chat test harness (`chatTurn.ts`, scripted model) moves a wire end to p3. The line redraws there. Undo restores it. Push stores `toPoint: 3`.
- [ ] Run headed, then commit.

### Task 6: Spec 52, the deployed pod (read-only, `localhost:18083`)

- [ ] `test.use({ baseURL: process.env.ACTO_DEPLOYED ?? 'http://localhost:18083' })`. It writes nothing (the guard refuses any write).
- [ ] The bundle `index-*.js` equals the one built from HEAD (`vite build` manifest), so the deploy is current. `--accent` computes to dev green in light and dark (C2). Top-bar padding is 7 px (C1). The card frame is a conic gradient, the heart badge exists, and the points are 5 px rings (C15, C16).
- [ ] Commit.

### Task 7: The batch, the README, the record

- [ ] Non-live batch, headed: `npx playwright test --headed e2e/regression` (expect all pass, live ones skipped).
- [ ] Live batch: `$env:ACTO_E2E_LIVE='1'; npx playwright test --headed e2e/regression/50-* 51-* 52-* e2e/live/cycle-refused.spec.ts`. Expect all pass and teardown to report "e2e- rows left: 0; real rows changed beyond location: 0".
- [ ] `e2e/regression/README.md`: add a "Coverage, 2026-12-17 → 12-24" table (C1–C18 → spec · test) and a "Last run" line with both counts.
- [ ] Commit. Push only when the user says so.
