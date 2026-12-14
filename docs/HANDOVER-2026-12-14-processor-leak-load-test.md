# Handover 2026-12-14: processor memory leak hunt, 10× load test, Acto Metrics check

Branch `feature/acto`. No code was changed in this session; it was investigation and testing only.
The scripts used are in `docs/handover-2026-12-14-load-test/` (copied from the session scratchpad, untracked).
The raw Playwright captures are in `.playwright-mcp/caps-01…10-*.json` (untracked).

## 1. Current state of the dev cluster (as left at 14:23 local)

- **Chain importer is back to normal.** Assignment `93449aa4` (split-importer-cfg) is `maxMessageCount: 25`. It was raised to 250 during the test, then reverted. The chain `8cfdbcdb…` and `napole-splitchain 2975f4b3…` are both live.
- **Your original feed is running again**: `python -u tools/simulate-endless-feed.py --start-serial 2100001`, at the default 5 files every 30 s with a wipe at 50 files. It was started as a background task of this session. **If it's gone after the context clear, restart it** with a serial above 2100xxx; the test used 950xxx and 1.2M–2.0M.
- **Test leftovers are cleaned up.** `/mnt/skp-files/in/f2…f10` were removed and the sim files deleted. `out/track01.xml` is normal chain output.
- **Acto**: the Metrics poll interval is back to 15 s. Acto showed **"Push · 1"** (one unsaved change) when I opened it. I didn't create or push it, so check what it is before pushing.
- The Prometheus port-forward `localhost:19090` may still be running; it's harmless.

## 2. Memory leak hunt: result

**No managed leak found in any processor.**
- Prometheus over 29 h after the reboot showed heap at 12–14 MB everywhere and flat. Non-heap memory rose once, by 10–15 MB, when load started, then stayed flat for more than 10 h. Script: `trend.py <hours>`.
- Code sweep found nothing that grows per message:
  - static caches are bounded (schema cache 64, DispatchedQueues drop, GateMetrics unregisters on Dispose);
  - each Kafka processor caches one producer or consumer and disposes it on eviction;
  - S3 and HTTP clients are singletons or factory-managed;
  - `EntityNameResolver` is keyed by entity id, not execution;
  - Analyst no longer calls `JsonSchema.FromText`.
- Small items:
  - `QueueDepthMetrics.Observed` (Messaging.Transport/QueueDepthMetrics.cs:71) never drops a deleted queue, because `QueueDepthProbe.PruneState` prunes only its own sets. The result is a **stale gauge**; it showed a phantom "86 queued" during the test. It matters for the orchestrator (32 queues).
  - SKNormalizer's `/tmp/skn-{guid}` folder per transcode adds about 3 MiB/h of reclaimable slab; this was already known on 11-29.
- **Napole is not leaking, but it is the tightest pod.** It went from 50% to 59% of 192Mi during the load: heap 14→29 MB. Each tick reads up to `TrailRecords.RowLimit = 10,000` ES rows, and under 10× load the query **hits the limit, so the step fails** ("returned 10000 rows… may be truncated, so nothing is counted"). This is bounded, but it is a capacity limit worth a decision: page the query, aggregate in ES, or raise the limit and memory.

## 3. 10× load test

How it was run:
- The importer was raised to 250 per 10 s, a ceiling of 1,500 files/min instead of 150.
- One feed was run flat out (~1,220 files/min), then 10 feeds in parallel (~6,500 files/min). Each extra feed had its own `--node-in-dir /mnt/skp-files/in/fN`. Use `MSYS_NO_PATHCONV=1` in Git Bash, or the path gets mangled.
- `monitor.py` logged Kafka lag, per-job rates, memory and restarts every minute.

Results:
- **The chain peaks at about 1,150 files/min.** The importer is the bottleneck: work 2.95 s average and 9 s p95, against its 10 s cron.
- No restarts, no dead letters, no OOMs.
- After the feeds stopped, the 9,245-record backlog drained at only about **400/min**. That is unexplained; a likely factor is the importer's batch cadence with long idle gaps. **Closed (later 12-14): not slow.**
  - The importer's own batch lines in ES show it read **exactly its ceiling, 1,500/min** (6 batches × 250, every one `Completed`), from 11:42 until the topic ran dry at 12:21 UTC.
  - Kafka's record timestamps show the feeds produced in **bursts**: about 7,000/min for a few minutes, then 0 for 6–10 minutes (they hold while there is a backlog), repeated three times.
  - So the lag fell by 1,500/min whenever nothing was arriving. A slope measured across a window that contained a burst reads lower; that is where ~400/min came from.
  - The drain rate is the importer's configured ceiling (maxMessageCount ÷ cron interval). To drain faster, raise maxMessageCount or shorten the cron.
- **Feed cleaner (`wipe()` in tools/simulate-endless-feed.py)**, verified as asked:
  - Every wipe emptied the folders (2,000 → 0; out 401 → 0; 73 MB → 2 MB).
  - Its rule, wait for Kafka lag 0 then settle 10 s, held at 10×. All 10 cleaners wiped at 13:54:22–23 with **0 "does not exist"** errors in FileFetcher afterwards. FileFetcher's logs rotate fast under load (only about 1 minute kept), but the check covered the wipe window.
  - Under backlog the feeds correctly refused to wipe or produce.
  - Theoretical gap, not seen: lag 0 only means the importer read everything, not that FileFetcher fetched it. 10 s was enough here.
  - Its `2>/dev/null; true` hides `rm` errors.

## 4. Acto Metrics tab and chip: verified by Playwright

Method:
- A `fetch` wrapper in the page saved each poll's 20 raw `/prom/api/v1/query` answers, together with the Metrics tab text and the selected step's entrance chip (nearest `.entrance-chip`).
- `verify_tab.py caps.json <processorId> wf.json` recomputes every row **from the spec** (docs/superpowers/specs/2026-12-14-acto-metrics-overlay-design.md §4.4–4.5, §5.3–5.5, §6.2–6.3) and compares strings.
- Each processor was watched for about 1 minute at a 5 s poll.

**Result: 9 processors, 118 readings, 1,888 checks, 0 mismatches.**
- Covered: every row, the raw numbers, problem-row ordering, the copies line, the "used by" line, the rank, and chip numbers, colours and arrows.
- Chip states seen: keeping up, falling behind (red ↑), draining (↓), idle (grey). Not seen: nobody-consuming, stale, no-data.
- Notes:
  - The rank counts only steps that run. `chain-analyst` is entryCondition 5 (Never), so it and its exporter are excluded and the chain has 10 steps. `wf.json` holds that list.
  - A step of a stopped workflow (`obj-sk-normalizer-alphabeta`) correctly has no chip. The 15 "mismatches" in `caps-10` are my script reading a neighbouring chip 251 px away.

**Design issues found (not fixed, need a decision):**
1. **False "Backlog empties in: never · growing" and a red chip under bursty arrival.**
   - With 250-record batches every 10 s, FileFetcher's depth saw-tooths 0→30→0. The rule `waiting > 0 && deriv(5m) > 0` fires on a single sample and a +0.05/s trend that is noise.
   - Possible fix: require waiting > 0 for most of the window (e.g. `min_over_time` or a share of samples), or a trend threshold relative to the rate.
2. **The conclusion advised "add a second copy" while FileFetcher was 23% busy.** The model is misled by issue 1.
3. **Durations are floored**: work avg 2.95 s shows "2s". Capacity is computed from the real value.
4. **Spec vs code on chip rate decimals.** The §5.4 examples show `12.4/s`, but the code shows no decimal from 10/s (`12/s`). §5.5 is ambiguous.

## 5. Suggested next steps
- Decide on fixes for issues 1–2 in §4 (Acto derive.ts `problemsOf` / `chipTones`, the spec §5.3/§6.3).
- Napole RowLimit under load (§2).
- Explain the 400/min drain rate (§3).
- Optionally prune `QueueDepthMetrics.Observed` in `QueueDepthProbe.PruneState`.
