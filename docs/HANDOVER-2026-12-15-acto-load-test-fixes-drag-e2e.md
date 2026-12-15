# Handover 2026-12-15: Acto fixes from load test round 2, drag regression with Metrics on

Branch `feature/acto`. Nothing committed yet. Acto is deployed to dev from the working tree (bundle `index-CIhiCH-r.js`), which also carries the user's own uncommitted Acto edits.

## Decided 2026-12-14 (no code)

- The L2 gate means "Redis is dysfunctional, regardless of the reason". OOM trips it on purpose (ec568226).
- No Redis memory checks in code: the org monitors Redis. A fire-time intake limit was built, deployed and **rolled back** the same day. The orchestrator on dev is the committed code again.
- Capacity is handled by sizing: small importer batches. Dev's importer `93449aa4` runs at `maxMessageCount: 25`.
- Not monitoring `orchestrator-result` in Acto for now (user).

## Fixed (Acto, `src/Acto/src`)

| # | Load-test finding | Fix |
|---|---|---|
| 1 | The conclusion called memory growth "a slow leak" and quoted raw numbers ("~53,246 time units", "15,492 bytes/s") | `metrics/conclusion.ts`: the model gets every value as the tab shows it, with units (`93 MiB of 512 MiB (18.1%)`, `+0.8 MiB/min`, `44ms`, `~7h 52m if the last 15 min trend held`). New system rules: quote numbers exactly as given, with their units; memory growth over 15 min can't tell a leak from warm-up, so don't call it a leak. The spec's Memory problem rule (any growth) is unchanged. |
| 2 | "Backlog empties in" lagged a fast drain (≈ 1h 55m while 422 → 0 in 50 s) | New reading `waitingFast` = `deriv(max by (queue)(pipeline_queue_depth)[1m:10s])` (`metrics/prom.ts`). `falling(r)` (`metrics/derive.ts`) = the steeper of it and the 5-min low-point trend, 0 while growing. It drives empties-in, the "shrinking N/min" line, the tab's ↓ and the chip's ↓, so chip and tab agree. |
| 3 | kafka-exporter's rank line named another workflow | `rankOf(…, stepId)`: opened from a step, only the workflows running that step compete. The stepless processor card keeps "the worst". `chipWorkflowsOf` now carries `stepId`. |
| 4 | Importer "Keeping up 110.7% · arriving 0/s" | With nothing waiting, arriving = handled (an empty queue's trend is noise). The long form of `rate()` reads per minute under 0.1/s (`5.4/min`, `<0.1/min`); chips keep `/s`. |
| 5 | "Push · 1" unexplained | **Not a bug.** It was a real unsaved layout move of `sk-normalizer-alphabeta` in the Playwright browser's `acto.board` (draft at 1569.5, −43.5; stored at 1760, 96), left by some earlier session. The ▾ list showed it as "Layout only · moved". Discarded there. |
| 6 | Spec 26 not run live | It failed on a stale e2e selector: `button.show-menu` also matches Layers ▾. `e2e/showMenu.ts` `showButton` excludes it. **9/9 live.** |
| 7 | Runbook | `k8s/README.md` § "Redis full (L2 out of memory)": why it can't drain, signs, recovery (raise maxmemory in place, never above the container limit), sizing. |

The e2e oracle (`e2e/prom.ts` `fast`, `e2e/metrics.ts` `arrowFor`) follows the new ↓ rule; spec 30 uses it.

## New: regression 32, dragging with Metrics on (`e2e/regression/32-metrics-drag-live.spec.ts`)

Live only (`ACTO_E2E_LIVE=1`); nothing is pushed and nothing is started.

- **G1** Each toolbox item (triangle, cache, step) dropped with Metrics on: placed under the pointer, picked, one unsaved row, no chip on the draft step.
- **G2** Triangle, step and cache each dragged: px for px with the pointer mid-drag, and stays where let go. Two picked steps move together. A board pan moves the cards with the view. Real chips unchanged; Discard puts every card back.
- **G3** A real step with an unraised chip, dragged: the chip keeps its offset to the card mid-drag and after the drop. Undo puts the card back to 0.01 and leaves Push clean.
- **G4** A triangle dropped 25 px in front of a real chip raises it. Dragged away, the chip comes back beside the card. Two undos leave nothing unsaved.
- **G5** Schemas mode: a schema card and a processor card drag with Metrics on.

Every test asserts that no chip except a link takes the pointer, and that the real chips are unchanged.

Traps:
- React Flow drops the first pointer step that crosses its drag threshold, so compare from mid-drag on, not against the total drag.
- A toolbox drop slides 16 px clear of other items, so G4 picks a chip with 260 units clear in front.
- A processor card shows in Schemas mode only while no step runs it.

## Results

- vitest: 1,406/1,406 and the type check. One test failed once in a full run, passed on rerun, and wasn't identified.
- Live:
  - spec 32: 5/5
  - spec 26: 9/9
  - `npm run e2e:metrics` (specs 30 and 31, with feed and real model): 11/11
- Dev check in the browser:
  - split-exporter's rank reads "Slowest of 10 steps in filefetcher-archiveexpander-chain".
  - Importer: "Keeping up 100% · handled 0.1/s · arriving 0.1/s".

## Seen, not changed

- With every queue empty, each waits 0, so every step ties and reads "Slowest of N steps". Equal waits sharing a place is the spec's rule; it reads oddly when nothing waits anywhere.
- The Acto port-forward on 18083 now runs from this session: `kubectl -n skp port-forward svc/acto 18083:8080 --address 0.0.0.0`. The service port is 8080, not 80.
