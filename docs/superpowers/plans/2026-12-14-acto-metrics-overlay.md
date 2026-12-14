# Acto Metrics Overlay Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Add the Metrics overlay to Acto: a Layers ▾ menu, an entrance chip on each running step, and a problem-first Metrics sub-tab under Processor with a conclusion from Acto's chat model.

**Architecture:**
- Pure functions in a new `src/metrics/` folder do all the calculations: queries, readings, derived values, formats, placement, problem marks, prompt. They're unit-tested without React.
- One polling hook holds the per-processor state: live, stale or no data.
- The board draws chips in a React Flow viewport layer from node positions. The Inspector adds a `metrics` child tab.
- Prometheus is reached through a new nginx `/prom/` route.

**Tech Stack:** React + TypeScript, @xyflow/react, Vite, vitest (jsdom), nginx template envsubst, Kubernetes.

**Spec:** `docs/superpowers/specs/2026-12-14-acto-metrics-overlay-design.md`. Read it whole; section numbers below (§n) refer to it.

## Global Constraints

- **Run tests from `src/Acto`:** `npx vitest run <file>`. Before each commit run the whole suite with `npm test`, then `npx tsc --noEmit`.
- **Overlay:** blocks nothing (§2.1), saved and running state only (§2.2), no numeric thresholds anywhere (§2.7), no blinking and no new animation (§5.6).
- **Poll interval:** 5, 15, 30 or 60 s; default 15 s; kept in localStorage per browser (§2.6).
- **Chip:**
  - always stacked, 50px wide, IBM Plex Mono 10px with 13px line height
  - frame white with a 1px `#C9CCD6` border and 8px radius; the frame never changes
  - right edge 6px before the entrance handle
  - raised when the gap is under 60px (§5.2)
- **Colours:** green `#15803D`, red `#DC2626`, grey `#8A90A3`, red dot `#DC2626`, hint amber `#B45309`.
- **Numbers:** the chip uses K/M (§5.5). The tab uses exact numbers with thousands separators (§6.2).
- **Conclusion:** written by the chat model through `requestTurn` with `tools = []`. It is written when the tab is activated, and never on polls. **Refresh** never opens the chat pane. Refresh is disabled while stale. There is no model call when there is no data (§6.4, §7).
- **Analyst:** never read the Analyst processor's data (§6.4).
- **Copy rules:** the button text is `Refresh`, never `Ask chat`. The header is `CONCLUSION`. The stale header is `STALE SINCE hh:mm:ss`. The hint reads `readings have changed since this was written`.

## Review Focus

- **Processor removed** (`processorId: null`): no chip, no tab, no query, no crash.
- **The same processor on several boards and workflows:** one query, the same numbers on every chip; rank is per workflow, and the tab picks the slowest workflow for its rank line.
- **Prometheus answers some queries but fails one:** the whole poll counts as failed, and every processor goes stale, not a mix (§4.3).
- **Interval changed while a poll is in flight:** no double polling, and the late answer of the old timer is ignored.
- **Clock and readings while the tab is open:** "3 min ago" keeps counting, the conclusion text doesn't change, and the hint appears on the first changed reading.

Tasks 4, 5, 8 and 9 carry these tests.

---

### Task 1: Prometheus route

**Files:**
- Modify: `src/Acto/nginx.conf` (new location after `/api/hubs/`)
- Modify: `src/Acto/Dockerfile:32-35`
- Modify: `k8s/47-acto.yaml` (env, after `KIMI_API_KEY`)

- [ ] **Step 1: Add the nginx location**

  Add `location /prom/`, modelled on `/ai/config`:
  - **Unset:** `set $prom "${PROMETHEUS_URL}"; if ($prom = "") { return 503; }`
  - **Allowed paths:** only `GET` for `/prom/-/ready`, `/prom/api/v1/query` and `/prom/api/v1/query_range`. Any other path answers 404, and any other method 405.
  - **Upstream:** proxy with the `/prom/` prefix stripped (`rewrite ^/prom/(.*)$ /$1 break; proxy_pass $prom;`), using the same `resolver ${NGINX_LOCAL_RESOLVERS} valid=60s ipv6=off;` line as `/ai/chat/completions`.
- [ ] **Step 2: Dockerfile.** Add `PROMETHEUS_URL=""` to the `ENV` line, and `PROMETHEUS_URL` to `NGINX_ENVSUBST_FILTER`.
- [ ] **Step 3: k8s.** Add `- name: PROMETHEUS_URL` with `value: "http://prometheus:9090"`.
- [ ] **Step 4: Verify the config renders**

  Run from the repo root: `docker build -f src/Acto/Dockerfile -t acto:metrics-check . && docker run --rm -e PROMETHEUS_URL=http://prometheus:9090 -e BASEAPI_URL=http://x:8080 acto:metrics-check nginx -t`

  Expected: `syntax is ok` and `test is successful`.
- [ ] **Step 5: Commit** `feat(acto): /prom/ route to Prometheus for the Metrics overlay`

### Task 2: Number and duration formats

**Files:**
- Create: `src/Acto/src/metrics/format.ts`
- Test: `src/Acto/src/metrics/format.test.ts`

**Interfaces:**
- Produces:
  - `chipNumber(n: number): string`
  - `exactNumber(n: number): string`
  - `rate(n: number, short: boolean): string` (appends `/s`; `short` uses `chipNumber`)
  - `duration(seconds: number): string`

- [ ] **Step 1: Write the failing tests**
  - `chipNumber`, one table row each:
    - 0→`0`, 9999→`9999`, 10000→`10K`, 10049→`10K`, 12400→`12.4K`, 99999→`99.9K`
    - 100000→`100K`, 124500→`124K`, 999999→`999K`
    - 1000000→`1M`, 1290000→`1.2M`, 9999999→`9.9M`, 10000000→`10M`, 12345678→`12M`
  - `rate`:
    - `rate(9.8, true)`→`9.8/s`, `rate(12400, true)`→`12.4K/s`
    - `rate(0.1, false)`→`0.1/s`, `rate(0, true)`→`0/s`
  - `exactNumber(12431)`→`12,431`
  - `duration`: 0→`0s`, 4.2→`4s`, 720→`12m`, 10000→`2h 46m`, 259200→`3d`, Infinity→`never`
- [ ] **Step 2: Run** `npx vitest run src/metrics/format.test.ts`. Expected: FAIL (module not found).
- [ ] **Step 3: Implement.**
  - **Rounding:** always round down (`Math.floor` on the scaled value) and drop a trailing `.0`.
  - **Rates:** under 10 show one decimal; 10 and above show none, until the K rules apply.
  - **Durations:** under 60 s → `Ns`; under 1 h → `Nm`; under 1 d → `Nh Mm`; otherwise `Nd`.
- [ ] **Step 4: Run.** Expected: PASS.
- [ ] **Step 5: Commit** `feat(acto): metrics number and duration formats`

### Task 3: Readings, derived values, problem marks

**Files:**
- Create: `src/Acto/src/metrics/derive.ts`
- Test: `src/Acto/src/metrics/derive.test.ts`

**Interfaces:**
- Produces:
  ```ts
  export interface Readings {
    waiting: number; consumers: number; waitingTrend: number; // per s
    handled: number; out: number;                              // per s
    parked15: number; requeued15: number; consumed15: number;
    failed15: number; sends15: number; deadLetter: number;
    workAvg: number | null; workP95: number | null; queueWaitP95: number | null; // s
    memory: number | null; memoryLimit: number | null; memoryTrend: number;      // bytes, bytes per s
    restarts15: number; gateOpen: boolean | null; copies: number;
  }
  export interface Derived {
    arriving: number; waitForNew: number; emptiesIn: number | 'empty' | 'never';
    keepingUp: number | null; capacity: number | null; busy: number | null;
    parkedShare: number | null; failedShare: number | null;
    memoryShare: number | null; memoryFullIn: number | 'steady' | null;
  }
  export type Problem = 'emptiesNever' | 'keepingUp' | 'busy' | 'parked' | 'failedSends' | 'memory' | 'restarts' | 'gate';
  export function derive(r: Readings): Derived;
  export function problemsOf(r: Readings, d: Derived): Problem[];  // in the row order of §6.2
  export type ChipTone = 'green' | 'red' | 'grey';
  export function chipTones(r: Readings): { waiting: ChipTone; handled: ChipTone }; // live only
  ```

- [ ] **Step 1: Write the failing tests**, with the spec's examples:
  - **Problem step:** `waiting 1000, handled 0.1, waitingTrend 0.1` gives:
    - `arriving` 0.2, `waitForNew` 10000, `emptiesIn` `'never'`, `keepingUp` 0.5
    - with `consumers 1, workAvg 10`: `capacity` 0.1 and `busy` 1
    - problems include `emptiesNever`, `keepingUp` and `busy`
  - **Healthy step:** `waiting 0` gives `waitForNew` 0, `emptiesIn` `'empty'`, and no problems.
  - **Shrinking:** `waiting 18, waitingTrend -0.5` gives `emptiesIn` 36.
  - **Nobody handling:** `handled 0, waiting 5` gives `waitForNew` Infinity, and chip tones `{waiting:'red', handled:'red'}` when the trend is > 0.
  - **Falling behind:** `waiting 41, trend 0.033, handled 9.8` gives tones `{waiting:'red', handled:'green'}`.
  - **Idle:** `waiting 0, handled 0` gives tones `{grey, grey}`.
  - **Shares:** `parked15 7, consumed15 8820` gives `parkedShare` ≈ 0.000794 and problem `parked`. `deadLetter 1` alone also gives `parked`.
  - **Memory:** 223 Mi of 384 Mi with trend 0 gives `memoryShare` ≈ 0.58 and `'steady'`. A trend > 0 gives seconds to full and problem `memory`.
  - **Busy:** `busy` 0.95 is not a problem; `busy` 1 with `waiting > 0` is.
  - **Gate:** `gateOpen false` gives `gate`. `restarts15 2` gives `restarts`.
- [ ] **Step 2: Run** `npx vitest run src/metrics/derive.test.ts`. Expected: FAIL.
- [ ] **Step 3: Implement** with the §4.5 formulas and the §6.3 rules. A division by 0 gives `null`, or Infinity for `waitForNew`.
- [ ] **Step 4: Run.** Expected: PASS.
- [ ] **Step 5: Commit** `feat(acto): metrics derived values and problem marks`

### Task 4: Prometheus client

**Files:**
- Create: `src/Acto/src/metrics/prom.ts`
- Test: `src/Acto/src/metrics/prom.test.ts`

**Interfaces:**
- Consumes: `Readings` (Task 3).
- Produces:
  ```ts
  export class PromError extends Error {}
  export function promReady(fetchFn?: typeof fetch): Promise<boolean>;  // GET /prom/-/ready === 200
  export function fetchReadings(ids: readonly string[], signal: AbortSignal, fetchFn?: typeof fetch): Promise<Map<string, Readings>>;
  export interface Series { waiting: [number, number][]; handled: [number, number][] }  // [unix s, value]
  export function fetchSeries(id: string, signal: AbortSignal, fetchFn?: typeof fetch): Promise<Series>;
  ```

- [ ] **Step 1: Write the failing tests** with a fake `fetchFn` that answers per PromQL text:
  - **One batch:** every §4.4 query is sent once per poll, with `processorId=~"a|b"`, or `queue=~"processor-a|processor-b"` for the queue metrics.
  - **Max, not sum:** with two copies each reporting depth 41, `waiting` is 41, not 82.
  - **No data:** a processor with no series is **absent** from the map.
  - **Any failed query rejects the whole poll.** A non-200, or `status:"error"` in the body, rejects with `PromError`. This is a Review Focus line.
  - **Queue-wait cap:** a `queueWaitP95` of `+Inf`, or ≥ 300, is kept as 300, so the tab can show `over 5m`.
  - **Readiness:** `promReady` gives false on 503 and on a network error.
  - **Series:** `fetchSeries` asks `query_range` with `step=30` over the last 900 s.
- [ ] **Step 2: Run.** Expected: FAIL.
- [ ] **Step 3: Implement.**
  - **Queries:** use the PromQL shapes of §4.4, grouped `by (processorId)`. Queue metrics are grouped `by (queue)` and mapped back by stripping `processor-`.
  - **Requests:** send queries in parallel with `Promise.all`, as `GET /prom/api/v1/query?query=…`.
- [ ] **Step 4: Run.** Expected: PASS.
- [ ] **Step 5: Commit** `feat(acto): Prometheus readings for the Metrics overlay`

### Task 5: Layer settings and polling hook

**Files:**
- Create: `src/Acto/src/metrics/layers.ts`
- Create: `src/Acto/src/metrics/useMetrics.ts`
- Test: `src/Acto/src/metrics/layers.test.ts`
- Test: `src/Acto/src/metrics/useMetrics.test.tsx`

**Interfaces:**
- Consumes: `fetchReadings`, `promReady` (Task 4); `Readings` (Task 3).
- Produces:
  ```ts
  // layers.ts — pattern of src/shell/shown.ts
  export interface Layers { metrics: boolean; intervalS: 5 | 15 | 30 | 60 }
  export const DEFAULT_LAYERS: Layers;  // { metrics: false, intervalS: 15 }
  export function readLayers(storage: Storage | null): Layers;
  export function writeLayers(storage: Storage | null, l: Layers): void;
  // useMetrics.ts
  export type DataState = 'live' | 'stale' | 'nodata';
  export interface ProcessorMetrics { state: DataState; readings: Readings | null; at: number; staleSince: number | null }
  export interface MetricsState { available: boolean | null; byProcessor: ReadonlyMap<string, ProcessorMetrics> }
  export function useMetrics(on: boolean, intervalS: number, ids: readonly string[], fetchFn?: typeof fetch): MetricsState;
  ```

- [ ] **Step 1: Write the failing tests** (fake timers, `memoryStorage`):
  - **Settings:**
    - `readLayers` of empty storage gives `DEFAULT_LAYERS`
    - a bad interval in storage falls back to 15
    - `readLayers` and `writeLayers` round-trip
  - **Polling:**
    - Off: no fetch at all.
    - On and ready: polls at once, then every `intervalS`.
    - A failed poll marks every known processor `stale` with `staleSince` set and keeps its readings.
    - The next good poll is `live` again.
    - A missing id gives `nodata`.
    - Changing `intervalS` mid-flight never runs two timers, and an aborted old answer is ignored. This is a Review Focus line.
    - `promReady` false gives `available: false` and no polls.
- [ ] **Step 2: Run.** Expected: FAIL.
- [ ] **Step 3: Implement.** Use one `setTimeout` chain plus an `AbortController` per poll; restart the chain when `on`, `intervalS` or the id set changes.
- [ ] **Step 4: Run.** Expected: PASS.
- [ ] **Step 5: Commit** `feat(acto): Metrics layer settings and polling`

### Task 6: Layers ▾ menu

**Files:**
- Create: `src/Acto/src/shell/LayersMenu.tsx`
- Test: `src/Acto/src/shell/LayersMenu.test.tsx`
- Modify: `src/Acto/src/shell/Shell.tsx:17,133` (new optional prop `layers?: LayersMenuProps`, rendered before `ShowMenu`)
- Modify: `src/Acto/src/App.tsx:460,535` (state from `readLayers(storage)`, `writeLayers` on change, pass to `Shell`)

**Interfaces:**
- Consumes: `Layers` (Task 5); `escapeBelongsElsewhere` (`src/shell/escape.ts:6`).
- Produces: `LayersMenu(props: { layers: Layers; available: boolean | null; onChange(l: Layers): void })`.

- [ ] **Step 1: Write the failing tests**
  - The button reads `Layers · 0 ▾`, then `Layers · 1 ▾` with Metrics on.
  - The Metrics checkbox is disabled with the title `No Prometheus: Metrics needs PROMETHEUS_URL` when `available === false`.
  - The interval select offers 5s, 15s, 30s and 60s, and changing it calls `onChange`.
  - Esc closes the menu unless `escapeBelongsElsewhere` says otherwise. Copy the ShowMenu tests for this.
- [ ] **Step 2: Run.** Expected: FAIL.
- [ ] **Step 3: Implement** in the same shape as `ShowMenu`, with a capture-phase Esc listener.
- [ ] **Step 4: Run** the new file plus `src/App.test.tsx`. Expected: PASS.
- [ ] **Step 5: Commit** `feat(acto): Layers menu with Metrics and its poll interval`

### Task 7: Chip placement

**Files:**
- Create: `src/Acto/src/metrics/chipPlace.ts`
- Test: `src/Acto/src/metrics/chipPlace.test.ts`

**Interfaces:**
- Produces:
  ```ts
  export const CHIP_W = 50, CHIP_H = 37, CHIP_GAP = 6, RAISE_BELOW = 60;
  export interface Rect { x: number; y: number; w: number; h: number }
  export interface ChipPlace { x: number; y: number; raised: boolean; leader: { x: number; y1: number; y2: number } | null }
  // card: the step's card; front: the card whose right edge is nearest in front of the entrance, overlapping its height band, or null
  export function placeChip(card: Rect, front: Rect | null): ChipPlace;
  ```

- [ ] **Step 1: Write the failing tests.** The cards are `STEP_W` 210 × `STEP_H` 92, and the entrance is at `card.x`, `card.y + 46`.
  - **No card in front:** `x = card.x − 11 − 50`, `y = entranceY − 18`, `raised false`.
  - **Gap exactly 60:** not raised.
  - **Gap 59:** raised. `x` is centred on the gap: `(front.x + front.w + card.x) / 2 − 25`. `y` is 6px above the higher card's top: `min(card.y, front.y) − 6 − 37`. The leader goes from the chip's bottom down to the entrance height.
  - **Different heights:** the same rules, using the higher card.
  - **Front card overlapping:** a front card whose band doesn't overlap the entrance height doesn't count (`front` is null at the caller). Test the helper `frontOf(card: Rect, others: readonly Rect[]): Rect | null`, exported as well.
- [ ] **Step 2: Run.** Expected: FAIL.
- [ ] **Step 3: Implement.**
- [ ] **Step 4: Run.** Expected: PASS.
- [ ] **Step 5: Commit** `feat(acto): entrance chip placement`

### Task 8: Chips on the board

**Files:**
- Create: `src/Acto/src/board/metrics/EntranceChips.tsx`
- Create: `src/Acto/src/board/metrics/chip.css`
- Test: `src/Acto/src/board/metrics/EntranceChips.test.tsx`
- Modify: the board component that renders `<ReactFlow>`. Mount `<EntranceChips metrics={…} />` inside `<ViewportPortal>`; locate it with `grep -rn "<ReactFlow" src/Acto/src/board`.

**Interfaces:**
- Consumes: `MetricsState` (Task 5), `chipTones` (Task 3), `chipNumber` and `rate` (Task 2), `placeChip` and `frontOf` (Task 7), `useWorkflowStatus` (`src/live/LiveContext.tsx:31`), and from node data `processorId`, `ghost`, and the row's `updatedAt`.
- Produces: `EntranceChips(props: { metrics: MetricsState }): JSX.Element | null`, and the list of processor ids with chips, `chipProcessorIds(nodes): string[]`, which `App` feeds to `useMetrics`.

- [ ] **Step 1: Write the failing tests**
  - **Chips shown:**
    - a step of a running workflow with saved data gets one chip, even with two incoming wires
    - a ghost that is saved and running gets a chip
    - two steps on the same processor show the same numbers
  - **No chip:**
    - a step with `updatedAt: null` (draft)
    - a stopped workflow
    - `processorId: null`, which is a Review Focus line
    - Metrics off
  - **Text and colour:**
    - waiting 41 with trend > 0 renders `41 ↑` in red, with `9.8/s` in green
    - a stale processor renders grey with the same text
    - no data renders `–` / `–`
    - 12400 renders `12.4K ↑`
  - **Raised:** a step 50px behind another renders with `data-raised="true"` and a leader line.
- [ ] **Step 2: Run.** Expected: FAIL.
- [ ] **Step 3: Implement.**
  - **Positions:** read node positions with `useStore(s => s.nodes)`.
  - **Styles:** put the frame, size and font in `chip.css`.
  - **Colour:** set it per number with a tone class, never on the frame.
  - **Motion:** no animation.
- [ ] **Step 4: Run** the new file, `src/App.test.tsx` and `src/App.focus.test.tsx`. Expected: PASS. Design actions still work with Metrics on.
- [ ] **Step 5: Commit** `feat(acto): Metrics entrance chips on the board`

### Task 9: Metrics sub-tab

**Files:**
- Modify: `src/Acto/src/inspector/tabs.ts:16,92`
  - `ChildId` gains `'metrics'`
  - `processorTabsOf(b, processorId, metricsOn: boolean)` appends `{ id: 'metrics', label: 'Metrics' }` last when `metricsOn` and the processor has a chip
- Modify: `src/Acto/src/inspector/InspectorPanel.tsx:115` (branch for `'metrics'`)
- Create: `src/Acto/src/inspector/tabs/MetricsTab.tsx`
- Create: `src/Acto/src/metrics/rank.ts`
- Test: `src/Acto/src/inspector/tabs/MetricsTab.test.tsx`
- Test: `src/Acto/src/metrics/rank.test.ts`
- Test: extend `src/Acto/src/inspector/tabs.test.ts`

**Interfaces:**
- Consumes: Tasks 2, 3, 4 (`fetchSeries` while the tab is open), 5.
- Produces:
  - `rankOf(processorId, workflows: { id: string; name: string; steps: { processorId: string | null }[] }[], waitByProcessor: ReadonlyMap<string, number>): { text: string; worst: boolean } | null`
  - `MetricsTab(props: { processorId: string; processorName: string; version: string; metrics: ProcessorMetrics; usage: { workflow: string; steps: number }[]; rank: ReturnType<typeof rankOf>; conclusion: ReactNode })`

- [ ] **Step 1: Write the failing tests**
  - **Tab list:** `processorTabsOf` with `metricsOn` puts `Metrics` after `Config schema`; without it there is no Metrics tab.
  - **Rank:** `rankOf` gives `Slowest of 3 steps in split-chain`, with `worst true` when its wait is the largest. With the processor in two workflows, the one where it ranks worst is used. This is a Review Focus line.
  - **Header:** `METRICS · LIVE 12:04:25 · EVERY 15S · LAST 15 MIN`, `3 copies running`, and the usage line.
  - **Large rows:** `Wait for a new message` shows `≈ 2h 46m` (10000 s, after Task 2's rounding) and `1,000 waiting ÷ 0.1/s`. `Backlog empties in` shows `never` and `growing 6/min · arriving faster than handled`.
  - **Problem rows:** problem rows come first, each with an element `aria-label="problem"`. With problems `keepingUp` and `busy`, the row order is Keeping up, Busy, Parked, Failed sends, Memory, Restarts, Gate.
  - **Values:**
    - exact numbers: `7 of 8,820 · 0.08%`
    - memory: `58% · steady` and `largest of 3 copies · 223 / 384 Mi`
    - queue wait p95 of 300 shows `over 5m`
  - **Stale:** the header reads `STALE SINCE 12:04:10`, there are no `aria-label="problem"` elements, and the values are grey.
  - **No data:** `–` everywhere with `no reading for this processor`, and no rank line.
- [ ] **Step 2: Run.** Expected: FAIL.
- [ ] **Step 3: Implement.** The layout follows §6.2 and the mock artboard "Metrics tab · find the problem". The panel scrolls.
- [ ] **Step 4: Run** the new tests plus `src/inspector/*.test.tsx`. Expected: PASS.
- [ ] **Step 5: Commit** `feat(acto): problem-first Metrics tab under Processor`

### Task 10: Conclusion

**Files:**
- Create: `src/Acto/src/metrics/conclusion.ts`
- Create: `src/Acto/src/inspector/tabs/ConclusionBlock.tsx`
- Test: `src/Acto/src/metrics/conclusion.test.ts`
- Test: `src/Acto/src/inspector/tabs/ConclusionBlock.test.tsx`

**Interfaces:**
- Consumes:
  - `modelOf` and `requestTurn`, `ChatError` (`src/chat/kimi.ts:37,59,21`)
  - `scriptedAi` (`src/test/scriptedAi.ts`) in tests
  - Tasks 3 and 9
- Produces:
  ```ts
  export function conclusionPrompt(name: string, r: Readings, d: Derived, problems: Problem[], rank: string | null, usage: { workflow: string; steps: number }[]): ChatWire[];
  export function writeConclusion(prompt: ChatWire[], signal: AbortSignal, fetchFn?: typeof fetch): Promise<string>; // modelOf + requestTurn(model, prompt, [], signal, () => {}).text
  export function ConclusionBlock(props: { state: DataState; readingsKey: string; build: () => ChatWire[]; now: () => number; fetchFn?: typeof fetch }): JSX.Element;
  ```

- [ ] **Step 1: Write the failing tests**
  - **The prompt:**
    - The system message says the code has already marked the problems, and asks for the likely cause and what to do, in at most 4 sentences, using only the given readings.
    - The user message is JSON of the readings, derived values, problems, rank and usage, with no Analyst data.
  - **Activation:**
    - Mounting `ConclusionBlock` live makes exactly one model call.
    - Re-rendering with new `readingsKey` values makes no call, and shows `readings have changed since this was written`. This is a Review Focus line.
  - **Refresh:**
    - The button named `Refresh` makes one call, replaces the text, and resets the hint.
    - It never opens the chat pane: no `ChatPane` in the DOM.
  - **Timestamp:**
    - `updated 12:04:25 · just now`, which becomes `· 3 min ago` as `now()` moves.
    - The text doesn't change while the clock moves. This is a Review Focus line.
  - **States:**
    - Writing shows placeholder bars.
    - A `ChatError` shows its message and a `Try again` button.
    - Stale: the text is kept and greyed, and `Refresh` is disabled.
    - No data: `No conclusion: there are no readings to explain.` and no call.
- [ ] **Step 2: Run.** Expected: FAIL.
- [ ] **Step 3: Implement.** Mount `ConclusionBlock` with `key={processorId}` inside `MetricsTab`, so that activating the tab, or picking another processor, means a new mount and a new call.
- [ ] **Step 4: Run.** Expected: PASS.
- [ ] **Step 5: Commit** `feat(acto): Metrics tab conclusion from Acto's chat model`

### Task 11: Whole check

- [ ] **Step 1:** In `src/Acto`, run `npm test`. Expected: every file passes, including the existing regression suites.
- [ ] **Step 2:** Run `npx tsc --noEmit` and `npm run build`. Expected: no errors.
- [ ] **Step 3:** Record in the handover doc that the plan is built. Commit `docs(acto): Metrics overlay built`.
- [ ] **Step 4:** Deploying to dev needs the user's approval: ask before doing it.
