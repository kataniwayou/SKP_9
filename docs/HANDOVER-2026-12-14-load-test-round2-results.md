# Load test round 2: results (2026-12-14, 16:38–17:17 local)

Plan: `docs/HANDOVER-2026-12-14-load-test-round2.md`. Round 2 went past the plan, as asked: **more throughput and larger files**.

## 1. What was run

| Phase (local time) | Load | Importer | Redis |
|---|---|---|---|
| 16:38 baseline | the normal feed only (5 files / 30 s) | 25 per 10 s | 192Mi / maxmemory 144mb |
| 16:40 **burst** | 12 feeds, `--interval 0.5 --max-files 500`, **265 KB archives** (wav 1.5 s; round 1 used 44 KB) → 6,000 files in about 1 min | **500 per 10 s** (3,000/min) | 144mb |
| 16:51 **steady 1** | 12 feeds, `--interval 1.0 --no-wipe`, 265 KB → **~2,100 files/min** fetched | 500 | 1Gi / 900mb (resized, user's OK) |
| 17:01 **steady 2** | 12 feeds, `--interval 2.5 --no-wipe`, 265 KB → **~1,250–1,330 files/min** for 15 min | 500 | 2Gi / 1.8gb |

- The big archives come from `docs/handover-2026-12-14-load-test/bigfeed.py`, which runs the unchanged `tools/simulate-endless-feed.py` with a longer wav.
- `--no-wipe` was used for the steady phases. A wipe at lag 0 deletes files that FileFetcher's queue still holds, which would add false "does not exist" failures. The burst feeds were stopped before they wiped.
- Acto was read with Playwright at a 5 s poll: one minute per processor (12 readings each), 132 readings in all. A page `fetch` wrapper captured each poll's raw Prometheus answers together with the tab text and the step's chip.
- Captures and screenshots: `.playwright-mcp/lt2-*` (untracked).

## 2. Headline: Redis L2 is the capacity limit, and a full L2 wedges the chain

1. **Burst, at 144 MB.** Redis filled in about 1 minute. Each in-flight branch output is a `skp:data:*` blob with no TTL, and with 265 KB files about 2,000 of them fill 144 MB.
   - Writes then fail: `OOM command not allowed`, 836 rejected writes.
   - `L2 gate closed — projection store unusable, consumers paused` follows on the orchestrator and 7 processors.
   - Throughput fell from about 1,800 to **13 files/min**.
2. **Steady 1, at 900 MB.** Every processor queue stayed short, and every Acto chip stayed green. Even so, Redis climbed about 4 MB/s to 900 MB.
   - The backlog was on **`orchestrator-result`, at 7,754 outcomes**. Each outcome keeps its blob alive until the orchestrator handles it.
   - The orchestrator handled about 9,400/min (peak 12,600). 2,100 files/min needs about 13,000/min, at about 6.3 orchestrator messages per file.
3. **It does not recover on its own.**
   - At 900 MB, with the feeds stopped, `orchestrator-result` sat frozen at about 7,565 for 2 minutes, with the orchestrator's gate shut.
   - The orchestrator needs L2 writes to make progress, and only its progress frees L2. It is a livelock.
   - Raising maxmemory freed it within 2 minutes; the orchestrator then peaked at **21,000/min**.
4. **Steady 2 (~1,300 files/min) is sustainable.** Redis stayed at 2–33 MB, `orchestrator-result` at 140–200, and lag under 220, for 15 minutes.

Why the orchestrator managed only ~9.4K/min in steady 1 but 21K/min while draining is **not explained**. A likely factor is shared CPU on the single kind node, which the feeds and every processor were using at the same time. Not verified.

**Decisions needed:**
- **Redis size and policy.** Size it for in-flight bytes: blob size × the outcomes allowed to queue. Or cap the work in flight (admission limit) before L2 fills.
- **The wedge.** A gate that closes on a full store should not stop the one consumer that frees it. For example, let the orchestrator keep consuming outcomes that only delete or advance, or reserve headroom for it.
- **Acto has no view of `orchestrator-result`.** The real bottleneck was invisible on the board.

## 3. Each processor (Acto Processor › Metrics, 1 minute at a 5 s poll)

| Processor | When | Handled | Waiting | Busy | Work avg / p95 | Memory (of limit) | Seen in Acto |
|---|---|---|---|---|---|---|---|
| kafka-importer | steady 1 / 2 | 0.1/s triggers, **out 47/s / 22/s** | 0 | 31% / 18% | 3.1 s / 4.9 s; 1.8 s / 2.4 s (500-record batches) | 98 / 384 Mi | green; 0 failed sends of 15,155 |
| file-fetcher | burst (wedged) | 0.2/s | **428 ↑ red** | – (0 consumers) | – | 93 / 512 Mi | **Gate shut**, "never · growing 107–125/min"; a true positive |
| file-fetcher | recovery | 26 → **81/s** | 422 → 0 in 50 s | 4% | 5 ms | 91 / 512 Mi | green ↓ |
| file-fetcher | steady 1 | 29–45/s | 37–111, bursty | 22% | 7 ms / 15 ms | 89 / 512 Mi | **green ↓ "shrinking"; no false growing** |
| file-fetcher | steady 2 | 16–22/s | 10–47 | 14% | 8 ms / 14 ms | 89 / 512 Mi | green, then ↓ |
| archive-expander | steady 1 | 17–25/s | 0–15 | 20% | 9 ms / 17 ms | 103 / 768 Mi | green; heap 14 → 48 MB under load |
| sk-normalizer (2 copies) | steady 1 | 14–19/s | 0 | 19% | 21 ms / 60 ms | 105 / 768 Mi | green |
| archive-collapser | steady 1 | 5.5–7.7/s | 0 | 7% | 11 ms / 20 ms | 88 / 768 Mi | green |
| file-persister | ramp to steady 2 | 0 → 8.7/s | 0 | 6% | 7 ms / 13 ms | 108 / 512 Mi | green; container 15 → 35% (anon +8 MB, heap flat: likely page cache from writes) |
| kafka-exporter (3 steps) | steady 2 | 17–22/s | 0 | 21% | 12 ms / 18 ms | 86 / 384 Mi | green; 0 failed of 23,069 |
| outcome-recorder | steady 2 | 10–14/s | 0–1 | 8% | 7 ms / 13 ms | 81 / 768 Mi | green; one "steady · not shrinking" at 1 waiting |
| napole | steady 2, across the 17:05 tick | tick-driven | 0 | 4% | 1.4 s / 2.4 s | 76 / 192 Mi (40%) | grey → green at the tick |

- **No restarts, no OOM kills, no dead letters, 0 parked** anywhere across the run.
- Memory rose with load and stayed bounded:
  - the largest heap was the expander's 48 MB;
  - the highest share of its limit was Napole's 40% (round 1: 59%).

## 4. Against the round-2 table

| # | Result |
|---|---|
| A | **Pass.** FileFetcher was bursty at 37–111 waiting and read "shrinking", green. "Growing" with a red ↑ appeared only during the real wedge (428 waiting, 0 consumers). The conclusion never suggested a copy while not busy. |
| B | **Pass.** 132 readings, 0 disagreements: chip ↑ ⇔ red ⇔ the tab's raw ↑ ⇔ "growing" ⇔ the rule recomputed from the raw answers (`check_growing.py`). |
| C | **Pass.** 17:05 tick: 16,612 executions (the window that included the wedge). 17:15 tick: 11,700 executions (steady), 40% output / 20% discarded / 60% failed, which is the feed's designed mix; 0 re-imported. No truncation warning. |
| D | **Pass.** All 14 orchestrator queues in Prometheus exist in RabbitMQ, with no phantoms. Depths agree within sampling (`orchestrator-result` 149 vs 147). |
| E | **Better on files × size, but a new limit.** About 1,300 files/min of 265 KB files are sustained (round 1: 1,150/min of 44 KB). Above that, the orchestrator and Redis L2 limit it (§2), not the importer. |
| F | **Not re-measured as a separate step.** The importer at 500 per 10 s was never the limit: steady lag stayed under 220. After the wedge was freed, the chain caught up on 1,800 lag plus about 7,500 outcomes in about 2 minutes. |

## 5. Acto observations (smaller)

1. **The conclusion calls every processor's memory "a slow leak".** Every pod restarted about 25 minutes before the test, so each memory trend was positive. Some texts also quote raw numbers such as "~53,246 time units" or "15,492 bytes/s". Its "full in ~Xh" projections ranged from 4 h to 38 d.
2. **"Backlog empties in" lags behind a fast drain.** During the recovery it read "≈ 1h 55m · shrinking 3.6/min" while FileFetcher drained 422 → 0 in 50 s at 80/s. The deriv over 5 minutes of per-minute lows is slow to follow a drain.
3. **Rank line for a shared processor.** On kafka-exporter's `split-exporter` (filefetcher chain), the line read "Slowest of 2 steps in napole-splitchain", that is, another workflow's rank.
4. **Importer "Keeping up 110.7% · arriving 0/s".** The trigger rate rounds to 0.
5. **"Push · 1" is still shown** (unexplained since round 1). Nothing was pushed.

## 6. Changed during this session

- **"Wait for a new message" rounds up** (user, mid-test): `durationUp` in `src/Acto/src/metrics/format.ts`, used by `MetricsTab.tsx`. 0.2s reads `≈ 1s`, 61s reads `≈ 2m`, and 10,000s reads `≈ 2h 47m`. Tests are in `format.test.ts` and `MetricsTab.test.tsx`. The spec, §4 of `2026-12-14-acto-metrics-overlay-design.md`, notes the rule. Not committed and not deployed.
- New scripts in `docs/handover-2026-12-14-load-test/`:
  - `monitor2.py`: monitor.py plus Redis memory and an interval argument;
  - `bigfeed.py`;
  - `check_growing.py`.
  - `verify_tab.py` predates the 12-14 growing rule and needs updating before reuse.

## 7. Restored

- Importer `93449aa4` is back to `maxMessageCount: 25`; the chain was restarted so the payload is re-snapshotted. Both workflows are live.
- Redis is back to 192Mi / maxmemory 144mb (resized in place, no restart, L2 kept).
- Acto's poll is back to 15 s.
- `/mnt/skp-files/in/g1…g12` were removed (8.7 GB).
- The normal feed (`--start-serial 2100001`, Windows pid 23292) ran throughout and is still running.
