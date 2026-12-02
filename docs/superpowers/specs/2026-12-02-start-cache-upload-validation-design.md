# Start validates the cache upload — design

Date: 2026-12-02 · Branch: feature/acto · Status: draft for approval

## Intent

Starting a workflow must only succeed when everything it needs is really in place, and the caches it is bound to are
part of that. Today `POST /orchestration/start` validates the graph, queues `StartOrchestration` and answers 202; the
caches are written to L2 later by `StartOrchestrationHandler`, and nothing checks that they arrived. A Redis refusal
(dev Redis: 144 MB, `noeviction`) parks the message and the caller, already told 202, never learns; a deleted cache is
skipped with a warning and the workflow goes live without it.

The rule the user set: **there is no point starting (or restarting) if anything before it failed.** The start message is
sent only after every check, including the cache upload, has passed.

## Goals

- A start answers 422 when a bound cache does not exist, or when any bound cache did not fully reach L2.
- No `StartOrchestration` message is sent unless all caches were uploaded and verified.
- Failures use the existing 422 problem-details envelope (`errors: { gate, offending }`) and Acto renders them as red
  Output lines like every other gate.
- A workflow's L2 caches are never written by a start while that workflow is running.

## Non-goals

- No memory pre-check (estimating cache bytes against Redis free memory) — the user ruled it out.
- No change to the BaseApi-memory issue of big caches (I4 in the cache-items-append design): the whole cache is still
  read into BaseApi memory, now in the request instead of the handler.
- The Validate dry run does not check the upload (it writes nothing); only Start reports `cacheUpload`.
- **A processor config's cache root is the operator's responsibility (user, 2026-12-02).** Start does not check that a
  root a step payload names (e.g. SK Normalizer's `cacheRoot`) belongs to a cache bound to the workflow; a wrong root
  still fails at the first lookup, as documented in `SKNormalizerConfig`. The system's responsibility is uploading
  every bound cache to L2. Several caches per workflow (e.g. a future SK Normalizer with two whitelists) are already
  supported by the L2 keys (`roots` list, one key space per root) and by this design (every bound cache is uploaded
  and verified); the processor-side change for two whitelists is separate work.

## Anti-goals

- A workflow going live, or staying live, on half-written caches.
- A 202 for a start whose caches did not arrive.

## Decisions (made with the user, 2026-12-02)

1. **The request uploads the caches, then sends the start.** Order in `OrchestrationService.StartAsync`:
   1. existing checks, unchanged order: existence, deleting, entry step, cycle, schema edge, payload, processor liveness;
   2. **new `workflowRunning` check**: a live workflow (`skp:live` member) is refused — *stop it first*. Reuses
      `OrchestrationValidationException.WorkflowRunning` (today's message mentions deletion; it gets a verb parameter
      like `WorkflowDeleting(workflowId, verb)` so the start says "cannot be started while running").
   3. **new `missingCache` check**: every cache id the workflow binds must have a row. Today `ToDefinition` skips a
      missing one silently; now it is a 422 listing all missing ids.
   4. **upload + verify** all bound caches to L2 (see below); any failure → 422 `cacheUpload`, nothing sent;
   5. only then send `StartOrchestration`; answer **202 Accepted** as today.
2. **Refuse Start while live.** Applying a change to a running workflow becomes Stop → Start. This is what keeps a
   failed upload from damaging a running workflow's caches (its running copy reads the same keys).
3. **Timeout 30 s** for the upload (1M-item chain cache went live in 4.3 s on dev, 2026-11-27). On timeout the upload is
   cancelled, nothing is sent, and the answer is 422 `cacheUpload` with reason `timed out`. Leftover partial keys of a
   non-live workflow are harmless: the next start overwrites and aligns them.
4. **Redis unreachable** during the upload → 500 with `ex.Data["redisOp"] = "CacheUpload"`, as the liveness gate tags
   `ProcessorLiveness`.
5. **No memory pre-check.**

## Failure responses

Same envelope as every orchestration gate (status, title, detail, `errors: { gate, offending }`, correlation id and
instance added by the customizer). Offending payloads carry ids, counts and fixed reason strings only — never raw Redis
text.

`missingCache`:

```json
{
  "title": "Workflow is bound to a missing cache",
  "status": 422,
  "detail": "Workflow 'a3f0…' is bound to 1 cache that does not exist: '7c1e…'.",
  "errors": { "gate": "missingCache", "offending": { "workflowId": "a3f0…", "cacheIds": ["7c1e…"] } }
}
```

`cacheUpload` (only the failed caches are listed; `detail` says how many of how many):

```json
{
  "title": "Caches were not uploaded to L2",
  "status": 422,
  "detail": "2 of 3 caches of workflow 'a3f0…' were not uploaded to L2: 'blocked-ips', 'geo-map'.",
  "errors": {
    "gate": "cacheUpload",
    "offending": {
      "workflowId": "a3f0…",
      "caches": [
        { "cacheId": "7c1e…", "root": "blocked-ips", "expected": 50000, "written": 41200,
          "reason": "Redis refused the write: out of memory" },
        { "cacheId": "9d42…", "root": "geo-map", "expected": 1200, "written": 0,
          "reason": "Redis refused the write: out of memory" }
      ]
    }
  }
}
```

`reason` is one of: `Redis refused the write: out of memory`, `Redis refused the write` (any other server error),
`count mismatch`, `timed out`. `expected` = database row count; `written` = key count read back from L2.

`workflowRunning` (start): existing gate and shape, `offending: { workflowId }`.

## The upload and its check

- Moves the cache half of `L2ProjectionWriter.WriteAsync` (cache leftovers delete, `roots` field, root markers, key
  sets, entries) into a method the request calls; the handler keeps the store, names and removed-steps half.
- Verify per cache after the batch: the root marker exists, and `SCARD` of the key set equals the database row count.
  A command fault in the batch marks the caches it belongs to as failed (a failure is attributed to the cache whose
  commands faulted; caches after an OOM point fail too and are all listed).
- Blank roots cannot occur (cache validator refuses them; roots are unique across the table) — the writer's silent
  blank-root drop stays as a guard.

## The item-edit gap

`RefreshCache` / `RefreshCacheItems` reach only **live** workflows. With the upload in the request, an item edit made
between the upload reading the rows and the handler adding the workflow to the live set would reach nobody, and the
workflow would run on the old items.

Closed by a version check (builder's choice of version — e.g. Postgres `xmin` of the cache row, if item edits bump it,
or a max/timestamp over `cache_items`): the start message carries, per uploaded cache, the version read **before** the
rows were read. The handler re-reads each version and runs `WriteCacheAsync` for any cache whose version changed
**before** it adds the workflow to the live set (Claude's call, from the builder check): the control queue is consumed
serially, so an edit committed after the compare still queues a refresh that runs after the live add — and a catch-up
write that fails then throws with the workflow **not** live (parked or requeued by the existing classifier), instead of
leaving it live on half-written caches.

## Concurrent starts (Claude's call, from the builder check)

`workflowRunning` reads `skp:live`, which a start joins only when its handler runs, so two starts of one workflow (a
double click, chat and user together) could both pass and interleave their uploads. Closed by a **start marker**:
`SET skp:wf:{id}:starting NX` with a TTL (e.g. 5 min) taken right after the running check; a start that cannot take it
gets 422 `workflowRunning` ("is being started"). The request deletes the marker on any failure; the handler deletes it
after the live add (the TTL covers a crash). The running check therefore refuses both live and starting workflows.

## Handler changes

- `StartOrchestrationHandler` no longer reads cache rows or writes caches. It keeps: deleting guard, store/names write,
  live-set add, then the version compare above, then the `OrchestrationStarted` announcement.
- **Rolling deploy (Claude's call, from the builder check).** `k8s/30-baseapi-service.yaml` is a RollingUpdate, so an
  old pod can consume a new start message. New messages therefore **still carry `CacheRefs`**: an old pod rewrites the
  caches itself (as today) instead of writing an empty `roots` field and deleting the upload. The new handler ignores
  `CacheRefs` when the message carries versions, and handles an old message (refs, no versions) the old way. Both
  fallbacks are removed in a later release.

## Acto

- `problemLines.ts`: two new cases.
  - `missingCache`: reason `it is bound to cache [id …], which BaseAPI does not have`; fix `unbind that cache from the
    workflow; push, then start the workflow again`.
  - `cacheUpload`: **one line per failed cache**: reason `cache <name> [id …] did not upload to L2: 41200 of 50000
    items written; Redis refused the write: out of memory`; fix depends on reason (out of memory → `free Redis memory
    or shrink the cache, then start the workflow again`, by user; timed out / mismatch → `start the workflow again`).
- `workflowRunning` on start already renders (`it is running · stop it first, then try again`).
- **Stop → Start is two presses (user, 2026-12-02).** No Restart action. The user presses Stop, waits for the board
  to show the workflow stopped, then presses Start.
- **Spinner on Start and Stop (user, 2026-12-02)**, because a start now includes the cache upload (up to 30 s) and a
  stop is only real once its handler has run:
  - on the triangle toolbar's run button and on the selection bar's Start/Stop;
  - from the press until the board confirms the new state through the live event (`running` / `stopped`), or until
    a refusal or failure (its red lines in Output as now);
  - the button is disabled while it spins (also stops a double-click start);
  - never confirmed → after `RUN_TIMEOUT_MS` (30 s, counted from the request's answer, so the upload is not counted
    against it) the spinner stops and the existing "not confirmed" line is written.

  ```
  ▶ Start  →  ◌ Starting… (disabled)  →  ■ Stop
  ■ Stop   →  ◌ Stopping… (disabled)  →  ▶ Start
  ```
- **Rendering a refused Start (Claude's call, from the builder check).** Today `operate/runWorkflow.ts` prints the
  422's `detail`, then calls Validate and renders Validate's problems and count. Validate cannot report `cacheUpload`
  or `workflowRunning`, so: Validate gains `missingCache` (a database check, it fits the dry run); and when a Start 422's
  gate is `cacheUpload` or `workflowRunning`, `runWorkflow` (and the chat start tool) render the Start's own
  `errors.offending` through `problemParts` — one line per failed cache — and add them to the problem count instead of
  letting Validate's count reset it to 0.

## Chat (user asked 2026-12-02: "align the chat with the new ability"; wording is Claude's call)

- **System prompt (`chat/prompt.ts`).** What Start checks now includes: every bound cache exists and is uploaded to L2
  (a refused Start sends nothing). Start refuses a workflow that runs or is being started. Applying a change to a
  running workflow is `stop`, wait until its result says Stopped, then `start`: two calls, each asked with buttons,
  never one "restart". `check_workflow` lists every problem except `cacheUpload` and `workflowRunning`, which only a
  Start reports: for those, quote the Start's own lines and do not call `check_workflow` to look for them. A
  `cacheUpload` out-of-memory fix is the user's (free Redis memory or shrink the cache): say so and do not shrink a
  cache or unlink it unasked.
- **`start` / `stop` tool descriptions** say the same in one line each (start: uploads the workflow's caches first, can
  take up to 30 s, refused while it runs: stop it first).
- **`check_workflow` description** adds missing caches and says it cannot check the cache upload or whether it runs.
- **The tool waits for the board, like the spinner.** `start` / `stop` answer once the press is confirmed (Running /
  Stopped) or the not-confirmed timeout passes, instead of "accepted; not confirmed yet": the result says
  `started: Running` / `stopped: Stopped`, or `not confirmed after 30 s: read list_workflows`.

## Other callers

- `tools/analyst-fire-once.sh` PUTs a workflow then starts it — if it is live it now gets 422 `workflowRunning`; add a
  stop, then wait until the workflow has left `skp:live` (`GET /orchestration/live`), then start.
- `tools/dev-up-after-restart.ps1` already skips live workflows; `tools/copy-object-chain.py` starts a new workflow.
- Acto e2e specs that restart a live workflow must stop first and wait for "stopped".

## Tests (builder decides the split)

- Gate order and each new gate: live workflow refused; missing cache listed; all-good start sends exactly one message.
- Upload failure (simulated server error / OOM) → 422 listing every failed cache, **no message sent**.
- Count mismatch → 422; timeout → 422 `timed out`, no message sent.
- Redis connection failure → 500 tagged `CacheUpload`.
- Item edit between upload and live add is applied by the handler's version compare.
- Acto `problemLines` cases for `missingCache` and `cacheUpload` (one line per cache).
- Acto spinner: shown from press to live confirmation, button disabled meanwhile, cleared on refusal/failure and on
  the not-confirmed timeout.

## Approaches considered

- **A. Request uploads caches, then sends the start (chosen).** Every failure is known while the request is open; no
  start or restart happens after a failure. Costs: the cache half of the writer moves into the request; the item-edit
  gap needs the version check; restart-while-live is refused.
- **B. Request queues the start and waits for the handler's result.** Keeps one writer, but the start would already be
  sent when the upload fails — against the rule that nothing starts after a failure — and a timeout could only answer
  "still in progress".
- **C. Handler verifies and reports asynchronously** (live-hub event only). Never a 422; the caller is told 202 for a
  start that may fail.

## Left to the builder

- Exact version source for the item-edit check.
- How to attribute batch command faults to caches.
- Where the 30 s lives (constant vs option).
- Test layout.
