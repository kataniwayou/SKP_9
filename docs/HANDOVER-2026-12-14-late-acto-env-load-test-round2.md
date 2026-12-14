# Handover 2026-12-14 (late): load test round 2, Acto environment tint, wait rounding, board chip removed

Branch `feature/acto`.

## 1. Load test round 2: done

Full results are in `docs/HANDOVER-2026-12-14-load-test-round2-results.md`.

**Headline:** Redis L2 and the orchestrator's `orchestrator-result` queue are the capacity limit, and a full L2 livelocks the chain.
- Each in-flight branch output is a `skp:data:*` blob with no TTL, alive until the orchestrator handles its outcome.
- With 265 KB archives, about 2,000 in flight fill dev's 144 MB.
- Above about 1,300 files/min, `orchestrator-result` grows and fills even 900 MB.
- Once L2 is full, the orchestrator's L2 gate shuts, so nothing frees L2. There is no self-recovery; only raising maxmemory freed it.
- Acto has no chip for `orchestrator-result`, so the board stayed green throughout.
- About 1,300 files/min of 265 KB files is sustainable on dev: Redis stayed at 2–33 MB.

**Checks:** A–D pass. E: better than round 1, with a new limit. F: not separately measured.

**Decisions open:**
- Redis sizing, or an admission cap on in-flight work.
- A fix for the wedge (let the orchestrator keep freeing L2 while its gate is shut).
- Showing `orchestrator-result` in Acto.

**Smaller Acto items found:**
- The conclusion calls every memory rise "a leak" and quotes raw units.
- "Backlog empties in" lags behind a fast drain.
- kafka-exporter's rank line names another workflow.
- "Push · 1" is still unexplained.

The scripts are in `docs/handover-2026-12-14-load-test/`: `bigfeed.py`, `monitor2.py`, `check_growing.py`. `verify_tab.py` predates the 12-14 growing rule.

**Cluster as left:**
- Importer `93449aa4` is back at 25.
- Redis is back to 192Mi / 144mb.
- Acto's poll is back to 15 s.
- The test folders are removed.
- The normal feed (`--start-serial 2100001`) is still running.

## 2. Acto changes (committed, deployed to dev)

- **2c76acdf: "Wait for a new message" rounds up** (`durationUp` in `metrics/format.ts`). 0.2s reads 1s, 61s reads 2m. The other durations still round down. Spec §4 updated.
- **a119d3e8: environment tint and label.**
  - `ACTO_ENV` (`dev` or `prod`) is set in `k8s/47-acto.yaml`; dev is set to `dev`. nginx serves it at `/env/config`, and `shell/environment.ts` reads it.
  - Light theme: dev page `#E3EFE9` with a green DEV tag; prod `#F6E2E4` with a red PROD tag.
  - Dark theme: `#0E1A14` / `#1C0F12`.
  - Only `--env-page` (the page behind the panels) changes. `--page` is untouched, because it is also used as text colour on ink buttons.
  - Empty or unknown value: no tint and no label.
  - A prod deployment only needs `ACTO_ENV: "prod"`; the image is the same.
  - Mock: https://claude.ai/artifact/DWyKDFgx7aZ1nheJLRffYA
- **Same commit: the board chip is removed.** That is the "board · N workflows" label at the top left of the board. The Show button still counts S/N while workflows are hidden.
- Tests: 1,400 vitest and the type check pass.
- **Spec 26 (`e2e/regression/26-show-menu.spec.ts`) was updated to read the Show count, but has not been run live.** Run it with `ACTO_E2E_LIVE=1`.
- Dev runs bundle `index-IQxCdFrD.js`.
- **Trap:** the env tag must not carry `data-env` itself. A `[data-env=dev]` rule on the span beats the dark theme's inherited colour (hit and fixed).

## 3. Your own uncommitted edits

- The StudioApi → ActoApi rename in `App.tsx` / `App.test.tsx`. Only my hunks were committed; the rest are still in the working tree.
- The other files from the session start: `api/client.ts`, `gen-api.mjs`, `k8s/43`, and others.

These are untouched, and the Acto image is built from the working tree, so it includes them.
