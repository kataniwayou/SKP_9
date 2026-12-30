# Acto regression suite

Narrative end-to-end runs, each built through the UI (or seeded where building is not the point) and checked with
Playwright; the live ones also read the orchestrator's own records in Elasticsearch. Specs 1–7 predate 2026-11-24;
8–12 cover every change from 2026-11-24 to `dc41011f` (plan:
`docs/superpowers/plans/2026-11-25-acto-regression-since-11-24.md`); 13–14 cover Schemas mode (plan:
`docs/superpowers/plans/2026-11-26-acto-schemas-mode-regression.md`).

## Running

From `src/Acto`, with BaseApi forwarded on `localhost:18080` and Elasticsearch on `localhost:19200`:

| What | Command |
|---|---|
| Headed and slowed (350 ms a step), not live | `npm run e2e:regression` |
| Headed, with the live runs (6, 12 and 14 start and stop their own `e2e-` workflows; 5 and 14 need a real workflow the cluster already runs) | PowerShell: `$env:ACTO_E2E_LIVE='1'; npm run e2e:regression` |
| Unslowed, headless | `npx playwright test e2e/regression` |
| One spec, headed | `npm run e2e:watch -- e2e/regression/8-board-look.spec.ts` (not `e2e:regression -- <name>`: Playwright ORs the two filters and runs the whole folder) |

The write guard in `e2e/fixtures.ts` holds as everywhere: only `e2e-` rows, Start/Stop only in the live run and only of
a workflow the run made, and the teardown fails the run if a real row changed beyond its location.

## Coverage, 2026-11-24 → 2026-11-25

| # | Theme (commits) | Pinned by |
|---|---|---|
| A | Restore brings a step's ghost wires (`aa35f43e`) | 9 · restore brings its wires |
| B | Entry-step crons end to end, workflow cron removed (`a3a8c0db`…`1ccf9af5`, 41 commits) | 6-cron-live (ES), 7-cron-validation |
| C | Ghosts drag and keep their place; the right-click box picks ghosts (`4a0de8dd`, `d2840634`) | 9 · ghosts drag, box-pick and restore |
| D | Cache items are `cache_items` rows, not part of the cache row (`itemCount` only); append/remove/page endpoints; per-entry limits; Cache tab edits cross as `cache_items` append/remove and bad items are refused (`cde15e7d`, `233a74da`, `5b369e9e`, 2026-11-26 items model) | 11 · the cache row carries itemCount and no items; 11 · Cache tab edits cross as append/remove |
| E | Valence/Studio and their endpoints removed (`3b421fbd`, `6a6c2b1a`) | 11 · removed endpoints are gone |
| F | A stop tears down every entry-cron job; a restart runs only the new activation (`2d2e10fe`) | 12 (ES) |
| G | An entry arrow moves only when it fires; frozen and unscheduled arrows say why (`6ea3960e`, `5eab52c1`) | 8 · idle entry arrows; 12 (ES) |
| H | Discard (`a0138573`) | 9 · Discard |
| I | Health hearts, beating when live (`f075a50f`, `6cd845bf`) | 8 · health hearts |
| J | Only a delete makes a ghost (`ec5277a5`) | 9 · only a delete makes a ghost |
| K | Wires wear the condition colour, no letter; into Never faded (`e9906db4`, `da70de57`) | 8 · wires; 12 (ES) |
| L | The Kibana diagram draws as the board (`cb3c729a`) | 8 · the published diagram |
| M | A dragged item is on top, "under" in amber, a drop slides aside, ghosts too (`a9067aed`) | 10 · drag |
| N | Toolbox drops slide aside; nudges stop (`dc41011f`) | 10 · toolbox drop and nudge |
| — | Analyst graph wording for entry crons (`ac36bc64`, `5c28a20a`, `14265340`) | not UI: the C# `Processor.Analyst` tests, not this suite |

## Coverage, Schemas mode, 2026-11-26

| # | Change (commit) | Pinned by |
|---|---|---|
| O | BaseAPI stores boardX/boardY on schemas and processors (`490c41b8`) | 13 · moves save; 14 (API read-back) |
| P | Rows carry the place; Save sends it; a move affects no workflow, so no dry run (`a4bf0704`) | 13 · moves save (no `/workflows/*/validate` call for a move alone) |
| Q | Wired / held / orphan, stepless processors, reference wires (`a69e8109`) | 13 · cards and wires |
| R | Card sizes, obstacles only while on, placement, settle on turn-on outside history (`6036c62e`, `c5e219ae`) | 13 · drag, nudge and settle |
| S | Picks, toolbar, bar, box select, schema ghosts; Delete only on orphans (`ecaa8e77`) | 13 · toolbar and bar; 13 · delete, ghost, restore, save |
| T | Toggle, cards, wires, hover, minimap, drag/nudge, light and dark tokens (`929dc667`, `0b62983e`) | 13 · toggle; 13 · cards and wires; 13 · look in both themes |
| U | Inspector read-only forms, chips, Undo/Redo locked (`2ed57a3e`) | 13 · Inspector |
| W | A dragged card stays lifted and a dragged schema's wires stay thick: hover is not followed mid-drag, and a board derived anew mid-drag keeps the drag (2026-11-26) | 13 · a dragged card stays lifted |
| X | Turning the Schemas mode on fits the board to every schema and processor card; off keeps the view (2026-11-26) | 13 · turning the mode on frames the board |
| Y | The chat follows the Schemas rules: set_shown ticks schema rows (set_schemas_mode went with the Show ▾ menu, 2026-12-03); pick, move, delete (orphans alone) and copy of cards as the board allows; read_board gives the cards, each with shown (drawn) and ticked (2026-11-26) | `e2e/chat-schemas.spec.ts` (real model); chat tool unit tests |
| V | Real workflows keep running after real schema and processor locations are saved | 14 (ES, live) |

## Metrics overlay, live, 2026-12-14

`30-metrics-live.spec.ts` (read only: the real running workflows, nothing written) and `31-metrics-design-live.spec.ts`
(`e2e-` rows only; it starts and stops only its own `e2e-` workflow). Spec: `docs/superpowers/specs/2026-12-14-acto-metrics-overlay-design.md`.
Plan: `docs/superpowers/plans/2026-12-14-acto-metrics-e2e.md`. Live only, and meant to run with traffic:

| What | Command (from `src/Acto`) |
|---|---|
| Check the environment only | `node scripts/e2e-metrics.mjs --preflight` |
| Both specs headed, with the feed | `npm run e2e:metrics` |
| One spec or test | `npm run e2e:metrics -- e2e/regression/31-metrics-design-live.spec.ts`, `npm run e2e:metrics -- -g "M4\|M5"` |
| You run the feed yourself | `npm run e2e:metrics -- --no-feed` |
| A run killed outright | the feed dies on its next write; the next run's preflight also stops any feed whose pid is in `%TEMP%\acto-e2e-feed.pid` |
| No chat model | `npm run e2e:metrics -- --no-model` (M5 then checks the "not configured" message) |

What it needs: BaseAPI on `localhost:18080` and Prometheus on `localhost:19090` (the forwards from
`tools/dev-up-after-restart.ps1`), the chain running, `skp-kafka` up, and Python for the feed.

- **The feed.** `scripts/e2e-metrics.mjs` runs `tools/simulate-endless-feed.py --interval 7.5 --no-wipe`: 40 files a minute, under
  the chain's 50. `--no-wipe` means the run deletes nothing on the node. When App Control blocks `confluent_kafka`, the same tool runs
  through `scripts/feed-shim.py`, which sends through `kafka-console-producer` in `skp-kafka`. The runner waits 90 s, checks that
  Prometheus sees messages consumed, runs the specs, and stops the feed. The feed's log is `%TEMP%\acto-e2e-feed.log`.
- **The model.** The conclusion (M5) uses `KIMI_*` from the environment, or else from the acto pod. The values go into the dev
  server's environment only; they are never printed or written.
- **`/prom/` on the dev server.** `vite.config.ts` mirrors `nginx.conf`: GET only, and only `-/ready`, `api/v1/query` and
  `api/v1/query_range`. Any other path is 404, any other method 405.
- **The oracle.** `e2e/prom.ts` asks Prometheus directly, with the spec's §4.4 queries for one processor, at the moment the app sent its
  own poll (`nextBoardPoll` in `e2e/metrics.ts`). It allows up to 3 polls for a match, and never compares exactly across time.
- **Fakes.** Only M4 uses them: `page.route` answers the app's `/prom/` requests with an abort, an empty vector or a 503 ready. A
  failing or empty Prometheus can't be made on a shared cluster.

| # | Spec rule | Pinned by |
|---|---|---|
| MO1 | §2.1 blocks nothing: pick, copy/paste, move, wire, delete, undo, redo, push, Start/Stop, every drag; no chip is ever drawn on the board [user, 2026-12-17] | 31 · D1, D2; 32 · G1, G2, G5 |
| MO2 | §2.2 saved state only: Processor › Metrics on every `.running` card reached by a live workflow (BaseAPI), and on other steps only when their processor runs; none with the tick off; Start adds it, Stop takes it back | 30 · M1; 31 · D2 |
| MO3 | §2.3, §4.1 availability: `/prom/-/ready` 503 disables the tick with its reason; a stored "on" counts 0 and can be cleared; the route's allow-list | 30 · M4, M0 |
| MO4 | §2.4, §7 stale: the tab's last values kept, `STALE SINCE`, no dots, Refresh disabled; live again after | 30 · M4 |
| MO5 | §2.6, §3 Layers · n ▾, interval 5/15/30/60 (default 15), `acto.layers` across a reload, Esc refocuses | 30 · M1 |
| MO6 | §4.2, §4.4 the tab's raw waiting (with trend arrow), consumers, in, out equal to Prometheus at the poll, also for a just-started e2e- step | 30 · M3; 31 · D2 |
| MO8 | §6.1-6.2 the tab: only with Metrics on; header; copies; raw waiting, consumers, in, out equal to Prometheus; problem rows first; rank; sparklines; it scrolls | 30 · M3 |
| MO9 | §7 no data: `–`/`–`, "no reading for this processor", no rank, no model call | 30 · M4 |
| MO10 | §6.4 conclusion: written once on opening, no call on polls, Refresh writes again and leaves the chat pane alone, the hint once the readings move, written once more on coming back; or "not configured" with Try again | 30 · M5 |

Evidence: `test-results/regression-30-evidence.json`, `test-results/regression-31-evidence.json`, `test-results/regression-32-evidence.json`.
The board's entrance chips were removed 2026-12-17 (user): their checks (old M2, D3-D5, G3, G4) went with them.

### Last run, 2026-12-14

| Run | Result |
|---|---|
| `npm run e2e:metrics` (headed, slowed, feed and model from the acto pod) | 9 passed (3.6 min). Prometheus saw 6.66 messages/s consumed before the specs. M2: 12 of 12 chips equal to Prometheus on the first poll, the busiest handling 0.6/s. M5: the real model wrote 3 conclusions (open, Refresh, back), none on polls. D3: the gap to the real handles is 6.8 px (tolerance 6 ± 1), 0.5 px off their height. The feed was stopped after the run |
| Teardown | `e2e- rows left: 0; real rows changed beyond location: 0; real rows whose location Acto wrote: 0` |
| `npx vitest run`; `npm run typecheck` | 1355 passed; clean |

Seen on the way, not a test failure: the Metrics tab put **Memory** first as a problem for kafka-exporter (`5c2b4c34…`, used by
2 steps of the chain and 1 of napole). Its memory is growing; the model read it as about 115 of 403 MB and climbing.

## Last full run — 2026-12-13

| Run | Result |
|---|---|
| `$env:ACTO_E2E_LIVE='1'; npm run e2e:regression` (headed, slowed, live, specs 1–29) | 102 passed, 1 failed, 19 skipped (46.4 min). The failure: `6-cron-live` "four entry crons on one branching workflow" (a cron fire a few seconds late, the known timing flake) |
| 6-cron-live alone, headed and live | 1 passed (3.2 min) |
| 28 headed; 29 headed and live, after `45924c27` | 7 passed; 2 passed. L1: both real workflows (the chain and napole) dispatched and finished in ES after a layout-only push, and their moved cards were put back through the UI (`l1Restore.throughUi: true`), which republished their diagrams. L2: the `e2e-` workflow kept its 10 s rhythm (gaps 9996–10003 ms) and went quiet after Stop |
| `npm run typecheck`; `npm test` | clean; 1182 passed |
| Teardown, every run | `e2e- rows left: 0; real rows changed beyond location: 0`. After 29, one real row "whose location Acto wrote": the chain's entry card went back to x 455.4068520781864, from …865 |

### 2026-11-26

| Run | Result |
|---|---|
| `$env:ACTO_E2E_LIVE='1'; npm run e2e:regression` (headed, slowed, live, specs 1–14) | 48 passed (27.2 min) |
| `npx playwright test e2e/regression` (headless, one spec per process; the single process was stopped for memory after 26 passes) | 44 passed, 4 skipped (live-only: 6, 12, 14 and one in 7). Spec 5 first failed 4 of 6 after a machine reboot left no real workflow running ("the cluster runs at least one workflow"); with `filefetcher-archiveexpander-chain` restarted, 6/6 |
| 14 again, headed and live, after the reboot | 1 passed: the real workflow dispatched at 16:10, 16:11 and 16:12 after the moves, every correlation finished; the `e2e-` run dispatched and completed 4×, then stopped |
| The rest of the e2e folder (headless, three batches) | 24 passed + 21 skipped (live-only), 38 passed, 55 passed |
| 13 alone (with 9 · a dragged card stays lifted), `--repeat-each 5` | 45 passed, none flaky |
| `npm run typecheck`; `npm test` | clean; 902 passed |
| 2026-11-27, items model (BaseApi + Acto deployed): `npx playwright test e2e/regression` headless, then cache/save/inspector/copy-items/chat-skills | 47 passed, 4 skipped (live-only) in regression; the others below |
| Teardown, every run | `e2e- rows left: 0; real rows changed beyond location: 0` |

Evidence from the live runs: `src/Acto/test-results/cron-live-evidence.json` (6), `src/Acto/test-results/regression-12-evidence.json` (12), and `src/Acto/test-results/regression-14-evidence.json` (14): per-tick
dispatch stamps, step ids and correlation ids from Elasticsearch.

## The changes of 2026-12-13

`28-since-12-13.spec.ts` (seeded `e2e-` rows, nothing started) and `29-since-12-13-live.spec.ts` (live, Elasticsearch). Plan:
`docs/superpowers/plans/2026-12-13-acto-regression-12-13.md`. Evidence: `src/Acto/test-results/regression-29-evidence.json`.

| # | Change (commit) | Pinned by |
|---|---|---|
| C1 | Show ▾ Caches section: rows A–Z with their workflows, the CACHES group tick (mixed ticks all), All/None, search; a cache's own tick only hides; ticked but every workflow hidden is greyed `workflow hidden`; `hiddenCaches` survives a reload; a jump to an unticked cache ticks it (`ba01caf0`) | 28 · Show ▾ caches |
| C2 | A key label opens Step › that workflow's assignment; picked workflows stay; the board does not pan; rule 2 relaxed: tabs only for workflows reaching the step, the pick list when none does (`6c5548a8`) | 28 · a key label opens Step › assignment |
| C3 | A near miss below a tiny key label at zoom 0.4 still opens it (`70c01a80`) | 28 · zoomed out to 0.4; also `e2e/key-label.spec.ts` |
| C4 | Push and ▾ are one button: touching, the same colour, ▾ disabled at nothing to push (`5eec7167`) | 28 · Push and ▾ are one button |
| C5 | One line per unsaved row (= Push · N through undo, redo, Push and Discard); a line opens its row, an assignment line picks its workflow and opens Step › assignment; a deleted row is a struck-through `DIV`; Esc and a press on the board close it (`5eec7167`, fixed in `4aa9e5b6`) | 28 · a line opens its row; 28 · the list follows undo, redo, Push and Discard |
| C6 | Two sections: workflow changes (new, deleted, item edits, any field but position; `· also moved`) apart from layout only (moved, moved line ends) | 28 · the list: one line per unsaved row; 29 · L1, L2 |
| C7 | A layout-only push changes nothing a workflow runs: the real running workflows dispatch and finish after it, every real row as it was beyond location; an `e2e-` workflow keeps its 10 s rhythm across it (gaps 10 s ± 6 ms) and goes quiet after Stop | 29 · L1 real workflows (ES); 29 · L2 an e2e- workflow (ES) |

## Failure lines for the chat, 2026-12-01

`18-failure-lines-for-chat.spec.ts`. Reads Postgres directly (`e2e/db.ts` `query`: the id in a line is the row's own). The model is
scripted with `page.route` (`/ai/config`, `/ai/chat/completions`), so the path is checked whatever the provider's state; the last test
asks the real model and runs only with the `KIMI_*` settings in the environment.

| # | Change | Pinned by |
|---|---|---|
| FL1 | A refused Save names the step by kind, name, version and its Postgres id, the reason and the fix; the id is collapsed, whole on a click, whole in a copy; Ask chat on red lines only | 18 · a refused Save's red line |
| FL2 | Ask chat opens the hidden chat and sends the line exactly; the chat's Take stored waits on the user's button; then the stored step is on the board and in Postgres | 18 · Ask chat |
| FL3 | A refused Start: the refusal and each problem a red line with the workflow's Postgres id; the line pasted as is reaches the model unchanged | 18 · a refused Start |
| FL4 | A fix only the user can do says `(yours: the chat cannot do this)`, in red, with Ask chat | 18 · a failure only the user can fix |
| FL5 | The real model, pasted a changed-elsewhere line, takes the stored step after the user's approval | 18 · the real model |

## No cron labels, 2026-11-30

`17-cache-bends-and-crons.spec.ts` (name kept). Its cache-line bend tests (CB1-CB6) were removed 2026-12-24: lines curve on
their own and nobody bends them. `16-wire-bends.spec.ts` (WB1-WB8), `40-entry-bend-gentle-hover.spec.ts` and `e2e/bend.spec.ts`
were removed with them, and `e2e/db.ts` lost `storedLinks`/`storedCacheLinks`/`storedEntryLinks` (the bend_x/bend_y columns go).

| # | Change | Pinned by |
|---|---|---|
| CR1 | An entry arrow that fires shows no cron on the board, also while its cron is edited; one that never fires still says `⏱ not scheduled` or `frozen`; the Link tab shows the cron | 17 · no cron on the board |

## Big cache, 2026-11-27

`15-big-cache.spec.ts` (A1-A5) runs only with `SKP_SCALE=1`: it builds a 1,000,000-item `e2e-` cache over HTTP (about 30 s each test), and A3 starts a workflow on it. Results of the whole big-data proof (S1-S10, R1-R7, A1-A5), the dev limits it needed and what it found: [BIG-CACHE-REPORT.md](BIG-CACHE-REPORT.md).

## Coverage, 2026-11-30 → 2026-12-01

Plan: `docs/superpowers/plans/2026-12-01-acto-regression-since-11-30.md`.

| # | Change (commit) | Pinned by (UI) | Real workflow (ES) |
|---|---|---|---|
| A | Cache lines bend (`221f6e9d`, `515cb138`); removed 2026-12-24 | — | 20 · a moved cache survives a merge and a run |
| B | No cron label on a firing entry arrow (`515cb138`) | 17 | 20 · arrows of the running workflow |
| C | Red failure lines for the chat, id collapsed, Ask chat (`515cb138`) | 18 | 20 · Ask chat on a Start problem and on a conflict |
| D | Failure lines name every row with its id and the problem's source (`52adaf65`) | `draft.spec`, `live/run.spec` | 20 · the missing-payload line, fixed by the chat |
| E | Discard · Pull · Push: field merge, dry run, Take stored / Keep mine, chat push/pull/keep_mine (`27b047f9`) | 19 | 20 · a change made elsewhere pulled in by Push; a conflict on a running workflow kept as mine |
| F | Output says push, not save | 18, 19, 20 | — |

`20-since-11-30-live.spec.ts` is live only; its Elasticsearch evidence goes to `test-results/regression-20-evidence.json`
(per-fire dispatch stamps of both entries with their shared correlation id, E → R hand-offs, the moved cache row).

`21-chat-pull-push-real.spec.ts` asks the real model (KIMI_* from the acto pod's environment, never written): it pulls when asked;
on a conflict line it names theirs and mine and asks which, never picking; told, its Keep mine / Take stored and Push wait for the
buttons; on a Start problem line it lays the payload out from the config schema, asks for a value it cannot know (the handler),
and its push waits for the button (an offered Start is declined). 18's real-model test follows the same rule.

`22-start-cache-upload-live.spec.ts` is live only (spec `docs/superpowers/specs/2026-12-02-start-cache-upload-validation-design.md`):
Start uploads every bound cache to L2 before it answers 202 (one cache; three with one empty), refuses a running workflow with
`workflowRunning`, the toolbar's busy `Starting…`/`Stopping…` then Stop → Start, and a restart picks up item edits. It reads Redis
through `kubectl -n skp exec redis-0` and removes its workflows' L2 keys.

## Last run — 2026-12-01

| Run | Result |
|---|---|
| `$env:ACTO_E2E_LIVE='1'; npm run e2e:regression` (headed, slowed, live, 1–20; chat not configured) | 71 passed, 10 skipped, 1 failed: 14's "no dry run for a move" also forbade the push's own `/model/validate`; narrowed to the Start check, 14 then passed live |
| 14, 17, 18, 21 headed and live with the real model | 14 passed (14, 17, 18 non-real, 21 pull and conflict); 18-real and 21-start then fixed to the rule "never pick, ask for what cannot be known" and passed (7 + 3) |
| 20 headed, live | passed: 3 fires on the */10 marks, both entries per correlation, E → R each fire, nothing after the stop |
| Teardown, every run | `e2e- rows left: 0; real rows changed beyond location: 0` |

## Pull reads the live state; one size for the top bar, 2026-12-03

`25-pull-live-and-topbar.spec.ts`. Pull reads `GET /orchestration/live` and `GET /processors/liveness` itself, hub connected or not, so
run states and health hearts show what BaseAPI says now. Where the hub has to say something untrue, it is a fake (`routeWebSocket`)
that answers its Snapshot with a stale picture; the GET endpoints are always the real BaseAPI. Covers: over a stale hub, with the real
hub (every triangle and heart compared to the GETs), one half unanswered (kept, red line), the hub down (poll), and the top bar: one
size, one line, 6 px gaps in every state, and Discard · Pull · Push · Take stored · Keep mine end to end (theme toggle excluded).
Run 2026-12-03, headed: 5 passed; all 5 fail on the code before the change. Full `npx playwright test e2e --headed`: 189 passed, 56
skipped, 2 failed that fail identically before the change (`create.spec.ts:15`, `regression/2-shared.spec.ts:81`). Both were the
tests' own: the stack's workflow names have a gap (`untitled`, `untitled-3`), so the second new triangle is `untitled-4`, not the first
plus one; and since `80a4eb56` both shared-step payloads have two top-level keys. Fixed the same day; both specs pass headed (9/9).

## What the board shows: the Show ▾ menu, 2026-12-03

`26-show-menu.spec.ts` (spec `docs/superpowers/specs/2026-12-03-acto-board-visibility-design.md`). Seeds `e2e-sv26-w1 → a → shared`
and `e2e-sv26-w2 → b → shared` (b's payload linked by w2), every step on a throwaway processor whose Input is a wired `e2e-` schema,
plus an `e2e-` orphan schema; ticks and unticks in the real menu and checks the board. Where the hub must say a workflow runs it is
the fake hub (`fakeHub.ts`, `staleHub`, moved out of 25, which imports it too): nothing starts or stops. The chat's `set_shown` is
not asked here (the real model costs tokens); its unit tests cover it.

| # | Rule | Pinned by |
|---|---|---|
| SV1 | Unticking a workflow hides its triangle, arrows and only-its steps and wires; a shared step stays while any shown workflow uses it; the button fills and counts S/N (no board chip since 2026-12-14); Esc closes and refocuses; a group tick acts only on the rows the search matches | 26 · 1 |
| SV2 | `acto.shown` keeps the ticks across a reload; the search is not kept | 26 · 2 |
| SV3 | Pull: a workflow made elsewhere arrives shown; one deleted elsewhere loses its row and its saved tick | 26 · 3 |
| SV4 | Running / Stopped follow the live state (fake hub, then Pull's actual read); a tick does not change with the group | 26 · 4 |
| SV5 | Ghosts have no row; a step's ghost follows its workflow; a ghost workflow, and what follows it, stays shown even with None | 26 · 5 |
| SV6 | Push covers a change in a hidden workflow (read back through the API) | 26 · 6 |
| SV7 | The Orphan group tick shows the orphan card only; Schemas None hides every card; the red count stays | 26 · 7 |
| SV8 | A schema arriving by Pull is ticked when its whole group was ticked in the menu | 26 · 7b |
| SV9 | An Inspector chip on a hidden step (a schema card's Used by) re-ticks its workflow and picks the step | 26 · 8 |

The Schemas toggle is gone: 13, 14 and `e2e/chat-schemas.spec.ts` turn the mode on and off through `showSchemas(page, on)` in
`e2e/showMenu.ts` (opens Show ▾, Schemas · All or None, Esc), and read it from the button's shown-schema count (`expectSchemasOn`).
13 · 1 checks Show ▾ is first in the top bar, right before Board only (`/\bshow-menu\b/`), and the ticks kept under `acto.shown`;
13 · 6 still opens with the old `acto.schemas = '1'`, so it also exercises the migration.

Runs 2026-12-03, headed:
- 7b found a bug: a menu tick left `schemaGroupsAll` stale until a board change, so a Pull did not tick a new orphan (spec rule 7).
  It is fixed in `c85a5623`: `commitShown` passes every change through `withGroups`.
- After the fix: 26 → 9 passed; 13 → 10 passed (twice in a row); 14 live → 1 passed; `chat-schemas` (real model) → passed on
  its retry (the first attempt's model asked no delete question). Teardown, every run: `e2e- rows left: 0; real rows changed
  beyond location: 0`.
- The full suite before the fix: 199 passed, 56 skipped, 1 failed (7b).
- 13 · 8 now puts the real cards it moves back where it found them (try/finally, a location-only /model/apply). Every run used to
  leave one about 800 units lower, and the board's growing extent moved the seed in every framed view.
- 13 · 9 opens on its seed with every schema ticked (zoom 0.5, as 13 · 6 does), and its wobble stays more than 40 px clear of the
  board's edges. In the framed view it had come into React Flow's auto-pan band, and the view panned.

## Discard everything, and Remove in one step, 2026-12-17

Plan: `docs/superpowers/plans/2026-12-17-acto-remove-now-and-dropdown-outside.md`. Not live: no Start/Stop, so the running
workflow's disabled Remove ("Stop the workflow first") stays unit-tested.

| # | What | Pinned by |
|---|---|---|
| DX1 | One Discard takes back an edit of every kind (workflows, steps, caches, wires, entries, cache lines, conditions, payloads, creates, deletes, orphans); writes nothing; Ctrl+Z / Ctrl+Y; a reload starts clean | 33 · 1 |
| DX2 | Schemas mode: Discard puts back moved wired, held and orphan schema cards, a processor card and a deleted orphan | 33 · 2 |
| RM1 | Remove beside Delete on a wire, entry arrow, cache line, cache, step and stopped workflow: the question, Cancel writes nothing, Remove deletes it in BaseAPI (what goes with it too), no ghost, no undo; a separate unsaved rename stays `Push · 1` and then pushes (the restamp) | 34 · 1 |
| RM2 | Two picks: the bar asks once and removes both; a step never pushed has Copy · Delete only; a ghost is Restore · Dismiss | 34 · 2 |
| RM3 | Schemas mode: an orphan card has Delete · Remove; Remove deletes the schema | 34 · 3 |
| RM4 | Layers and Show ▾ close on a press on the board, the Inspector or the Output | 34 · 4 |

### Last run, 2026-12-17

Headed: 34, 33, ghosts, delete, select, 13-schemas — 30/30; teardown clean.

## The accent follows the environment, 2026-12-17

Mock: https://claude.ai/artifact/JDHkxyDwDu77xWSRzw6He5 (approved). `/env/config` is faked per test (dev, prod, none), in both
themes. Each combination checks the real items of every pane, and saves a screenshot next to its result.

| # | What | Pinned by |
|---|---|---|
| EA1 | Page tint and DEV / PROD tag (stronger dark tints); the o in Acto | 35 · each |
| EA2 | Show ▾ and Layers ▾ checkboxes and links; Show ▾ tinted while something is hidden | 35 · each |
| EA3 | Toolbox Workflow icon; picked step; pick badges; selection bar and pill (dark words on the bright dark accents); first workflow's hue | 35 · each |
| EA4 | Inspector sub-tab, link, field focus ring; Push (solid accent); the Changes list's changed row | 35 · each |
| EA5 | Chat bubble (solid accent, white words) and input focus ring (probed: no chat model on the e2e stack); splitter hover | 35 · each |

`rules.spec.ts`'s rule-2 test followed the 12-13 change (6c5548a8): a picked workflow off the step's stream stays picked with
no tab instead of turning the selection into the list.

### Last run, 2026-12-17

35 (6) headed and headless; rules, select, tabs, shell, 8-board-look, 25 headed: all pass.

## Remove with many picks, 2026-12-20

With 12 picks the selection bar's Remove question named every pick on one unwrapped line: the bar was 2246 px wide (left
-388 px) and Remove · Cancel sat ~500 px past the board's right edge. The question now names the first 3 picks and counts the
rest ("and 9 more"; the Inspector lists them all) and wraps at 420 px; the Output's "Removed …" line still names every one.
Other selection-built messages were checked and already fit: the lone toolbar's question wraps at 340 px, chat questions count
by kind and wrap in the pane, Output lines wrap.

| # | What | Pinned by |
|---|---|---|
| RM5 | 12 picks at 1600 px and at 1100 px: the question names 3 and counts 9, wraps; the bar, Remove and Cancel are inside the board; Cancel keeps all; Remove removes all 12 | 37 · both |

### Last run, 2026-12-20

37 (2) pass; 34: 3 of 4 pass. 34 · 1 fails with or without this fix (pre-existing): its cache-line pick lands on the line to e2e-rm-cache-3, not e2e-rm-cache. Teardown clean.

## Connection points, 2026-12-24

A step or cache card has one point per side (p0 right, p1 bottom, p2 left, p3 top); the workflow is a circle with twelve
points (p0 at 3 o'clock, clockwise). A line runs from the point it was drawn from to the point it was dropped on; BaseAPI
stores both (`from_point`/`to_point` on step_next_steps, workflow_entry_steps, workflow_caches; migrations
20261224120000_AddLinePoints, 20261224130000_DropRotation). Rotate is gone, so `39-rotate.spec.ts` is removed.

| # | What | Pinned by |
|---|---|---|
| CP1 | Wire A p1 → B p3, entry circle p9 → A p2, cache line circle p6 → cache p0: Postgres holds (1,3), (9,2), (6,0); a reload draws each end on its point, nothing to push | 41 |
| CP2 | Hover glow and the selected look (.sel, accent stroke, 3.6) on a wire, an entry arrow and a cache line, and on each one's ghost after Delete | 41 |
| CP3 | A step's point dropped on the circle adds nothing | 41 |

8 · published diagram re-pinned: the Kibana picture now has one circle (the workflow) and its lines have no
heads (12-24 late: a point's role mark, `mark-in`/`mark-out`, shows direction). `e2e/helpers.ts` drawWire/drawEntry/drawCacheLink grab
p0 / circle p0 / circle p6 (the old `source`/`tip`/`back` handles are gone).

### Last run, 2026-12-24

41 pass headed; 8 (4), 16 (5 + 1 chat skipped), 17 (6 + 1 chat skipped), 38 (2), 40 (2) pass headed. Teardown clean.
(Before the bend removal: 16 and 40 are gone since, 17 keeps one test, 38 · 1 picks instead of bending.)

## Coverage, 2026-12-17 → 12-24

Plan: `docs/superpowers/plans/2026-12-25-acto-cleanup-and-regression-since-12-17.md`. Every positive check that reads ES or
geometry has a reader that can say no beside it (51 · N0–N4); an empty ES window fails as "no evidence". Shared helpers:
`e2e/complex.ts` (3 workflows, 9 steps, every condition, a cache, every side; the condition oracle `accepts()`, `expectEvidence`,
`expectToFail`). Evidence: `test-results/regression-{49..52}-evidence.json`.

| # | Change | Pinned before | New pin |
|---|---|---|---|
| C1 | Sticky metrics; narrower top-bar buttons | 30–32 | 50 · S (vs Prometheus during a real run), 52 · C (7 px) |
| C2 | Accent per `ACTO_ENV`, dark green and pink | 35 (faked) | 52 · B (the pod's own /env/config, light and dark; faked prod reads pink) |
| C3 | Remove beside Delete; many-pick question | 34, 37 | 50 · R (Remove after a real run, no dispatch over 3 periods) |
| C4 | Memory "growing" only if full within 24 h | unit | 50 · M (vs Prometheus) |
| C5 | Wire grab band 14 screen px; toolbox Steps reorder | 38 | 49 · A (zoom 0.5 and 2: 5 px off picks, 10 px off does not) |
| C6 | Rotate gone | 41 | 49 · B (no toolbar button, chat tool or stored field) |
| C7 | Bends gone, automatic curves | 41, 44 | 49 · B (dragging a line's middle changes nothing) |
| C8 | Line points on the model, API, Kibana picture, chat `set_line_points` | 41, 44, 47 | 50 · G (Push, Start, run, reload; the stored SVG), 49 · D (chat) |
| C9 | One point per side, 12 on the circle | 41, 42, 47 | 50 (built with the mouse on every side) |
| C10 | Point roles | 43 | 51 · F2 + F3 |
| C11 | Header grab moves the card | 44 | 49 · C (every side) |
| C12 | Lines on top, never take a card's hover or press | 45 | 50 (dense running graph) |
| C13 | One hover glow; picked line keeps its colour, neutral halo | 45 | 50 · L |
| C14 | Drawing cursor says whether the drop is taken | 46 | 51 · F2 |
| C15 | Turbo look: gradient frame, heart badge, green running ring | 8, 47 | 50 · L (green only while live, per ES), 51 · F4, 52 · D |
| C16 | Points 5 px hollow rings on the edge | 47, 48 | 50 (after a run and a reload), 52 · D (deployed, real board) |
| C17 | Cycles refused at Start | live/cycle-refused | 51 · F1 (ES shows nothing ran) |
| C18 | The cleanup (e805f136) | — | the whole suite stays green |
| C19 | 120 px workflow circle, name + state inside and centred, long name cut at 84 px, points on the ring (3afcf26c) | 53 · U1–U5 | — |
| C20 | Dashed spinner while running: green on dev, pink on prod, still under reduced motion | 53 · U6 | — |
| C21 | Picked step, cache, workflow: blue 2 px outline + soft halo on dev and prod, light and dark (a8d632f2) | 53 · U7, 35 | — |
| C22 | Toolbar, selection bar and pick numbers (cards, workflow, wires) blue on dev and prod (a8d632f2, f92fb734) | 53 · U8–U9, 35 | — |

52 is read-only against the deployed pod (`ACTO_DEPLOYED`, default `http://localhost:18083`): A builds this source with vite
and requires the pod's `index-*.js` to be that build (redeploy if not).

### Last run, 2026-12-25 (evening)

Non-live batch plus board, motion and operate, headed: **131 passed, 0 failed, 50 skipped (live)** (9.9 m). New 53 (5 tests: the
circle in dev light, then U6–U9 in dev/prod × light/dark). Realigned: 45 and 47 (W3 dropped at y 510: the 120 px circle's right
point sat in the board's bottom auto-pan band), board.spec (a scheduled entry arrow, since unscheduled ones are drawn broken),
41 (picked lines 2.8 px, a step wire its width + .3), 42 (a wire starts at its point's rim), 52 · D (React Flow thin border, no
gradient frame; points checked by on-screen size, 6 px step points). Teardown: e2e- rows left 0; real rows changed beyond location 0.

### Earlier run, 2026-12-25

Non-live batch, headed (`npx playwright test --headed e2e/regression`): 106 passed, 50 skipped (live), 8 failed: 10 · 1,
28 · key label, 35 (6). The specs were behind the 12-24 circle and turbo look (a circle held at top+14 px grabbed its 12 o'clock
point; the toolbox W icon became the circle; a picked card's halo is neutral); fixed in 7fbd983e, then 10, 28, 35, key-label
and overlap rerun headed: 26 passed. Live batch, headed (`ACTO_E2E_LIVE=1`, 50, 51, 52, live/cycle-refused): 15 passed (7.4 m).
Teardown each time: e2e- rows left 0; real rows changed beyond location 0.

## Whole suite, 2026-12-26

Every spec in `e2e/` run headed, live ones included, on `234cb109` (the deployed pod is that build: 52 · A). New **61** pins what
only unit tests did: Copy's ✓ for 2 s, the broken wire into a Never step, names (centred, Inter Tight, readable in dark), the zoomed-out
card at 100/50/31/28 %, a line toolbar's tip and its lift over the drag dot, cache dots in the published diagram.

Specs that were behind the app, aligned: box-select (picked blue), chat-skills ("push failed"; problems named by id), handles (one dot
inside the frame is the card's), shell (toolbox cards are white in both themes), 49 · D and `complex.ts` (lines stop at the rim), 50 (step
points 6 screen px; dispatches filtered in Elasticsearch, as one read holds 5000), live/practical (merge wording), live/run (no cron: nothing
moves). `chatTurn.ts` sends a message once more when the model service sends nothing for 60 s, and notes it on the test.

Two defects found and fixed:

- **Grab zone when zoomed out** (handles, zoom 0.5; 61 · G8): a step's points grew on the board as it zoomed out, but their 24 px grab zone
  did not: sideways it reached 3.5 screen px at 30 %, where the point itself is 3.2. It now grows by the same factor as the point.
- **Chat `list_caches`** read BaseAPI only, so a cache not pushed yet was missing and the model made it again. It now lists the board's too,
  with `saved` and `on_board` (unit test; chat-skills 12).

## Whole suite, 2026-12-30

Every line comes off at both ends (60 has three tests for the start; 61 · G6 checks the toolbar against both dots). Headed and live:
324 passed, 11 skipped (15, 22 · 5, 23 · 3, 24 · 5, 27: special setup), 2 failed: 52 · A (the build was not deployed yet) and
chat-interrupt, whose test counted the model request before it went out (it now waits for it). Metrics (30-32, real traffic): 11 passed.
