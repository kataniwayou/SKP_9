# Acto Metrics overlay: live headed e2e regression — Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Headed Playwright regression specs that prove the Metrics overlay on the real dev cluster: what the UI shows (Playwright) matches what Prometheus holds (queried directly), while `tools/simulate-endless-feed.py` keeps real traffic flowing through the real workflows.

**Architecture:** Two new specs in `src/Acto/e2e/regression/`, live only (`ACTO_E2E_LIVE=1`). Spec 30 only reads the real running workflows (chain `8cfdbcdb-a7e0-4a7d-9b4d-e4120ccacf02`, napole-splitchain `2975f4b3…`). Spec 31 runs every design action with Metrics on, against `e2e-` rows only. The UI's numbers are checked against an independent PromQL oracle (`e2e/prom.ts`, the spec's §4.4 queries), evaluated at the moment of the app's own poll. One runner, `scripts/e2e-metrics.mjs`, starts the feed in the background, warms up, runs both specs headed, and stops the feed.

**Tech Stack:** Playwright 1.x (`@playwright/test`), Vite dev server on 5180, Prometheus on `localhost:19090` (port-forward from `tools/dev-up-after-restart.ps1`), BaseAPI on `localhost:18080`, Python 3 + `confluent_kafka` for the feed.

**Spec:** `docs/superpowers/specs/2026-12-14-acto-metrics-overlay-design.md` (the overlay). Brief: `docs/HANDOVER-2026-12-14-acto-metrics-e2e.md`.

## Global Constraints

- **Read only on real rows (user, 2026-12-14).** No spec moves, edits, starts or stops a real workflow, step, cache, schema or processor. Spec 30 makes no write at all. Spec 31 writes only `e2e-` rows and starts/stops only its own `e2e-` workflow. The guard in `e2e/fixtures.ts` and the teardown (`e2e- rows left: 0; real rows changed beyond location: 0`) stay as they are.
- Live specs start with `test.skip(process.env.ACTO_E2E_LIVE !== '1', 'the live run: set ACTO_E2E_LIVE=1');` and `test.describe.configure({ mode: 'serial' });`.
- Evidence: `test-results/regression-30-evidence.json` and `test-results/regression-31-evidence.json`, written as spec 29 does (`writeEvidence`).
- Poll interval in every live test: **5s** (Layers ▾), so a check needs one poll, not a 15s wait.
- Never assert exact equality across time. Compare a UI number with the oracle **evaluated at the same poll's moment** (`time=` the app's request time), and allow up to 3 polls for a match (scrape-boundary race).
- Chip numbers use `chipNumber` / `rate(n, true)`; tab numbers use `exactNumber` / `rate(n, false)` (all in `src/Acto/src/metrics/format.ts`). The specs import these to format the oracle's values. They are unit-tested; the oracle's values are what this suite checks.
- Feed: `tools/simulate-endless-feed.py --interval 7.5 --no-wipe` (25 files/15 s = 40/min; the chain imports at most 50/min). `--no-wipe` so the run deletes nothing on the node.
- Commit only the files each task names. The checkout holds the user's ~29 uncommitted edits (StudioApi→ActoApi rename, `k8s/43-processor-analyst.yaml`): never stage, stash or reset them.
- Branch `feature/acto`; do not push.

## Review Focus

1. **The e2e server has no `/prom/` route.** Vite's SPA fallback answers `/prom/-/ready` with `index.html` and status 200, so Metrics would read as available and every poll would go stale. Expected: the Vite route mirrors nginx, and an unknown `/prom/` path is 404. Pinned in Task 1 (`30 · M0`).
2. **No traffic, so every chip is idle grey `0 / 0/s` and the cross-check proves nothing.** Expected: the run refuses to start without the feed, or without a chip that handles more than 0/s after warm-up. Pinned in Task 2 (preflight) and Task 4 (`some chip handles > 0`).
3. **Chip on a stopped or draft step.** Expected: none. Pinned in Task 3 (set equality with `.node.running` and the API reachability) and Task 7 (draft copy, `e2e-` stopped then started then stopped).
4. **The conclusion re-written on each poll (a cost leak to the model).** Expected: exactly one `POST /ai/chat/completions` per activation plus one per Refresh. Pinned in Task 6 (request count across 3 polls).
5. **The chip blocks a click on the toolbar or a card.** Expected: `pointer-events: none`, so the Copy button is the element under its own centre. Pinned in Task 7.

---

## File Structure

| File | Responsibility |
|---|---|
| `src/Acto/vite.config.ts` (modify) | `/prom/` route for the dev server and e2e, same allow-list as `nginx.conf` |
| `src/Acto/e2e/prom.ts` (create) | Independent PromQL oracle: `promAt`, `oracle(pid, t)`, `PROM` |
| `src/Acto/e2e/layersMenu.ts` (create) | Layers ▾ helpers, shaped like `showMenu.ts` |
| `src/Acto/e2e/metrics.ts` (create) | Chip and Metrics-tab locators, `nextBoardPoll`, `expectedChipSteps` |
| `src/Acto/scripts/e2e-metrics.mjs` (create) | Preflight, feed in the background, warm-up, headed run, feed stopped |
| `src/Acto/package.json` (modify) | `"e2e:metrics": "node scripts/e2e-metrics.mjs"` |
| `src/Acto/e2e/regression/30-metrics-live.spec.ts` (create) | Read-only: Layers, chips, tab, states, conclusion vs Prometheus |
| `src/Acto/e2e/regression/31-metrics-design-live.spec.ts` (create) | Design actions with Metrics on, placement on real handles, `e2e-` Start/Stop |
| `src/Acto/e2e/regression/README.md` (modify) | Section "Metrics overlay, live, 2026-12-14": run command, coverage table, last run |

---

### Task 1: `/prom/` on the dev server, the oracle, and the helpers

**Files:**
- Modify: `src/Acto/vite.config.ts`
- Create: `src/Acto/e2e/prom.ts`, `src/Acto/e2e/layersMenu.ts`, `src/Acto/e2e/metrics.ts`
- Test: `src/Acto/e2e/regression/30-metrics-live.spec.ts` (first test only)

**Interfaces:**
- Produces, `e2e/prom.ts`:
  - `export const PROM = process.env.SKP_PROM ?? 'http://localhost:19090'`
  - `promAt(query: string, t: number): Promise<{ labels: Record<string,string>; value: number }[]>` — `GET ${PROM}/api/v1/query?query=…&time=t` (t in seconds, may be fractional); throws on non-success.
  - `interface Oracle { waiting: number; consumers: number; trend: number; handled: number; out: number; copies: number }`
  - `oracle(pid: string, t: number): Promise<Oracle>` — the §4.4 queries, single processor, verbatim:
    - waiting `max(last_over_time(pipeline_queue_depth{queue="processor-P"}[1m]))`
    - consumers `max(last_over_time(pipeline_queue_consumers{queue="processor-P"}[1m]))`
    - trend `deriv(max(pipeline_queue_depth{queue="processor-P"})[5m:30s])`
    - handled `sum(rate(pipeline_messages_consumed_total{processorId="P"}[1m]))`
    - out `sum(rate(pipeline_messages_produced_total{processorId="P",outcome="accepted"}[1m]))`
    - copies `count(count by (service_instance_id)(pipeline_container_memory_bytes{processorId="P"}))`
    - An empty result reads as 0.
- Produces, `e2e/layersMenu.ts`: `layersButton(page)` (`button.show-menu` with text `/^Layers · \d ▾$/`), `layersPop(page)` (dialog `Layers`), `metricsTick(page)` (checkbox `Metrics`), `intervalSelect(page)` (combobox `Poll interval`), `openLayers`, `closeLayers` (Esc), `setMetrics(page, on: boolean, intervalS?: 5|15|30|60)`, `storedLayers(page)` (`localStorage['acto.layers']` parsed, or null).
- Produces, `e2e/metrics.ts`:
  - `chips(page)` = `[data-testid="entrance-chip"]`; `chipOf(page, stepId)`; `chipText(chip): Promise<{ waiting: string; handled: string; waitingTone: string; handledTone: string; raised: boolean }>` (tone from the `tone-*` class of `.chip-waiting` / `.chip-handled`).
  - `nextBoardPoll(page): Promise<number>` — waits for the next response to a `/prom/api/v1/query?` request whose decoded query contains `max by (queue)(last_over_time(pipeline_queue_depth`; returns the request's send time in seconds (recorded via `page.on('request')`), then waits 300 ms for the render.
  - `metricsTab(page)` = the inspector's `.metrics-tab`; `openMetricsTab(page, stepId)` = `pickStep`, `tab(page,'Processor')`, `childTab(page,'Processor','Metrics')`.
  - `expectedChipSteps(): Promise<Map<string,string>>` — from BaseAPI: `/orchestration/live`, `/workflows`, `/steps`; steps reachable from each live workflow's `entryStepIds` through `nextStepIds` (skipping targets with `entryCondition` Never), step id → `processorId`. A superset check only (it ignores idle entry arrows).

- [ ] **Step 1: Write the failing test** — `30 · M0 the /prom/ route answers as nginx does` (header and skip as spec 29; `P = 'e2e-r30'`):

```ts
const r = (p: string, init?: RequestInit) => fetch(`http://localhost:5180${p}`, init);
expect((await r('/prom/-/ready')).status).toBe(200);
const q = await r('/prom/api/v1/query?query=' + encodeURIComponent('count(pipeline_messages_consumed_total)'));
expect(q.status).toBe(200);
expect((await q.json()).status).toBe('success');
expect((await r('/prom/api/v1/query_range?query=up&start=0&end=60&step=30')).status).toBe(200);
expect((await r('/prom/api/v1/labels')).status).toBe(404);
expect((await r('/prom/-/ready', { method: 'POST' })).status).toBe(405);
expect((await promAt('count(pipeline_messages_consumed_total)', Date.now() / 1000)).length).toBe(1);
```

- [ ] **Step 2: Run it to see it fail**

Run (from `src/Acto`, PowerShell): `$env:ACTO_E2E_LIVE='1'; npx playwright test --headed e2e/regression/30-metrics-live.spec.ts -g M0`
Expected: FAIL — `/prom/api/v1/query` answers HTML, or `/prom/api/v1/labels` answers 200.

- [ ] **Step 3: Add the route to `vite.config.ts`**

A plugin `promGate` (beside `aiConfig`) whose `configureServer` middleware on `/prom/` answers 404 for any path but `/-/ready`, `/api/v1/query`, `/api/v1/query_range` and 405 for any method but GET. Then a proxy entry `'^/prom/(-/ready|api/v1/query|api/v1/query_range)'` → `process.env.SKP_PROM ?? 'http://localhost:19090'`, `rewrite` stripping `/prom`. A comment says it mirrors `nginx.conf`'s `/prom/` route. Then write `e2e/prom.ts`, `e2e/layersMenu.ts`, `e2e/metrics.ts` per the Interfaces above.

- [ ] **Step 4: Run it to see it pass**

Same command. Expected: `1 passed`. Also `npx tsc --noEmit -p .` clean (run `npm run typecheck`).

- [ ] **Step 5: Commit**

```bash
git add src/Acto/vite.config.ts src/Acto/e2e/prom.ts src/Acto/e2e/layersMenu.ts src/Acto/e2e/metrics.ts src/Acto/e2e/regression/30-metrics-live.spec.ts
git commit -m "test(acto): /prom/ on the dev server and a Prometheus oracle for the Metrics e2e"
```

---

### Task 2: The runner: feed in the background, warm-up, headed run

**Files:**
- Create: `src/Acto/scripts/e2e-metrics.mjs`
- Modify: `src/Acto/package.json`

**Interfaces:**
- Produces: `npm run e2e:metrics [-- <playwright args>]` and `node scripts/e2e-metrics.mjs --preflight`.
- Flags: `--preflight` (checks only, exit 0/1), `--no-feed` (the user runs the feed), `--warm <s>` (default 90).
- Env set for Playwright: `ACTO_E2E_LIVE=1`, `ACTO_SLOWMO` (default 350, as `e2e-watch.mjs`), `ACTO_FEED=1` when this runner owns the feed.

- [ ] **Step 1: Write the preflight**, every check one line `ok …` or `FAIL … (what to do)`:
  1. BaseAPI `http://localhost:18080/api/v1/orchestration/live` answers and lists both `8cfdbcdb-a7e0-4a7d-9b4d-e4120ccacf02` and a workflow named napole-splitchain (by `/workflows`). Fail → "run tools/dev-up-after-restart.ps1".
  2. Prometheus `${SKP_PROM}/-/ready` is 200.
  3. `docker inspect -f {{.State.Running}} skp-kafka` is `true`. Fail → "docker start skp-kafka (never -Up)".
  4. `python -c "import confluent_kafka"` exits 0 (skipped with `--no-feed`). Fail → "App Control blocks confluent_kafka: see memory dev-machine-quirks; or run the feed yourself and pass --no-feed".

- [ ] **Step 2: Run it**

Run: `node scripts/e2e-metrics.mjs --preflight`
Expected: four `ok` lines, exit 0. (If a check fails, fix the environment, not the check.)

- [ ] **Step 3: Write the run**
  - Spawn `python ../../tools/simulate-endless-feed.py --interval 7.5 --no-wipe` (`cwd` the repo root, no shell, so MSYS never rewrites the paths), its output to `test-results/feed.log`.
  - Wait `--warm` seconds, then poll Prometheus until `sum(rate(pipeline_messages_consumed_total{processorId=~".+"}[1m])) > 0` (up to 120 s more; else stop the feed and fail "the feed runs but nothing is consumed").
  - Run `npx playwright test --headed e2e/regression/30-metrics-live.spec.ts e2e/regression/31-metrics-design-live.spec.ts …args`.
  - On exit, SIGINT or error: stop the feed (`taskkill /PID <pid> /T /F` on Windows, `kill` elsewhere); exit with Playwright's code.
  - Add `"e2e:metrics": "node scripts/e2e-metrics.mjs"` to `package.json` scripts.

- [ ] **Step 4: Run the feed path without the specs**

Run: `npm run e2e:metrics -- -g M0`
Expected: the feed log shows cycles, the throughput check passes, `1 passed`, and afterwards `Get-Process python` shows no feed process left.

- [ ] **Step 5: Commit**

```bash
git add src/Acto/scripts/e2e-metrics.mjs src/Acto/package.json
git commit -m "test(acto): e2e:metrics runner keeps the endless feed running through the Metrics specs"
```

---

### Task 3: Spec 30 · M1 — Layers ▾, and which steps carry a chip

**Files:** Modify `src/Acto/e2e/regression/30-metrics-live.spec.ts`

**Interfaces:** Consumes Task 1's `layersMenu.ts`, `metrics.ts` (`chips`, `expectedChipSteps`), helpers `waitLoaded`, `openFitted`, `allSteps`.

- [ ] **Step 1: Write the test** `30 · M1 Layers ▾ and chips only on running saved steps`:
  - Fresh storage (`localStorage.removeItem('acto.layers')`, reload): button text `Layers · 0 ▾`; open: tick unchecked, interval `15`; `chips(page)` count 0.
  - `setMetrics(page, true, 5)`: button `Layers · 1 ▾`; `storedLayers` = `{ metrics: true, intervalS: 5 }`; Esc closed the menu and the focus is on the button.
  - After `nextBoardPoll`: the set of chip `data-step` equals the set of `data-id` (minus `st:`) of `.react-flow__node-step:has(.node.running)` (with `openFitted` so every card is rendered); it is non-empty; each chip's `data-processor` equals `expectedChipSteps()`'s processor for that step, and every chip step is in `expectedChipSteps()`.
  - Every step card of a workflow not in `/orchestration/live` and not reached by a live one has no chip.
  - Reload: Metrics still on, chips back. `setMetrics(page, false)`: count 0, `Layers · 0 ▾`. Evidence: `m1 = { chipSteps, runningCards }`.

- [ ] **Step 2: Run it**

Run: `npm run e2e:metrics -- -g M1`
Expected: PASS. If it fails, use superpowers:systematic-debugging to decide whether the spec or the app is wrong. If the app is wrong, stop and tell the user before fixing it (an app fix is its own task with a unit test).

- [ ] **Step 3: Commit** — `git add` the spec; `test(acto): regression 30 M1, Layers and which steps carry a chip`

---

### Task 4: Spec 30 · M2 — every chip against Prometheus

**Files:** Modify `30-metrics-live.spec.ts`

**Interfaces:** Consumes `oracle`, `nextBoardPoll`, `chipText`, `chipNumber`, `rate` (from `../../src/metrics/format`).

- [ ] **Step 1: Write the test** `30 · M2 each chip shows Prometheus's waiting and handled at the poll's moment`:
  - For each chip, up to 3 polls: `t = await nextBoardPoll(page)`, `o = await oracle(pid, t)`; expected waiting text `chipNumber(o.waiting)` plus ` ↑` when `o.waiting > 0 && o.trend > 0`, ` ↓` when `o.waiting > 0 && o.trend < 0`; expected handled `rate(o.handled, true)`. Matches on some poll → that chip passes; none of 3 → fail with all three (ui, oracle) pairs in the message.
  - Tones on the matched poll, per spec §5.3: both `grey` when `o.waiting <= 0 && o.handled <= 0`; else waiting `red` iff `o.waiting > 0 && o.trend > 0`, otherwise `green`; handled `red` iff `o.handled <= 0 && o.waiting > 0`, otherwise `green`.
  - `expect(max handled over chips, 'the feed drives a chip (e2e:metrics)').toBeGreaterThan(0)`.
  - Chips sharing a processor show the same text (spec §4.2).
  - Evidence: `m2 = [{ step, processor, t, ui, oracle, polls }]`.

- [ ] **Step 2: Run it** — `npm run e2e:metrics -- -g M2`. Expected: PASS (same failure rule as Task 3).
- [ ] **Step 3: Commit** — `test(acto): regression 30 M2, chips match Prometheus`

---

### Task 5: Spec 30 · M3 — the Metrics tab against Prometheus

**Files:** Modify `30-metrics-live.spec.ts`

**Interfaces:** Consumes `openMetricsTab`, `metricsTab`, `oracle`, `exactNumber`, `rate`.

- [ ] **Step 1: Write the test** `30 · M3 the Metrics tab: header, rows, raw numbers from Prometheus`:
  - Pick the chip step with the highest `o.handled` (from a fresh oracle read); `openMetricsTab`.
  - Without Metrics on, Processor has no `Metrics` child tab (checked first with `setMetrics(false)`, then on again).
  - `.mt-state` matches `/^METRICS · LIVE \d\d:\d\d:\d\d · EVERY 5S · LAST 15 MIN$/`.
  - `.mt-name` is `<processor name> <version>` from `/processors/<pid>`.
  - `.mt-sub` (head) starts with `${o.copies} ${o.copies === 1 ? 'copy' : 'copies'} running`.
  - Raw lines at a poll's moment, up to 3 polls: line 1 `waiting ${exactNumber(o.waiting)}${arrow} · consumers ${exactNumber(o.consumers)}`; line 2 `in ${rate(o.handled,false)} · out ${rate(o.out,false)}`; line 3 matches `/^queue wait p95 (\d+ms|\d+s|\d+m|\d+h \d+m|\d+d|over 5m|–) · work p95 .+$/`.
  - Row order: the `.mt-row` elements holding `.mt-dot[aria-label="problem"]` all come before those without; the seven rows `keepingUp busy parked failedSends memory restarts gate` are all there once (`data-row`).
  - When the step's running workflow has ≥ 2 chip steps: `.mt-rank` matches `/^(Slowest|\d+(st|nd|rd|th) slowest) of \d+ steps in .+$/`.
  - Within 2 polls, both sparklines have a `polyline`.
  - The panel scrolls rather than overflow: `.metrics-tab`'s scroll parent has `scrollHeight >= clientHeight`.
  - Evidence: `m3 = { step, processor, header, raw, oracle, rowOrder }`.
- [ ] **Step 2: Run it** — `-g M3`, PASS.
- [ ] **Step 3: Commit** — `test(acto): regression 30 M3, Metrics tab matches Prometheus`

---

### Task 6: Spec 30 · M4 states and M5 conclusion

**Files:** Modify `30-metrics-live.spec.ts`

**Interfaces:** Consumes everything above. Uses `page.route` on the app's own `/prom/` requests: the only fakes in spec 30, because a failing or empty Prometheus can't be produced on a shared cluster.

- [ ] **Step 1: Write `30 · M4 stale, no data and no Prometheus`**:
  - **Stale:** with chips live and the tab open on the M3 step, note every chip's text; `page.route('**/prom/api/v1/query?**', r => r.abort())`; after 2 × 5 s: each chip's text unchanged and both tones `grey`; `.mt-state` matches `/STALE SINCE \d\d:\d\d:\d\d/`; no `.mt-dot[aria-label="problem"]`; the Refresh button (`.cb-btn`) disabled. `page.unroute`: within 2 polls the header is `LIVE` again and the chip tones are back to the M2 rule.
  - **No data:** route `**/prom/api/v1/query?**` to fulfill `{"status":"success","data":{"resultType":"vector","result":[]}}`; reload (so the conclusion has no prior text); open the tab; record `/ai/chat/completions` requests. Each chip reads `–` / `–`, grey; the tab's wait sub-line is `no reading for this processor`; no `.mt-rank`; the conclusion reads `No conclusion: there are no readings to explain.`; after 2 polls, 0 requests to `/ai/chat/completions`. Unroute.
  - **No Prometheus:** route `**/prom/-/ready` to 503 and reload with Metrics stored off: the Metrics tick is disabled with title `No Prometheus: Metrics needs PROMETHEUS_URL`; `Layers · 0 ▾`. With Metrics stored on and ready 503: `Layers · 0 ▾`, no chips, and the tick is enabled (so it can be cleared).
- [ ] **Step 2: Write `30 · M5 the conclusion: once on opening, again only on Refresh`**:
  - `const configured = (await page.request.get('/ai/config')).status() === 200`; record `evidence.m5.configured`.
  - Count `POST /ai/chat/completions` with `page.on('request')`. Open the tab on the M3 step.
  - **Configured:** `.cb-text` non-empty within 60 s; `.cb-when` matches `/^updated \d\d:\d\d:\d\d · just now$/`; after 3 more polls the count is still 1. Click Refresh: the count is 2, `.cb-when` shows a later time; the chat pane `[data-panel="chat"]` keeps its hidden state from before the click. While the feed runs, `.cb-hint` with `readings have changed since this was written` appears within 120 s (a reading moves). Leave the tab and come back: the count is 3 (activation writes once).
  - **Not configured:** `.cb-error` contains `The chat is not configured`, and a `Try again` button is there and enabled; count 1 (the activation's try).
  - Evidence: `m5 = { configured, requests, texts }` (the conclusion's text, not the prompt).
- [ ] **Step 3: Run** — `npm run e2e:metrics -- -g "M4|M5"`, PASS. Then the whole of spec 30: `npm run e2e:metrics -- e2e/regression/30-metrics-live.spec.ts` (all 6 pass, teardown `e2e- rows left: 0; real rows changed beyond location: 0`).
- [ ] **Step 4: Commit** — `test(acto): regression 30 M4-M5, stale/no-data states and the conclusion`

---

### Task 7: Spec 31 — design actions with Metrics on; chip placement on real handles

**Files:** Create `src/Acto/e2e/regression/31-metrics-design-live.spec.ts`

**Interfaces:** Consumes `seed`, `EXPANDER`, `save`, `pickStep`, `toolbar`, `dragBy`, `drawWire`, `stopAndWait`, `outLine` (as spec 29), Task 1's helpers. `P = 'e2e-r31'`, cron `*/10 * * * * *`.

- [ ] **Step 1: Write `31 · D1 every design action works with Metrics on`** (Metrics on at 5 s before the board loads):
  - Seed `e2e-r31-wf → e2e-r31-s1 → e2e-r31-s2` on `EXPANDER`, stopped. Neither step has a chip.
  - Pick s1: the step toolbar appears; `document.elementFromPoint` at the Copy button's centre is the button (the chips take no pointer events). Copy → a draft copy appears with no chip.
  - Drag s2 by 80 px, draw a wire s1 → copy, delete the copy, undo (Ctrl+Z) and redo (Ctrl+Y): each takes effect on the board as without Metrics.
  - Push (`save`). After 2 polls, every real chip from M1 is still there with the same `data-processor`.
- [ ] **Step 2: Write `31 · D2 Start makes a chip, Stop takes it away`**:
  - Start `e2e-r31-wf` in the UI (`▶ Start`); `outLine(… 'Start requested')`. Within 3 polls s1 and s2 both have a chip (running is read from the saved wiring, so s2 counts as running with its workflow). The chip is live, `–` if EXPANDER has no series, otherwise its text matches the oracle as in M2.
  - `stopAndWait(wf)`: within 2 polls s1 and s2 have no chip. The real chips are unchanged.
- [ ] **Step 3: Write `31 · D3 the chip sits 6px before a real entrance handle`** (read only, the real chain):
  - `openFitted`, then zoom to 1 on the first chip step (spec 29's `lookAt` shape, without moving anything).
  - For each chip without `data-raised`: the step card's `.react-flow__handle.target` box `h`, the chip box `c`: `|(h.x - (c.x + c.width)) - 6| <= 1`, and the chip's vertical centre is within 1 px of the handle's.
  - For each raised chip: a `.chip-leader[data-step=…]` exists, its top is within 1 px of the chip's bottom, and its bottom is within 1 px of the handle's centre y.
  - Every chip is 50 px wide (±0.5).
  - Screenshot `test-results/regression-31-chips.png` of the region around the first chip, for the user's eye (the visual check left open in the build handover).
  - Evidence: `d3 = [{ step, gap, dy, raised }]`.
- [ ] **Step 4: Run** — `npm run e2e:metrics -- e2e/regression/31-metrics-design-live.spec.ts`. Expected: 3 passed; teardown clean; `/orchestration/live` has no `e2e-` workflow afterwards.
- [ ] **Step 5: Commit** — `test(acto): regression 31, design actions with Metrics on and chip placement`

---

### Task 8: README, the full headed run, handover

**Files:** Modify `src/Acto/e2e/regression/README.md`; update `docs/HANDOVER-2026-12-14-acto-metrics-e2e.md`.

- [ ] **Step 1: Run the whole thing headed:** `npm run e2e:metrics`. Expected: specs 30 and 31 all pass, the teardown is clean, and the feed is stopped afterwards. If a test flakes once, re-run only it and record both results. Don't retry quietly.
- [ ] **Step 2: Add a README section "Metrics overlay, live, 2026-12-14"** containing:
  - the run line `npm run e2e:metrics` and the preflight, and the needs: forwards on 18080 and 19090, `skp-kafka`, `confluent_kafka`;
  - a coverage table, one row per spec rule that is pinned: §2 rules 1-6, §3, §4.4 waiting/handled/consumers/out/copies, §5.1, §5.2 placement, §5.3, §6.1-6.4, §7;
  - which parts are faked by `page.route`: M4 only;
  - the last-run table: counts, time, configured or not, and the evidence files.
- [ ] **Step 3: Update the handover**: what was built, the last run's result, and anything left open (the screenshot for the user to look at).
- [ ] **Step 4: Commit**

```bash
git add src/Acto/e2e/regression/README.md docs/HANDOVER-2026-12-14-acto-metrics-e2e.md
git commit -m "docs(acto): Metrics live regression run and coverage"
```
