# Acto Metrics: waiting trend on the queue's low points (short design)

Amends `2026-12-14-acto-metrics-overlay-design.md` §4.4, §5.3, §6.3, §6.4.
Source: handover `docs/HANDOVER-2026-12-14-processor-leak-load-test.md` §4, issues 1–2.

## Why
When a queue's messages arrive in bursts, the tab and chip raise a false alarm. The 10× test showed this: the importer sent 250-record batches every 10 s, so FileFetcher's queue went 0→30→0 over and over. The rule `waiting > 0 && deriv(depth[5m:30s]) > 0` then:
- showed "Backlog empties in: never · growing";
- turned the chip red ↑;
- skewed "arriving" and "keeping up";
- led the conclusion to advise "add a second copy" while FileFetcher was 23% busy.

The slope is noise: it comes from where 10 samples land in a 10 s cycle.

## Goals / non-goals
- Goal: a queue that keeps emptying between bursts reads as healthy (green, no "never", no `keepingUp` problem).
- Goal: a real backlog still turns red, within about 2 minutes.
- Goal: the conclusion suggests another copy only when the step is actually saturated.
- Non-goal: issues 3–4 (floored durations, chip rate decimals). They are a separate change.
- Anti-goal: any threshold someone has to choose. That would break overlay rule 7, "no numeric limits".

## Approaches
- **A. Require that the queue never emptied.** Add a reading for the lowest depth in the last 5 minutes (`min_over_time(depth[5m])`), and count "growing" only when it is above 0. This was rejected for two reasons: a real backlog stays unflagged for 5 minutes, and the noisy trend still skews arriving and keeping up.
- **B. Measure the trend on the queue's low points.** Chosen by the user. Take the slope of each minute's lowest depth. In the burst case the low point stays at 0, so the slope is exactly 0. A real backlog raises its low point.
- Rejected without sketching: a trend threshold relative to the rate, because it breaks rule 7.

## Design
1. **Query** (`src/Acto/src/metrics/prom.ts`, `waitingTrend`):
   `deriv(max by (queue)(min_over_time(pipeline_queue_depth{Q}[1m]))[5m:30s])`
   The steps, inner to outer:
   - take each copy's lowest depth in the last minute;
   - take the max over copies, because they all probe one shared queue;
   - take the slope of that over 5 minutes.
   `[1m]` is the shortest window §4.4 allows at the 15 s resolution.
2. **Code stays as it is.** `derive.ts` keeps all its rules: `emptiesIn`, `keepingUp`, `chipTones` and `arriving = handled + trend`. Only the trend's meaning changes. The `Readings.waitingTrend` field name stays.
3. **Conclusion prompt** (`conclusion.ts` SYSTEM) gets one added sentence: suggest adding a copy only when the problems list contains `busy`.
4. **Spec text:**
   - §4.4: replace the waiting-trend row with the new query, and add a line explaining that it measures the queue's low points, so bursts that drain do not count as growth.
   - §5.3: the waiting arrow and red mean "the queue's low point is rising".
   - §6.3: change "while the waiting count rises" to "while the queue's low point rises".
   - §6.4: add the copy rule.
5. **Tests:**
   - `prom.test.ts`: update the expected query, if the test asserts the query text.
   - `derive.test.ts`: needs no change, because the rules are unchanged.
   - `conclusion.test.ts`: assert that the copy rule is in the system message.

## Left to the builder
- Check the new query against live Prometheus (port-forward `localhost:19090`):
  - FileFetcher under a bursty feed reads ≈ 0;
  - a stopped consumer with a filling queue reads > 0.
- If the live check runs, use the existing e2e/verify script, updated for the new query.

## Second condition (added 2026-12-14, after the live replay)
A replay of the 10× test (11:20–12:40 UTC) showed that B alone clears the short blips but not FileFetcher: its queue held a steady 15–23 that never emptied, so its low-point slope was noise around 0. That gave 44 red readings out of 84 (57 under the old rule).
The user chose to add a second condition on top of B:
- **Waiting rise:** the last minute's lowest count minus the highest of 4–5 minutes ago.
- **Growing:** messages wait, the trend is above 0, and the rise is above 0. "Never", red and the `keepingUp` problem all require growing.
- **The arrow** follows growing (user, 2026-12-14 evening): ↑ only when the queue is growing (trend > 0 and rise > 0, or trend alone while the rise is unknown), ↓ when the trend is down, and no arrow when it is steady. That holds on the chip and on the Metrics tab's raw `waiting` line, so ↑ never stands beside `steady`, and ↑ always comes with red.
- **Steady:** a queue with messages waiting that is neither shrinking nor growing reads `steady · not shrinking`, in green and with no problem.

On the replay, the stricter rule gave 17 red readings for FileFetcher and 25 for the real 486 backlog.
Cost: growth smaller than the queue's own swing is flagged only after it exceeds that swing (about 5 minutes). A queue with no depth from 4 minutes ago (new, restarted, or after a scrape gap) has no rise reading (null); the trend alone decides then, so a new backlog still goes red (final review fix).

## Chip link (added 2026-12-14, user request)
Clicking an entrance chip opens its step in the Inspector, at Processor › Metrics. As with the key label, the board is not centred, and any picked workflows stay picked. The chip now takes the pointer, but only over its own small area; the leader line still does not.
