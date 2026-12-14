# Handover 2026-12-14 (evening): load test, round 2 — check today's fixes under 10× load

Branch `feature/acto`, everything pushed through `64291d24`. Round 1 is in `docs/HANDOVER-2026-12-14-processor-leak-load-test.md`. The fixes it led to are in `docs/HANDOVER-2026-12-14-metrics-napole-gauge-fixes.md`, and all of them are now live on dev.

## 1. Goal

Re-run the 10× load test from round 1 (§3 there) and check that today's fixes hold under load. Use the same method, so the numbers can be compared.

| # | What to check | Round 1 (before the fixes) | Pass if |
|---|---|---|---|
| A | **Metrics: no false "growing"** on bursty queues (FileFetcher saw-tooths 0→30→0) | "never · growing", a red ↑ chip, and "add a second copy" at 23% busy | FileFetcher reads `steady · not shrinking` (green, **no arrow**) or shrinking, unless its backlog really climbs. The conclusion suggests a copy only when `busy` is a problem. |
| B | **Metrics: arrow = colour = tab** | ↑ could show beside "steady" | Every chip ↑ is red, and every ↑ in the tab's raw `waiting` line comes with "growing". |
| C | **Napole counts 10× windows** | 10,000-row limit hit, the step failed ("may be truncated") | Every tick reports a 14–15K window, with no truncation warning. Each tick's statement takes seconds, not tens. |
| D | **No phantom queue depth** | "86 queued" left over from a deleted queue | `pipeline_queue_depth` for the orchestrator's queues matches `rabbitmqctl list_queues`. A deleted queue drops out about 5 min after its 404. |
| E | **Capacity and health** (as round 1) | Peak ≈ 1,150 files/min, importer the bottleneck. No restarts, DLQ or OOM. Napole 59% of 192Mi. | Same or better. Note Napole's memory now: it counts in ES, so it should stay flatter. |
| F | **Drain = importer ceiling** | 1,500/min (6 × 250) | Lag falls at 1,500/min whenever the feeds pause. |

## 2. State of dev now (14:40 UTC)

- **Everything runs the new code.** That's the orchestrator, all 12 processors, BaseApi, and Acto (bundle `index-DzrA6Z02.js`). No processor `sourceHash` row was changed; they all still match.
- **Importer** assignment `93449aa4…` (split-importer-cfg) is at normal settings: `maxMessageCount: 25`, `minMessageCount: 1`, `idleTimeoutSeconds: 10`.
- **The feed is running:** `python -u tools/simulate-endless-feed.py --start-serial 2100001` (Windows pid 23292, started 12:22 UTC). It runs at the default 5 files every 30 s, wiping at 50 files.
- **Port-forwards:**
  - BaseApi `localhost:18080`
  - Acto `localhost:18083`
  - Prometheus `localhost:19090`
  - otel-collector `localhost:18889` (handy: the raw `/metrics`, with each sample's last-received timestamp)
- **Your own uncommitted edits** (Acto files, `k8s/43-processor-analyst.yaml`, tools) are untouched. Acto images are built from the working tree, so they include the Acto edits.
- **Still unexplained from round 1:** Acto showed "Push · 1", an unsaved change nobody made on purpose. Check it before pushing anything from Acto.

## 3. How to run it (round 1's method)

Scripts are in `docs/handover-2026-12-14-load-test/`:
- **`monitor.py <out.jsonl>`** writes one row a minute: Kafka lag of `skp-splitchain`, consumed/min per job, anon and heap MB, memory % of the limit, the orchestrator's queue depth sum, dead letters, threads, and restarts since start.
- **`trend.py <hours>`** shows memory trends.
- **`verify_tab.py caps.json <processorId> wf.json`** recomputes the Metrics tab from the spec and compares strings (round 1: 1,888 checks, 0 mismatches). It needs captures from a page `fetch` wrapper; round 1 §4 describes it.
- **`cleaner-watch.sh`** watches the 10 feeds' wipes.

Steps:
1. **Baseline:** start `monitor.py` 10 min before the load, and note the time.
2. **Raise the importer** to 250 per 10 s (ceiling 1,500/min): set `maxMessageCount: 250` on assignment `93449aa4…`, in Acto (Step › assignment) or with a PUT on `/api/v1/assignments/{id}`. **Put it back to 25 afterwards.**
3. **Load:**
   - First 1 feed flat out (~1,220 files/min, short `--interval`).
   - Then 10 feeds in parallel (~6,500 files/min). Give each its own `--node-in-dir /mnt/skp-files/in/fN` and its own `--start-serial` range (round 1 used 950xxx and 1.2M–2.0M; avoid `2100xxx`, the running feed's).
   - In Git Bash, prefix the command with `MSYS_NO_PATHCONV=1`, or the path gets mangled.
   - Decide whether to stop the running feed first (pid 23292) or keep it as background traffic. Round 1 stopped and restarted it.
4. **Watch Acto** with Metrics on, at a 5 s poll (set it back to 15 s afterwards), during the load and the drain:
   - FileFetcher, SKNormalizer and the importer's chips;
   - each one's Processor › Metrics tab;
   - the conclusion.
   - Screenshot any red ↑ chip and read its `waiting` / `waitingRise` from the tab's raw lines.
5. **Napole:** it ticks at minutes :05, :15, :25 and so on. For each tick during the load, read its log line `reported N executions … : x output, y discarded, z failed`, and look for any warning.
6. **Stop the feeds, then let the backlog drain** to lag 0. The feeds hold off while there is a backlog. Check F.
7. **Clean up** (round 1 §1):
   - remove `/mnt/skp-files/in/f2…f10` and delete the sim files;
   - put the importer back to 25;
   - set Acto's poll back to 15 s;
   - restart the normal feed if it was stopped: `python -u tools/simulate-endless-feed.py --start-serial <above the last used>`.

## 4. Things to know

- **Queue depths are sampled.** Each probe samples a queue every 10 s at its own moment, so during bursts the four reporters on FileFetcher's queue (3 orchestrators + FileFetcher) disagree by tens. That is expected (checked 12-14), and the overlay takes the max.
- **A forgotten queue's depth lingers 5 min** in Prometheus: the collector's default expiry.
- **Napole's statement is a STATS with no BY.** It returns one row of totals, so there's no row limit. Its result is compared against `SectionTally.Of` in the tests; the comparison method is in the comment in `ElasticTrailSource.cs`.
- **The "growing" rule** (spec `docs/superpowers/specs/2026-12-14-acto-metrics-burst-trend-design.md`):
  - trend = `deriv` of each minute's lowest depth;
  - `waitingRise` = the last minute's low minus the high of 4–5 min ago;
  - "growing" needs trend > 0 and rise > 0, or the trend alone while the rise is unknown (under 5 min of history).
  - The ↑ arrow follows the same rule.
- **FileFetcher's logs rotate in about 1 minute under load.** For anything later, use ES/Kibana.
- **Rolling out a processor that changed only in a shared package** (Transport, BaseProcessor.Core) needs no `sourceHash` update. Compare the build log's `SourceHash (...)` line with the row to be sure.

## 5. Write-up

Record the results against table §1 in a new section of this file, or a round-2 results file next to it. Commit the scripts you add to `docs/handover-2026-12-14-load-test/`.
