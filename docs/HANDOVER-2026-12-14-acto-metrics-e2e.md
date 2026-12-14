# Handover 2026-12-14: plan headed live e2e regression for the Acto Metrics overlay

**Branch:** feature/acto, HEAD `0bb9577d`, not pushed.
**Next action:** write the plan with **superpowers:writing-plans**, then ask the user to review it and choose how to run it. Nothing of this is planned or built yet.

## What the user asked (2026-12-14)

> plan ui inhead e2e regression tests with real workflows and verify by prometheus and playwright … use the tools script to create throughput … to run constantly

In practice:
- **Headed** Playwright regression specs for the Metrics overlay, run against the **real** dev cluster with **real workflows** (not mocks).
- **Two kinds of proof:**
  - Playwright checks what the UI shows: chips, Layers ▾, the Metrics tab, the conclusion.
  - Prometheus, queried directly through `/prom/` or a port-forward, checks that the UI's numbers match the series.
- **Throughput** comes from a `tools/` feed script that runs constantly in the background during the run. The chips then show live, non-idle numbers: waiting with a trend, and handled per second.

## Where things stand

- **Metrics overlay:** built and deployed to dev on 2026-12-14. Plan `docs/superpowers/plans/2026-12-14-acto-metrics-overlay.md`, spec `docs/superpowers/specs/2026-12-14-acto-metrics-overlay-design.md`, build notes `docs/HANDOVER-2026-12-14-acto-metrics-build.md`.
- **Live route checks passed:**
  - `/prom/-/ready` and queries return 200, other paths 404, POST 405.
  - All 11 `pipeline_*` metrics exist.
  - Queue-wait carries `processorId`, and queues are named `processor-<id>`.
  - Every gate ratio reads 1.
- **Not yet checked:** the chip's look on screen (the 6px gap before the entrance handle, the raised chip and its leader line).
- **Port-forward:** Acto is port-forwarded on `localhost:18083` (`kubectl -n skp port-forward svc/acto 18083:8080`). A rollout restart drops it.
- **Checks inside the pod:** use `127.0.0.1:8080`, not `localhost`, which fails there.

## Facts for the plan

- **Regression specs:**
  - They live in `src/Acto/e2e/regression/`. The last is `29-since-12-13-live.spec.ts`, so new ones start at **30**.
  - Live specs skip unless `ACTO_E2E_LIVE=1` (`test.skip(process.env.ACTO_E2E_LIVE !== '1', …)`). See spec 29 for the pattern: it writes an evidence JSON to `test-results/`, starts and stops only `e2e-` workflows, and the teardown checks that no `e2e-` rows are left.
  - Run headed with `npm run e2e:regression` (`scripts/e2e-watch.mjs` adds `--headed`). For one file: `npx playwright test --headed e2e/regression/30-….spec.ts`.
  - Helpers are in `src/Acto/e2e/` (`helpers.ts`, `fixtures.ts`, `stack.ts`, `db.ts`, `seed.ts`, `showMenu.ts`, `changesMenu.ts`). Copy the Show ▾ helper's shape for a Layers ▾ helper.
- **Feed scripts:**
  - In `tools/`: `simulate-endless-feed.py` (the chain: filefetcher → archiveexpander, …), `simulate-endless-object-feed.py`, `simulate-mixed-feed.py`, `simulate-approved-feed.py`, `simulate-unapproved-feed.py`.
  - The endless feed pushes into `/mnt/skp-files/in` on node `desktop-control-plane`, with Kafka `localhost:19092` and topic `skp-paths`.
  - The chain's workflow runs on cron `5,35 * * * * *` with `maxMessageCount: 25`, so it imports at most 25 per tick.
  - Read each script's docstring for its flags, and check the dev-machine quirks first (`confluent_kafka` was once blocked by App Control).
- **Real workflows:**
  - Chain `8cfdbcdb-a7e0-4a7d-9b4d-e4120ccacf02` and napole-splitchain `2975f4b3…`.
  - After a reboot, run `tools/dev-up-after-restart.ps1` (it also starts `skp-kafka`).
  - Rule from earlier suites: never edit real rows beyond their location, and Start/Stop only `e2e-` workflows. Decide in the plan whether the Metrics specs only read the real running workflows. Recommended: read only.
- **Values to cross-check through Prometheus:**
  - `waiting` = `max(last_over_time(pipeline_queue_depth{queue="processor-P"}[1m]))`.
  - `handled` = `sum(rate(pipeline_messages_consumed_total{processorId="P"}[1m]))`.
  - Chips use K/M rounded down; the tab shows exact numbers. Polls run every 5, 15, 30 or 60 s, and metrics resolution is 15 s, so compare within a tolerance or against the same poll's moment. Don't use exact equality across time.
- **UI states to cover:**
  - Chips on running saved steps; none when Metrics is off, on a draft step or on a stopped workflow.
  - Live, stale and no-data states. Stale can be forced by blocking `/prom/` in Playwright with `page.route`.
  - Layers ▾ count and interval.
  - Metrics tab rows, problem-first order, rank line.
  - Conclusion written once with Refresh. Its model call needs `KIMI_*` on dev, otherwise the spec asserts the "not configured" message with Try again.
  - Every design action still works with Metrics on.
- **Commits:** the main checkout holds the user's uncommitted edits (~29 files, a StudioApi→ActoApi rename). Commit only your own files and never stash or reset them.

## Built, 2026-12-14

The plan (`docs/superpowers/plans/2026-12-14-acto-metrics-e2e.md`) is built, through commits `c9bbb170..`, and not pushed.

- **Specs:** `30-metrics-live.spec.ts` (M0-M5, read only) and `31-metrics-design-live.spec.ts` (D1-D3, `e2e-` rows only).
- **Helpers:** `e2e/prom.ts` (the Prometheus oracle), `e2e/metrics.ts`, `e2e/layersMenu.ts`.
- **Runner:** `npm run e2e:metrics` (`scripts/e2e-metrics.mjs`). It does a preflight, runs the feed in the background (through
  `scripts/feed-shim.py` when App Control blocks `confluent_kafka`), warms up, takes the model from the acto pod, runs both specs
  headed, and stops the feed.
- **Vite:** the dev server got a `/prom/` route like nginx's. Without it the e2e server answered `/prom/-/ready` with its index
  page and status 200.
- **Last run:** 9 passed, teardown clean, unit suite 1355 passed. Details are in `src/Acto/e2e/regression/README.md`
  ("Metrics overlay, live").
- **For the user's eye:** `src/Acto/test-results/regression-31-chips.png` (the chip against real handles; the measured gap is 6.8 px).
- **Observed:** the Metrics tab flags kafka-exporter's memory as growing (`5c2b4c34…`).
