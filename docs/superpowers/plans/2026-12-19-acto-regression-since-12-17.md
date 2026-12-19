# Acto regression since 2026-12-17: plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Headed Playwright regression tests that pin every change made since the start of 2026-12-17. The UI is checked with Playwright, and the real workflows are checked with the orchestrator's and processors' own records in Elasticsearch: every change must leave the real workflows undisturbed, and the changes that start or stop something must do exactly that.

**Architecture:** There is one new live spec, `src/Acto/e2e/regression/36-since-12-17-live.spec.ts`, which runs only when `ACTO_E2E_LIVE=1`. It reuses `stack.ts` (`settledLogs`, `ENTRY_DISPATCHED`, `ENTRY_COMPLETED`, `readAll`/`realDifferences`), `prom.ts` (`oracle`), `metrics.ts` (sticky helpers) and `seed.ts`. There is one batch command for the whole set (Task 6). The specs already written on 12-17 (25, 30–35) stay as they are; this plan fills what they leave unchecked: the real workflows in ES, Remove after a real run, the deployed pod's look, and the Memory rule.

**Tech stack:** Playwright headed (`npm run e2e:watch`, `ACTO_SLOWMO=350`), with the vite dev server from the working tree. One check (R4) goes to the deployed pod at `localhost:8080`. BaseAPI is on `localhost:18080`, ES on `localhost:19200`, Prometheus on `localhost:19090`, and `tools/simulate-endless-feed.py` keeps the chain busy (`npm run e2e:metrics`).

## The changes since 2026-12-17

| # | Change | Source | Pinned today | Gap this plan fills |
|---|---|---|---|---|
| C1 | Metrics tab Memory row: memory counts as growing only if it would fill within 24 h. Slower creep is steady. | `8a8be939` | unit (`derive.test.ts`) | R5: each running processor's Memory row against Prometheus |
| C2 | Remove beside every Delete: asked once on the toolbar or bar, then deleted in BaseAPI in one stage. No ghost, no undo, other unsaved edits kept. Remove re-reads the stamps of the rows it updated. | `69f71764`, `17429f21`, `e033c7e6` | 34 (seeded rows, nothing started) | R2: a workflow that really ran is refused while it runs, then removed after Stop; ES shows it never fires again |
| C3 | A ghost's Remove is now Dismiss. | `17429f21` | 34 | R1: done with real workflows running; ES shows them undisturbed |
| C4 | Layers ▾ and Show ▾ close on any press outside them. | `17429f21` | 34 | none (UI only) |
| C5 | The accent follows `ACTO_ENV`: emerald on dev, pink on prod; clearer dark tints. | `79c034a9`, `592f3d96` | 35 (env faked) | R4: the deployed dev pod really is emerald, with the DEV tag |
| C6 | No Metrics chips on the board; the Layers › Metrics tick only shows Processor › Metrics. | `192c310f` | 30–32 (reworked, 10/10) | R1: no chip appears while every other feature is in use |
| C7 | `StudioApi` → `ActoApi` rename. | `12248a36` | `tsc -b`, unit tests | none: no UI |
| C8 | Sticky metrics: a tick on the Metrics tab pins a processor's waiting │ handled/s to the top bar, between View and Changes. Each entry is a column (name above the numbers) in the chip's colours. Drag or Alt+←/→ reorders. A click opens Processor › Metrics. Kept per browser. The top bar's buttons are narrower (padding 10 → 7 px). | uncommitted (built 12-17, approved mock AxM2cnxq) | 30 · M6, 25 (padding), unit | R3: the entries follow a real run of an e2e- workflow (Prometheus) while ES shows it running |
| C9 | `tools/simulate-approved-feed.py`: 30 files every 20 s over 5 artists, workflow `8cfdbcdb…`, needs the chain's entry cron `*/10 * * * * *`. | uncommitted (user's) | none | R6 (optional, own flag): two feed cycles complete in ES, the importer's sticky entry is not red |
| C10 | `k8s/43-processor-analyst.yaml`: the analyst's API key changed. | uncommitted (user's, never committed) | none | R6 notes analyst errors in ES only as evidence; no assertion (not Acto) |

## Global constraints

- The write guard (`e2e/fixtures.ts`) holds: only `e2e-` rows are created or changed. A real row may change only in `boardX`, `boardY` and `updatedAt`. No spec changes a real cron (R6 *checks* that the chain's cron is already `*/10` and skips if not).
- Start and Stop are used only on `e2e-r36-…` workflows. Real workflows are never started or stopped. If a test fails after a Start, its `finally` stops the workflow (pattern of 31 · D2).
- Each R test opens with these preconditions: `GET /orchestration/live` is non-empty, ES and Prometheus answer, and `skp-kafka` is running. Each failure message names the fix (`tools/dev-up-after-restart.ps1`, the port-forwards).
- Evidence goes to `src/Acto/test-results/regression-36-evidence.json`: per-workflow dispatch and completion stamps, the window t0..t1, the UI text that was read, and the oracle values.
- The ES window is [the action's time − 5 s, now], read through `settledLogs` (it waits until the count stops growing). Never compare exactly across time; allow up to 2 cron periods of jitter.

## Tasks

### Task 1 · R1: every 12-17 feature in use, real workflows undisturbed (ES)

**Files:** create `e2e/regression/36-since-12-17-live.spec.ts`.

- [ ] Seed e2e rows of every kind: a step, a cache, a schema orphan, and a workflow with an entry (pattern of 34's `SEED`, names `e2e-r36-…`). Note t0 and each real running workflow's id and cron (`/orchestration/live`, `/workflows`).
- [ ] In the UI, with Metrics on at 5 s:
  - stick two running processors and drag them into the other order (C8);
  - Remove the seeded step through the toolbar's question, then Remove the cache and the schema from the selection bar (C2);
  - Delete and Push one seeded row so it becomes a ghost, then Dismiss it (C3);
  - open Layers, then Show, closing each with a press on the board (C4);
  - toggle the theme twice;
  - assert that no `[data-testid="entrance-chip"]` element ever appears (C6).
- [ ] ES for t0..t1, for each real running workflow: `ENTRY_DISPATCHED` keeps coming at its cron period, with no gap over 2 periods and no second start; every dispatch in the window that is older than one period has an `ENTRY_COMPLETED` with the same correlation id.
- [ ] BaseAPI: `realDifferences(before, after)` is empty, the removed rows answer 404, and no row of the dismissed ghost is left.

### Task 2 · R2: Remove after a real run (ES + UI)

- [ ] Seed `e2e-r36-wf` → step on `EXPANDER` with cron `*/10 * * * * *` (as 31's `seedChain`). Start it from the toolbar. ES: one `ENTRY_DISPATCHED` and its `ENTRY_COMPLETED` for the workflow's id within 2 periods.
- [ ] While it runs, the toolbar's Remove is disabled, titled "Stop the workflow first", and no question opens.
- [ ] Stop it from the toolbar, then wait until `/orchestration/live` no longer lists it.
- [ ] Remove → question → Remove: the workflow, its assignment and its entry rows answer 404, no ghost is shown, Undo is disabled for it, and Push stays as it was (any other unsaved edit is still there and still pushes).
- [ ] ES for 3 periods after the Remove: no `ENTRY_DISPATCHED` with this workflow's id, and no error record naming it (orchestrator `severity_text: Error` with its id).

### Task 3 · R3: sticky entries follow a real run (Prometheus + ES)

- [ ] Stick the archive-expander's processor. Start `e2e-r36-wf` (Task 2's seed, a fresh copy).
- [ ] At 3 polls, the entry's text and tones equal `stickyFor(oracle(pid, t))`; at least one poll shows handled > 0 while ES shows at least one `ENTRY_COMPLETED` for the workflow in that minute.
- [ ] Click the entry: Processor › Metrics opens on a step running that processor; the tab's raw line equals `rawFor(oracle)`.
- [ ] Stop the workflow. The entry stays (the processor is still used by the real chain) and keeps matching the oracle. Untick, and the box is gone.

### Task 4 · R4: the deployed pod's look (Playwright on localhost:8080)

- [ ] A `test.use({ baseURL: process.env.ACTO_DEPLOYED ?? 'http://localhost:8080' })` block that writes nothing: the page answers 200, `/env/config` says `dev`, `--accent` computes to emerald (`#05875F` light, `#34D399` dark), and the DEV tag shows.
- [ ] Each `.topbar .tb-b` has `padding-left: 7px` (C8). With `acto.layers` set to Metrics on and `acto.sticky` set to one running processor, the sticky box shows between the View group and Changes. This proves the deploy carries the build.
- [ ] Record the bundle name (`index-*.js`) in the evidence.

### Task 5 · R5: Memory row against Prometheus (C1)

- [ ] For every running processor, open its Metrics tab. Read the memory share and the memory trend from Prometheus at the poll's moment (extend `prom.ts` `oracle` with `memory`, `memoryLimit`, `memoryTrend`, using the tab's own queries).
- [ ] The Memory row shows "full in …" in red only when (limit − memory) / trend < 24 h and trend > 0; otherwise "steady" with no problem dot. Allow up to 3 polls for a match.

### Task 6 · R6 (optional, `ACTO_E2E_FEED=approved`): the user's approved feed (C9, C10)

- [ ] Skip unless the chain `8cfdbcdb…` is live and its entry cron is `*/10 * * * * *` (read only; never changed).
- [ ] Run `tools/simulate-approved-feed.py` for 2 cycles (60 files) in the background. ES: the chain's entry dispatches cover 60 files within 3 minutes, every `ok-*` file reaches the persister's completion record, and the importer's lag drains (Prometheus `waiting` back to its start ± 10).
- [ ] The importer's sticky entry is never red during the run, apart from one poll at the start of a cycle.
- [ ] Evidence only: the count of analyst error records in the window (C10; no assertion).

### Task 7 · the batch and the README

- [ ] `npm run e2e:metrics` runs 30–32 and 36 (add 36 to `SPECS` in `scripts/e2e-metrics.mjs`).
- [ ] The non-live set runs headed in one batch: `npx playwright test --headed e2e/regression/25-*.ts 33-*.ts 34-*.ts 35-*.ts e2e/ghosts.spec.ts e2e/delete.spec.ts e2e/select.spec.ts e2e/regression/13-schemas.spec.ts`.
- [ ] `e2e/regression/README.md`: add rows for C1–C10, each pointing at the test that pins it, and a "Last run" entry.

## Review focus

1. **A Remove or a Dismiss disturbs a real workflow:** a dispatch gap over 2 periods, or a second start. Pinned in R1.
2. **Remove of a workflow that has run leaves a schedule behind:** a dispatch after the Remove. Pinned in R2.
3. **A sticky entry that disagrees with Prometheus**, or that disappears when its e2e- workflow stops even though the real chain still uses the processor. Pinned in R3.
4. **The deployed bundle lags the code:** wrong accent, wide buttons, or no sticky box. Pinned in R4.
5. **Memory flagged red for slow creep** (more than 24 h to fill). Pinned in R5.
