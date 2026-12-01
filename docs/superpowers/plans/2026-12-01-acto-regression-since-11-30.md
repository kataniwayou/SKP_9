# Acto regression since 2026-11-30 — plan

User, 2026-12-01: "gather all the modifications from yesterday up to now and plan ui in head e2e regression tests that include
all the modifications. verify by es logs for real workflows and playwright for ui".

## What changed (2026-11-30 → now)

| # | Change | Commits |
|---|---|---|
| A | Cache lines bend as wires do; stored on the workflow-cache link (`cacheBends`); diagram draws them; chat `bend_cache_line` | `221f6e9d`, `515cb138` |
| B | No cron label on an entry arrow that fires ("not scheduled" / "frozen" stay) | `515cb138` |
| C | Every failure is a red line pasteable into the chat (`<what> · <kind> <name> <version> [id …] — <reason>. Fix: <fix>`), id collapsed, Ask chat; the chat's push/start/stop/take stored wait on the user's buttons | `515cb138` |
| D | Failure lines name every row they are about with its id and the problem's source (start gates per `offending`, BaseAPI ids in any reason named) | `52adaf65` |
| E | Discard · Pull · Push (git pattern): field-level merge on pull, push and load; dry run in pull; conflicts with Take stored (theirs on the conflicting fields) / Keep mine; undo states and ghosts merged; chat `push` / `pull` / `keep_mine` / `take_stored(ids)` | `27b047f9` |
| F | Every Output wording says push, not save | this round |

## Coverage

| # | Pinned by (Playwright, UI) | Real workflow (Elasticsearch) |
|---|---|---|
| A | 17 (gesture, Postgres, diagram, ghost, reload) | **20**: a bent cache line survives a merge and a real run |
| B | 17 | **20**: entry arrows of a running workflow show no cron label while the orchestrator fires them |
| C | 18 (format, id collapse, Ask chat, chat Take stored waits) | — |
| D | `draft.spec` (loop, real BaseAPI), `live/run.spec` (missing payload) | **20**: a refused Start's line names the step, processor, config schema and required field with ids; Ask chat fixes it |
| E | 19 (fields, conflict, Keep mine, Take stored, Pull alone, reload) | **20**: a change made elsewhere is pulled in by Push while the workflow is designed, the run uses the pushed payload; a conflict on a running workflow resolved through the chat's Keep mine |
| F | the wording checks in 18, 19, 20 | — |

## Spec 20 — `20-since-11-30-live.spec.ts` (live, headed)

Seeded (API, `e2e-r20-` rows): workflow W with entry E (outcome-recorder, cron `*/10`) → R (outcome-recorder), and entry N
(sk-normalizer, cron `*/10`, **no payload**: its config schema requires `handler`); cache C linked to W.

1. Bend W's line to C (drag); a change elsewhere to W's description (API). **Push** → Output "Pulled 1 change made elsewhere";
   Postgres has both the bend and the description.
2. **Start** → refused. The Start problem line names `step e2e-r20-N 1.0.0 [id …]`, the config schema and processor with ids,
   `requires: handler`, fix "add a payload … with handler; push, then start the workflow again". No ES dispatch.
3. **Ask chat** on that line (scripted model: `set_payload` then `push`) → the chat's Push waits for the button; click it →
   the payload is stored.
4. **Start** → running; the entry arrows show no cron label.
5. While it runs: rename R here and elsewhere (API) → **Push** stops on the conflict (red line naming `name`, theirs and mine);
   **Ask chat** (scripted `keep_mine`) → the Keep mine button → **Push** stores mine. The run goes on.
6. Wait ~35 s, **Stop**.
7. **Elasticsearch**: for W after the start: E and N dispatched on the `*/10` marks (same correlation per fire), E → R handed
   off under each fire's correlation, nothing dispatched after the stop. Evidence written to
   `test-results/regression-20-evidence.json`.

## Run

Headed, slowed, live: `$env:ACTO_E2E_LIVE='1'; npm run e2e:regression` (whole folder), then 17–20 again headed.
