# Handover 2026-12-14 (afternoon): Metrics fixes, Napole without a row limit, stale queue gauge

Branch `feature/acto`. This work follows up `docs/HANDOVER-2026-12-14-processor-leak-load-test.md` §5; items #1–#5 there are now done.
- **Pushed:** everything.
- **Later 12-14 (evening session):** #5 rolled out to the orchestrator and checked live (§2); the three Acto chip issues fixed and deployed (§3); FileFetcher's probe disagreement explained (§3).
- **Your own uncommitted edits** (Acto, analyst yaml, tools) are untouched. Where they shared files with mine, only my hunks were committed.

## 1. Done and live on dev

| # | What | Commits | Verified |
|---|---|---|---|
| 1 | **Metrics false "growing"** (see below) | e0725c73, 51617ac5, f37992fc, abdb3331, 2b354228 | replay of the 10× test, vitest, headed e2e 30–31 |
| — | **Chip click** (see below) | 8e177292 | new e2e 31·D4 |
| 2 | **Short times and Refresh spinner** (see below) | 38cbd7cf | vitest, e2e 30·M5 |
| 3 | **Napole counts in ES** (see below) | 949bd7fc | live comparison: 225 windows, 64,215 executions, 0 mismatches; first live tick matched |
| 4 | **The "slow drain" was not slow** (see below) | b28b4fab | importer batch logs and Kafka record timestamps |

**#1, Metrics false "growing".** These changes stop bursty or standing queues from showing "never · growing", a red chip and "add a copy":
- The waiting trend is now `deriv` of each minute's lowest depth.
- A new reading, `waitingRise`, is the last minute's lowest count minus the highest of 4–5 minutes ago.
- "Growing" now requires trend > 0 **and** rise > 0. If the rise reading is missing (less than 5 minutes of history), the trend alone decides.
- A queue with messages waiting that is neither shrinking nor growing reads `steady · not shrinking`, in green.
- The conclusion suggests another copy only when the problems include `busy`.

The design is in `docs/superpowers/specs/2026-12-14-acto-metrics-burst-trend-design.md`.

**Chip click.** Clicking an entrance chip picks its step and opens Processor › Metrics, without panning the board.

**#2, short times and the Refresh spinner.**
- Work avg, work p95 and queue wait p95 show one decimal from 1 s to 10 s (`2.9s`).
- The conclusion's Refresh button shows the toolbar spinner, `◌ Refreshing…`.
- The spec's rate examples now read `12/s` and `14/s`.

**#3, Napole counts in ES.** The statement ends in a STATS with no BY, so it returns one row of totals (`SectionTally`) and has no 10,000-row limit.
- The 10× windows of 14–15K executions now count correctly, in 0.7–2 s.
- Processor row `d336a2e3` is now version 3.0.3, sourceHash `57727325…`.

**#4, the drain.** The importer read at its ceiling, 1,500/min (6 × 250), the whole time. The feeds produced in bursts, and that made the lag slope look like ~400/min. Details are in the earlier handover, §3.

Acto (`acto:local`) and Napole (`processor-napole:local`) are rolled out on dev. The Acto port-forward on `localhost:18083` was restarted in the background; re-run `kubectl -n skp port-forward svc/acto 18083:8080` if it's gone.

## 2. #5, stale queue gauge: committed, NOT deployed (`43f31bbe`)

**The fix:**
- `QueueDepthMetrics.Forget(queue)` drops a queue's series.
- `QueueDepthProbe` calls it for queues that left its list (`PruneState`, via its own `_reported` set).
- It is also called on a broker 404 (new virtual `QueueStatsProbe.OnMissing`).
- Other failures do not forget: an outage fails every queue at once.

**Tests:** new `QueueDepthTests.AForgottenQueueStopsReporting`. I ran it in the SDK container together with `ProcessorHostWiringTests` (12/12).
- `BothInstrumentsUseAnAnnotationUnitRatherThanOne` fails, and it did already: dev-machine-quirks records it as failing on `ef1e9a1e`.
- I did not watch the new test fail before the fix.

**Packaging:** Messaging.Transport 1.0.0 was repacked in place. The nupkg and the hash line in 20 `packages.lock.json` files are committed.

**Status (later 12-14):** steps 1–2 done. The branch is pushed and the orchestrator is rebuilt and rolled out (3/3, no errors, each replica reporting depth). Step 5 done live: orchestrator-0 probed Napole's queue (dispatch 14:05:04); Napole scaled to 0 and the queue deleted at 14:05:11; the probe got a 404, the last sample was 14:05:13, and the series left Prometheus at 14:10:13. That is the collector's default 5 min expiry (no `metric_expiration` set), not one probe pass. Napole scaled back at 14:11 (queue redeclared, 1 consumer); its 14:15 tick reported normally (95 executions). Steps 3–4 done at 14:20–14:26 UTC: all 12 deployed processors (Napole included) and BaseApi rebuilt and rolled out. **No row needed a new sourceHash:** the hash covers only each processor's own .cs (SourceHash.targets), and the fix is in the Transport package, so all 12 build hashes equalled their rows. Every processor queue has its consumer back; the only new log noise was one transient 405 on Napole's reply queue while old and new pods overlapped. #5 is fully rolled out.

**To roll out:**
1. `git push`.
2. **Orchestrator first.** It watches 32 queues, which is where the phantom "86 queued" came from, and it has no source-hash row to update.
   - `docker build -f src/Orchestrator/Dockerfile -t orchestrator:local .` (check the image name in its k8s yaml).
   - `docker save --platform linux/amd64 <img> | docker exec -i desktop-control-plane ctr -n k8s.io images import -`
   - `kubectl -n skp rollout restart` the orchestrator.
3. **Each processor** gets the fix only when its image is rebuilt.
   - A rebuild changes its source hash, printed in the build log as `SourceHash (<Project>): <hash>`.
   - PUT the new `sourceHash` (and bump `version`) on its row in `/api/v1/processors/{id}` **before** the rollout, or identity discovery retries forever. That's what was done for Napole today.
4. BaseApi also runs a probe. Rebuild it when convenient.
5. **Check:** delete or rename a test queue (or stop a workflow whose processor queue is removed). In Prometheus, `pipeline_queue_depth{queue="<it>"}` should vanish about 5 min after the probe's 404 (the collector's default expiry), instead of holding its last value. **Done 12-14, see Status above.**

## 3. Left open / deferred
- **Acto chip, small issues:**
  - ~~no keyboard access~~ fixed later 12-14: `tabIndex=0`, Enter/Space open it, the board never sees those keys; the global `.link:focus-visible` outline shows;
  - ~~its `aria-label` hides the numbers and uses the step id~~ fixed later 12-14: "<step name>: 41 waiting, rising; 9.8/s handled. Open Metrics" (`chipLabel`);
  - ~~a link chip catches clicks and bend-drags on the wire under it~~ fixed later 12-14: a still press on the chip opens Metrics; a press that moves 6 px is handed to the wire's hit line under where it began, so the wire bends (e2e 31·D5). A click on the chip over the wire still opens Metrics, because the chip is drawn on top.
  - Deployed: `acto:local` rebuilt from the working tree (so with your uncommitted Acto edits, as the earlier deploys today) and rolled out at 14:13 UTC; bundle `index-OpGt-UGq.js`. Port-forward `localhost:18083` restarted.
- ~~**A wording oddity:** "steady · not shrinking" can show next to an ↑ arrow~~ fixed later 12-14 (user: make the arrow match): the chip's and the tab's ↑ now follow `rising()`, the rule behind red and "growing"; steady shows no arrow. The spec's §"The arrow" is updated; e2e 30·M2, 30·M3 and 31·D2 pass live with the new oracle.
- **Two probes disagree on FileFetcher's queue:** FileFetcher's own probe reports 0 while the orchestrator's probes report about 20. The overlay takes the max. **Checked later 12-14: not a bug.** Over 6 h, the four reporters (3 orchestrators + FileFetcher) disagree only during the two bursts (11:42–11:44, 12:11–12:13), and the orchestrators disagree among themselves just as much. Each probe samples every 10 s at its own moment, and the queue moved by tens a second. Outside bursts all four, and the broker, read 0. Taking the max is right.
- **Napole:** `ReachRules` + `ExecutionTrail` remain only as the C# reference (`SectionTally.Of`, used by the tests' fake source). The comparison script is in the session temp (`$TEMP/napole-agg/compare.py`) and is not kept; the method is recorded in the code comment in `ElasticTrailSource.cs`.
- **The feed:** `simulate-endless-feed.py --start-serial 2100001` (pid 23292, started 12:22 UTC) is still running at the end of the evening session; left alone.
- **#5 is fully rolled out.** Port-forwards restarted: BaseApi `localhost:18080`, Acto `localhost:18083`, Prometheus `localhost:19090`.
