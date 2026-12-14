# Acto Metrics overlay: design

**Date:** 2026-12-14 · **Branch:** feature/acto · **Status:** design approved in discussion, not planned or built
**Mock:** https://claude.ai/artifact/KQ2cx9iBq9EjE3hzQFJp9s (artboards D, Entrance chip states, Entrance chip · every placement, Metrics tab · find the problem)
**History:** `docs/HANDOVER-2026-12-14-acto-metrics-layer.md` records the discussion and every ruling.

## 1. Goal

Acto gets map-style layers. **Design** is the base layer and is always on; it is today's board. **Metrics** is one optional overlay on top of it, and it exists to let an operator **find a problem at a glance**: on the board through a small chip at each step's entrance, and in the Inspector through a Metrics tab that says what is wrong and why.

A Logs overlay was discussed and **dropped**. It won't be designed or added to Acto.

## 2. Overlay rules

1. **It blocks nothing.** With Metrics on, the operator can still edit, copy, delete, wire, push, Start/Stop and drag.
2. **It shows saved state only.** The overlay shows only what is saved and running in the database.
   - Steps of unpushed drafts get no data.
   - Ghosts that are still saved and running keep their data.
   - Saved but stopped workflows show nothing.
3. **Availability.** Metrics can be turned on only when Acto has a Prometheus to read (§4.1). Without one, its tick in the Layers menu is disabled and says why.
4. **Polling.** Data comes from periodic polls. A failed poll makes the data **stale**: the last values are kept, marked stale, and motion stops.
5. **Look.** The overlay is a quiet help, never a burden. There is no blinking. It has three data states: live, stale, no data.
6. **Interval.** The poll interval is set in the **Layers ▾** menu beside the Metrics tick. It is kept in localStorage per browser and defaults to 15s.
7. **No numeric limits.** Nothing in this design depends on a threshold someone has to choose. Red means a direction is wrong, never that a value crossed a line (§5.3).

## 3. Layers menu

A **Layers · n ▾** button in the top bar, beside Show ▾. The count is the number of overlays on.

- **Metrics:** a tick, and beside it the poll interval (5s, 15s, 30s, 60s; default 15s).
- The menu follows the Esc handling of Show ▾ and the changes list. Esc closes it unless a field or another popup owns the key.

## 4. Data

### 4.1 Reaching Prometheus

Acto reaches its backends through its own nginx (`src/Acto/nginx.conf`). Metrics adds one more route in the same pattern as `/api/` and `/ai/`:

- **Route:** `location /prom/`, which proxies to `${PROMETHEUS_URL}` (`http://prometheus.skp.svc.cluster.local:9090` in `k8s/47-acto.yaml`; nginx's variable `proxy_pass` needs the fully qualified name) and allows only `GET /api/v1/query` and `GET /api/v1/query_range`.
- **Availability:** Acto asks `/prom/-/ready` at start. If `PROMETHEUS_URL` is empty, or the answer isn't 200, Metrics is unavailable (rule 3).

### 4.2 What a number belongs to

Processor metrics carry `processorId`, `service_instance_id` and, for queue metrics, `queue = processor-{processorId}`. They carry no step or workflow labels. So **every number belongs to a processor**, and every step that uses that processor shows the same numbers.

Each running copy of a processor reports its own series:
- **Counters and rates** (consumed, produced, durations) are **summed** over copies.
- **Queue depth and consumers** describe one shared queue that every copy probes, so they take the **max** over copies, never the sum.
- **Memory** takes the **largest copy**.

### 4.3 Polls

- **Board poll (every interval, Metrics on):** a batch of instant queries for every processor that has a chip on the board, using `processorId=~"id1|id2|…"` and grouped `by (processorId)`. It feeds the chips and the rows of an open Metrics tab.
- **Tab poll (every interval, only while the Metrics tab is open):** `query_range` over the last 15 minutes, one point every 30s, for the open processor's sparklines.
- A poll is **failed** if any query in it fails. Its processors then go stale (§7).

### 4.4 Readings

`P` is the processor id. Rate windows (`[1m]`, `[5m]`) must be at least 4× the data's resolution. Checked: processors export every 10s (`OTEL_METRIC_EXPORT_INTERVAL`) and Prometheus scrapes every 15s (`k8s/02-configmaps.yaml`), so the resolution is 15s and `[1m]` is the shortest window allowed.

| Reading | PromQL (shape) |
|---|---|
| waiting | `max(last_over_time(pipeline_queue_depth{queue="processor-P"}[1m]))` |
| consumers | `max(last_over_time(pipeline_queue_consumers{queue="processor-P"}[1m]))` |
| waiting trend (per s) | `deriv(max(min_over_time(pipeline_queue_depth{queue="processor-P"}[1m]))[5m:30s])` |
| waiting rise | `max(min_over_time(depth[1m])) - max(max_over_time(depth[1m] offset 4m))`: the last minute's lowest count minus the highest of 4–5 minutes ago |
| handled (per s) | `sum(rate(pipeline_messages_consumed_total{processorId="P"}[1m]))` |
| out (per s) | `sum(rate(pipeline_messages_produced_total{processorId="P",outcome="accepted"}[1m]))` |
| parked, consumed (15 min) | `sum(increase(pipeline_messages_consumed_total{processorId="P",disposition="parked"}[15m]))` and the same with no `disposition` filter |
| requeued (15 min) | the same with `disposition="requeued"` |
| failed sends, sends (15 min) | `sum(increase(pipeline_messages_produced_total{processorId="P",outcome!="accepted"}[15m]))` and the same with no `outcome` filter |
| dead-letter | `sum(max by (queue)(last_over_time(pipeline_deadletter_depth{processorId="P"}[5m])))` |
| work avg | `sum(rate(pipeline_consumer_duration_seconds_sum{processorId="P"}[5m])) / sum(rate(pipeline_consumer_duration_seconds_count{processorId="P"}[5m]))` |
| work p95, queue wait p95 | `histogram_quantile(0.95, sum by (le)(rate(pipeline_consumer_duration_seconds_bucket{…}[5m])))`, and the same for `pipeline_queue_wait_seconds_bucket` |
| memory, limit | per copy, `pipeline_container_memory_bytes` and `pipeline_container_memory_limit_bytes`, taking the copy with the highest memory ÷ limit |
| memory trend | `deriv` of that copy's memory over `[15m]` |
| restarts (15 min) | `sum(changes(pipeline_process_start_timestamp_seconds{processorId="P"}[15m]))` |
| gate | `min(last_over_time(pipeline_gate_open_ratio{processorId="P"}[1m]))` |
| copies | `count(count by (service_instance_id)(pipeline_container_memory_bytes{processorId="P"}))` |

The waiting trend follows the queue's low point each minute, so a queue that empties between bursts does not count as growing (burst-trend design, 2026-12-14). **Growing** means messages wait, the trend is above 0, **and** the waiting rise is above 0: the whole queue moved up past its earlier swing. A standing queue that only wobbles is not growing.

The queue-wait histogram's top bucket is 300s, so its p95 can't read higher. Above that it shows **over 5m**.

### 4.5 Derived values

These are calculated in Acto, in code, from the readings.

| Value | Formula | Shown as |
|---|---|---|
| arriving (per s) | handled + waiting trend | `0.2/s` |
| **wait for a new message** | waiting ÷ handled | `≈ 4s`, `≈ 2h 47m`. Shows `never` when waiting > 0 and handled = 0, and `≈ 0s` when nothing is waiting |
| **backlog empties in** | waiting ÷ (−waiting trend) | `empty` when nothing is waiting, a duration when shrinking, and `never · growing N/min` while growing (§4.4), and `steady · not shrinking` when messages wait and it is neither shrinking nor growing |
| keeping up | handled ÷ arriving | `99.7%` (only when arriving > 0) |
| capacity (per s) | consumers ÷ work avg | `10.3/s` |
| busy | handled ÷ capacity | `95%` |
| parked share | parked ÷ consumed (15 min) | `7 of 8,820 · 0.08%` |
| failed-send share | failed ÷ sends (15 min) | `0 of 8,640 · 0%` |
| memory | largest copy ÷ its limit | `58% · steady`, or `71% · full in ~40 min` from (limit − memory) ÷ trend while growing |
| rank | wait for a new message, compared across the running steps of each workflow that uses the processor | `Slowest of 3 steps in split-chain` |

Durations read as `4s`, `12m`, `2h 47m`, `3d` or `never`. **Wait for a new message is rounded up** (user, 2026-12-14): a wait never reads shorter than it is, so 0.2s reads `≈ 1s`, 61s `≈ 2m`, 10,000s `≈ 2h 47m`; 0 stays `≈ 0s`. The other durations round down. The tab's short times (work avg, work p95, queue wait p95) read `950ms` under 1s and one decimal from 1s to under 10s, rounded down, `.0` dropped: `2.9s`, `3s` (2026-12-14).

## 5. Board: the entrance chip

### 5.1 One chip per step

- One chip per step that has data, sitting at the step's **entrance**. There is one chip per step, not one per incoming wire.
- On a first step, the chip sits on the line from the workflow triangle.
- No chip on an unsaved draft step, on a step of a stopped workflow, or anywhere when Metrics is off.

### 5.2 Shape

- **Always two stacked numbers, whatever the gap:** waiting (with a ↑ or ↓ trend arrow) on top, a hairline, and handled per second below.
- **Size and type:** 50px wide, IBM Plex Mono 10px, 13px line height.
- **Frame:** it never changes: white, 1px `#C9CCD6` border, 8px radius, light shadow.
- **Placement:** the chip's right edge sits 6px before the step's entrance handle, at the handle's height, on the wire.
- **Too close:** when the gap to the card in front is under **60px**, the same chip moves to the upper side between the cards. It is centred on the gap, 6px above the higher card, with a 1px `#C9CCD6` line down to the wire.
- Picking a step still opens the Copy · Delete toolbar above the card. A raised chip sits over the gap, so it stays clear of the toolbar.

### 5.3 Colour: only the numbers

| Number | Green `#15803D` | Red `#DC2626` | Grey `#8A90A3` |
|---|---|---|---|
| waiting | not rising | growing (§4.4) | idle, stale, no data |
| handled per second | handling | 0 while messages wait | idle, stale, no data |

Falling behind turns **only the waiting number** red; the rate stays green. The ↑ and ↓ arrows carry the trend for anyone who can't tell red from green.

### 5.4 States

The gallery in the mock shows each one:

- **Keeping up:** `0` / `12/s`, both green.
- **Draining:** `18 ↓` / `14/s`, both green.
- **Falling behind:** `41 ↑` red / `9.8/s` green.
- **Nobody consuming:** `120 ↑` / `0/s`, both red.
- **Idle:** `0` / `0/s`, both grey.
- **Stale:** the last values, grey. There's no other mark: grey is enough.
- **No data:** `–` / `–`, grey.

Parked and dead-letter messages are **not** on the chip, and step cards get no stripe for them. They appear **only in the Inspector's Metrics tab** (user, 2026-12-14). Step cards have no status stripe today; only workflow frames do.

### 5.5 Number format (chip only)

| Value | Shown as |
|---|---|
| under 10,000 | the full number: `9999`, `840/s` |
| 10,000 to 99,999 | **K** with one decimal, rounded down, `.0` dropped: `10K`, `12.4K` |
| 100,000 to 999,999 | K with no decimal: `124K` |
| 1,000,000 and up | **M** with one decimal, rounded down; from 10M, no decimal: `1.2M`, `12M` |

The widest value, `12.4K/s`, fits the 50px chip.

### 5.6 Motion

Running wires already march (`wire-flow`), so the overlay adds **no** animation of its own.

## 6. Inspector: the Metrics tab

### 6.1 Place

A **Metrics** sub-tab under **Processor**, after Input schema, Output schema and Config schema. It is not a top-level tab. It shows only when the Metrics overlay is on and the picked step's processor has a chip. The panel scrolls when it's taller than the Inspector.

### 6.2 Layout, top to bottom

1. **Header**
   - the processor name and version
   - `METRICS · LIVE 12:04:25 · EVERY 15S · LAST 15 MIN`
   - `3 copies running · used by 2 steps in split-chain`
   - the rank line (§4.5), in red when the step is the slowest and a problem is showing
2. **Two large rows**, each with a sub-line giving the calculation and a 15-minute sparkline:
   - **Wait for a new message**, for example `≈ 2h 47m` with `1,000 waiting ÷ 0.1/s`. Never coloured: the time speaks for itself.
   - **Backlog empties in**, for example `never` with `growing 6/min · arriving faster than handled`.
3. **Rows** with a value and a sub-line. **Rows with a problem move to the top of this list**:

   | Row | Value | Sub-line |
   |---|---|---|
   | Keeping up | `50%` | handled · arriving |
   | Busy | `100%` | consumers · work avg · capacity |
   | Parked | `7 of 8,820 · 0.08%` | dead-letter count |
   | Failed sends | `0 of 8,640 · 0%` | out rate |
   | Memory | `58% · steady` plus a bar | largest of N copies · used / limit Mi |
   | Restarts | `none`, or `2×` | in the last 15 min |
   | Gate | `open`, or `shut` | — |

4. **Raw numbers**, as evidence on a grey block: waiting and consumers, in/out rate, queue wait p95, work p95. All exact.
5. **Conclusion** (§6.4).

**Numbers in the tab are exact** (`12,431`); K/M is for the chip only.

### 6.3 Problem marks: direction, never limits

A row gets a **red dot**, and its value turns red, when its direction is wrong:

- **Backlog empties in:** `never`, which it shows only while the queue is growing (§4.4). `steady` is not a problem.
- **Keeping up:** under 100% while the queue is growing (§4.4).
- **Busy:** 100% with messages waiting.
- **Parked:** anything parked in 15 min, or a dead-letter count above 0.
- **Failed sends:** any failed send in 15 min.
- **Memory:** growing (shows `full in …`).
- **Restarts:** any in 15 min.
- **Gate:** shut.

Everything else is green, or ink grey when it isn't a direction at all (Busy below 100%). The tab shows **no means** and no 24-hour "normal" baseline. Every value is compared with arrival, capacity, a limit, the last 15 minutes, or the other steps.

### 6.4 Conclusion

The conclusion is written by **Acto's own chat model**: the one the chat pane uses (`src/Acto/src/chat/kimi.ts`, through nginx `/ai/chat/completions` with `KIMI_*`).

- **Scope:** the conclusion is about the **processor**, across every workflow and step that uses it. The Analyst processor belongs to the workflow business and plays no part here. Acto reads nothing of it.
- **Input:** only the tab's readings (§4.4, §4.5), the rank, and the workflows and steps that use the processor. The model gets **no tools**.
- **Job:** code has already decided what is a problem (§6.3). The model only explains the likely cause and what to do, in a few sentences.
- **Copies:** the model may suggest another copy only when the problems include Busy.
- **When it's written:** when the Metrics tab is **activated**. While the tab stays open, it is **never refreshed automatically**.
- **Refresh button:** sends the current readings and replaces the text. It **never opens the chat pane**. It isn't called "Ask chat", because Output's Ask chat sends a line into the chat pane.
- **Timestamp:** `updated 12:01:10 · 3 min ago`.
- **Hint:** an amber line, `readings have changed since this was written`, appears once the readings move after the text was written. It is only a hint and refreshes nothing.
- **Writing…:** grey placeholder bars. The rows above are already filled. The button shows the toolbar's spinner, `◌ Refreshing…`, disabled, until the text is back (2026-12-14).
- **Chat not available:** the chat's own error (for example "The chat is not configured: Acto has no model (env KIMI_API_KEY, KIMI_BASE_URL, KIMI_MODEL_ID)"), with **Try again**.

## 7. States across chip and tab

| State | When | Chip | Tab |
|---|---|---|---|
| **Live** | the last poll answered with series for the processor | coloured numbers (§5.3) | `LIVE hh:mm:ss`, red dots, sparklines move, Refresh enabled |
| **Stale** | the last poll failed | last values, grey | `STALE SINCE hh:mm:ss`; last values grey, sparklines stop, no red dots; the conclusion stays greyed and **Refresh is disabled** until a live reading arrives |
| **No data** | the poll answered with no series for the processor | `–` / `–` | `–` everywhere with "no reading for this processor", no rank, **no model call** ("No conclusion: there are no readings to explain") |

## 8. Out of scope

- The Logs overlay (dropped).
- Numeric thresholds of any kind.
- A 24-hour or "same hour yesterday" baseline. It can be added later if operators ask.
- Model tools for querying Prometheus.
- Per-step or per-workflow metrics. The framework's metrics have no such labels (§4.2).

## 9. Testing

- **Derived values (§4.5):** pure functions with unit tests. Cover nothing waiting, shrinking, growing, handled = 0, arriving = 0, copies summed versus maxed, and the queue-wait cap (`over 5m`).
- **Number format (§5.5):** table tests at 9999, 10000, 10049, 99999, 100000, 999999, 1000000, 9999999 and 10000000.
- **Placement (§5.2):** tests for a wide gap, a gap of 60 (beside the card) and 59 (raised), cards at different heights, two wires in, the first step, and a selected step.
- **States (§7):** a failed poll turns everything stale and disables Refresh; an empty answer gives no data and makes no model call.
- **Conclusion:** written once on activation; no call on polls; Refresh replaces the text and the timestamp; the hint appears after a reading changes; chat errors show as text.
- **Overlay rules (§2):** with Metrics on, every design action still works. Drafts and stopped workflows get no chip.
