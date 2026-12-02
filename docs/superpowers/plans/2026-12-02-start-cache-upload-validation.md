# Start Validates the Cache Upload — Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** `POST /orchestration/start` uploads every bound cache to L2 and verifies it before sending `StartOrchestration`; any failure is a 422 and nothing is sent. Start is refused while the workflow is live or being started. Acto renders the new refusals and shows a spinner on Start/Stop.

**Architecture:** The cache half of `L2ProjectionWriter.WriteAsync` becomes `WriteCachesAsync`, called from the request through a new `StartCacheUploader` that reads each cache's `xmin` version, writes, reads back and throws `OrchestrationValidationException.CacheUpload` on failure. The start message carries each cache's version in `CacheRefL1.Version`; the handler writes only the definition, re-writes any cache whose version changed **before** adding the workflow to the live set, and clears a `skp:starting:{id}` marker that the request took. Old messages (refs without versions) keep the old path.

**Tech Stack:** .NET 8, EF Core (Postgres), StackExchange.Redis, xUnit v3 + NSubstitute (MTP runner); Acto: React + TypeScript, vitest, Playwright.

**Spec:** `docs/superpowers/specs/2026-12-02-start-cache-upload-validation-design.md` (commit `12d04a0c`). Read it before any task.

## Global Constraints

- Gate names, exact: `missingCache`, `cacheUpload`, `workflowRunning`. 422 envelope unchanged: `errors: { gate, offending }`.
- `cacheUpload` reasons, exact strings: `Redis refused the write: out of memory`, `Redis refused the write`, `count mismatch`, `timed out`. Never raw Redis text in a response.
- Upload timeout: **30 s**. Starting-marker TTL: **5 min**. Starting-marker key: `skp:starting:{workflowId:D}`.
- Redis unreachable during the upload → 500 with `ex.Data["redisOp"] = "CacheUpload"`.
- Start answers **202 Accepted** on success, as today.
- Every new 422 raised in `StartAsync` is tagged `ex.Data["workflowId"] = workflowId` (refusal-log rule, see the comment in `OrchestrationService.StartAsync`).
- `Messaging.Contracts` is consumed as pinned NuGet 1.0.0: after changing it, repack in place (`dotnet pack src/Messaging.Contracts -c Release`, delete `~/.nuget/packages/messaging.contracts/1.0.0`, `dotnet restore SK_P.sln --force-evaluate`) and commit the rewritten `packages.lock.json` files.
- BaseApi tests run with MTP: build, then `dotnet src/tests/BaseApi.Tests/bin/Debug/net8.0/BaseApi.Tests.dll --filter-class "<Namespace.Class>"`. If Windows App Control blocks a DLL (0x800711C7), run in `mcr.microsoft.com/dotnet/sdk:8.0-bookworm-slim` as in the dev-machine notes. Postgres-backed suites need `SKP_TEST_PG` (container `skp-test-pg`, port 15432).
- Acto unit tests: `cd src/Acto && npx vitest run <file>`.
- Commit messages end with `Co-Authored-By: Claude Opus 5.5 <noreply@anthropic.com>`. Work on `feature/acto` in the main checkout, around the user's uncommitted files (never `git add -A`).

## Review Focus

1. **A cache with zero items** — passes: root marker present, expected 0, written 0 (no key set exists, `SCARD` = 0). Test in Task 4.
2. **A workflow with no caches** — upload is a no-op that still aligns leftovers (an unbound root from the previous start is deleted, `roots` becomes `[]`), and the start is sent. Tests in Tasks 3 and 4.
3. **A refusal after the marker was taken** (`missingCache`, `cacheUpload`, a Redis fault, a send fault) releases the marker, so an immediate retry is not refused as "being started". Test in Task 5.
4. **Expected count = keys the writer puts in the set** — the writer drops empty keys from the set (`QueueKeySet`), so `expected` counts distinct non-empty item keys; a row with an empty key must not cause a permanent `count mismatch`. Test in Task 4.
5. **A start handler that throws or returns early** (deleting guard, catch-up write fault) still deletes the starting marker. Test in Task 6.

---

### Task 1: Contract — `CacheRefL1.Version`

**Files:**
- Modify: `src/Messaging.Contracts/WorkflowL1.cs:56` (record + its doc comment)
- Modify: every `packages.lock.json` the repack rewrites
- Test: `src/tests/BaseApi.Tests/Orchestration/StartCarriesCacheRefsTests.cs` (add one test)

**Interfaces:**
- Produces: `public sealed record CacheRefL1(Guid CacheId, string Root, uint? Version = null);` — `Version` is the cache row's Postgres `xmin` read before the request read its items; null on a message from before this change.

- [ ] **Step 1: Write the failing test** `AStartMessageWithoutVersionsStillDeserializes`: deserialize `{"workflow":{"workflowId":"…","entryStepIds":[],"steps":[],"caches":[],"cacheRefs":[{"cacheId":"…","root":"r"}]}}` with `MessagingJson.Options`; assert `Workflow.CacheRefs[0].Version is null`. And `AVersionRoundTrips`: serialize a `CacheRefL1(id, "r", 42u)` and deserialize; assert `Version == 42u`.
- [ ] **Step 2: Run** `--filter-class "BaseApi.Tests.Orchestration.StartCarriesCacheRefsTests"` — expect compile failure (no `Version`).
- [ ] **Step 3: Add `Version`** to `CacheRefL1`; doc: "the cache row's `xmin` when the request read its items; the handler re-writes the cache when the row's `xmin` differs. Null on an older message, which the handler treats the old way."
- [ ] **Step 4: Repack** `Messaging.Contracts` (Global Constraints) and rebuild `SK_P.sln`. Expected: build succeeds, only `packages.lock.json` hash lines changed besides the record.
- [ ] **Step 5: Run the test class** — expect PASS.
- [ ] **Step 6: Commit** `feat(contracts): a cache ref carries its row version` (record, test, lock files).

---

### Task 2: Gates — `missingCache`, `cacheUpload`, start-side `workflowRunning`, starting marker

**Files:**
- Modify: `src/BaseApi.Service/Features/Orchestration/OrchestrationValidationException.cs`
- Create: `src/BaseApi.Service/Features/Orchestration/Validation/MissingCacheValidator.cs`
- Modify: `src/BaseApi.Service/Features/Orchestration/WorkflowValidator.cs:79-84` (collect `missingCache` after payloads)
- Modify: `src/BaseApi.Service/Features/Workflow/Delete/WorkflowRunGuard.cs` (interface + Redis impl)
- Modify: `src/BaseApi.Service/Features/Orchestration/OrchestrationServiceCollectionExtensions.cs` (register validator)
- Test: `src/tests/BaseApi.Tests/Orchestration/StartGatesTests.cs` (create), `src/tests/BaseApi.Tests/Orchestration/GateCollectionTests.cs` (add one)

**Interfaces:**
- Produces, on `OrchestrationValidationException`:
  - `static MissingCache(Guid workflowId, IReadOnlyList<Guid> cacheIds)` → gate `missingCache`, title `Workflow is bound to a missing cache`, detail `Workflow '{id}' is bound to {n} cache(s) that do not exist: '{id1}', '{id2}'.`, offending `MissingCacheOffending(Guid workflowId, IReadOnlyList<Guid> cacheIds)`.
  - `static CacheUpload(Guid workflowId, int total, IReadOnlyList<CacheUploadFailure> caches)` → gate `cacheUpload`, title `Caches were not uploaded to L2`, detail `{caches.Count} of {total} caches of workflow '{id}' were not uploaded to L2: '{root1}', '{root2}'.`, offending `CacheUploadOffending(Guid workflowId, IReadOnlyList<CacheUploadFailure> caches)`.
  - `public sealed record CacheUploadFailure(Guid cacheId, string root, long expected, long written, string reason);` plus `public static class CacheUploadReasons { OutOfMemory = "Redis refused the write: out of memory"; Refused = "Redis refused the write"; CountMismatch = "count mismatch"; TimedOut = "timed out"; }`
  - `static WorkflowRunningOnStart(Guid workflowId, bool starting)` → gate `workflowRunning`, title `Workflow is running`, detail `Workflow '{id}' is running: stop it first, then start it again.` or (starting) `Workflow '{id}' is being started already.`, offending `WorkflowOffending(workflowId)`.
  - Update the `Gate` doc comment's list.
- Produces: `internal sealed class MissingCacheValidator { void Validate(WorkflowGraphSnapshot s, Guid workflowId); IEnumerable<OrchestrationValidationException> Collect(WorkflowGraphSnapshot s, Guid workflowId); }` — missing = `s.Workflows[workflowId].CacheIds` not in `s.Caches`; one exception listing all of them, none when all present.
- Produces on `IWorkflowRunGuard`: `Task<bool> TryBeginStartAsync(Guid workflowId, CancellationToken ct)` (`SET skp:starting:{id} 1 NX EX 300`, true when taken) and `Task EndStartAsync(Guid workflowId, CancellationToken ct)` (`DEL`). `RedisWorkflowRunGuard.Starting(Guid)` key helper and `StartingTtl = TimeSpan.FromMinutes(5)` beside `Deleting`.

- [ ] **Step 1: Write failing tests** in `StartGatesTests`:
  - `MissingCacheListsEveryMissingId`: snapshot workflow binds `[c1, c2, c3]`, `Caches` holds only `c2` → `Collect` yields one exception, `Gate == "missingCache"`, offending `cacheIds == [c1, c3]`, detail contains both ids.
  - `MissingCacheIsSilentWhenAllExist` and `…WhenNoneBound` (`CacheIds` null).
  - `CacheUploadDetailCountsFailedOfTotal`: `CacheUpload(w, 3, [f("blocked-ips"), f("geo-map")])` → detail `2 of 3 caches of workflow '{w}' were not uploaded to L2: 'blocked-ips', 'geo-map'.`
  - `StartingMarkerIsTakenOnceAndReleased` (over `InMemoryL2`): first `TryBeginStartAsync` true, second false, TTL of `skp:starting:{id}` is 5 min, after `EndStartAsync` a third is true.
  - In `GateCollectionTests`: `ValidateReportsMissingCache` — `WorkflowValidator` problems include gate `missingCache` (follow that file's existing harness).
- [ ] **Step 2: Run** both classes — expect compile failures.
- [ ] **Step 3: Implement** the factories, records, validator, guard methods; register `MissingCacheValidator` scoped; inject it into `WorkflowValidator` and add `found.AddRange(_missingCaches.Collect(loaded, workflowId))` after payloads.
- [ ] **Step 4: Run** — expect PASS. Also run `--filter-class "BaseApi.Tests.DependencyInjection.RefusalLoggingTests"` — expect PASS.
- [ ] **Step 5: Commit** `feat(baseapi): missingCache and cacheUpload gates, start marker`.

---

### Task 3: Writer split — `WriteCachesAsync` / `WriteDefinitionAsync`

**Files:**
- Modify: `src/BaseApi.Service/Features/Orchestration/Projection/L2ProjectionWriter.cs`
- Modify: `src/tests/BaseApi.Tests/Support/InMemoryL2.cs` (+ `InMemoryL2Tests.cs`)
- Test: `src/tests/BaseApi.Tests/Projection/L2WriterSplitTests.cs` (create)

**Interfaces:**
- Produces on `L2ProjectionWriter`:
  - `Task<IReadOnlyDictionary<string, Exception?>> WriteCachesAsync(Guid workflowId, IReadOnlyList<CacheL1> caches, CancellationToken ct)` — exactly the cache part of today's `WriteAsync`: dedupe/blank-drop roots, `FindOwnLeftoversAsync` delete **first**, `roots` field, root marker, key set, entries, one batch. Returns, per root, `null` when every command of that root succeeded or the first `RedisServerException` of that root's commands. A shared fault (the leftovers `DEL` or the `roots` `HSET`) is assigned to every root. `RedisConnectionException`/`RedisTimeoutException`/`OperationCanceledException` propagate.
  - `Task WriteDefinitionAsync(WorkflowL1 workflow, CancellationToken ct)` — `store` field + names + `FindRemovedStepsAsync` deletes; never touches `roots` or any cache key.
  - `Task<(bool RootPresent, long Keys)> ReadCacheStateAsync(Guid workflowId, string root)` — `EXISTS` root key, `SCARD` key set.
  - `WriteAsync` stays (old-message path) and becomes `WriteCachesAsync` (throwing the first fault) + `WriteDefinitionAsync`, with its existing tests unchanged.
- Produces on `InMemoryL2`: `SetLengthAsync` wired; `void FailWrites(Func<string, bool> keyMatches, Exception ex)` — every later `StringSetAsync`/`SetAddAsync`/`HashSetAsync` on a matching key returns a faulted task with `ex` and stores nothing.

- [ ] **Step 1: Write failing tests** in `L2WriterSplitTests`:
  - `WriteCachesAsyncWritesOnlyCaches`: no `store` field and no name hash appear; root marker `[]`, set and entries present; result all null.
  - `WriteDefinitionAsyncLeavesCachesAlone`: seed caches, call it → every cache key unchanged, `roots` unchanged, `store` written.
  - `NoCachesStillDeletesAnUnboundRoot` (Review Focus 2): previous `roots ["old"]` with entries → `WriteCachesAsync(w, [])` deletes them and sets `roots` to `[]`.
  - `AServerFaultIsReportedForItsRootOnly`: `FailWrites(k => k.Contains(":cache:b"), new RedisServerException("OOM command not allowed"))`, caches `a`, `b` → result `a: null`, `b: RedisServerException`.
  - `AConnectionFaultPropagates`: `FailWrites(_ => true, new RedisConnectionException(ConnectionFailureType.SocketFailure, "x"))` → throws.
  - `WriteAsyncStillWritesBoth` — existing behaviour, one assertion on a cache key and the store.
  - In `InMemoryL2Tests`: `SetLengthCountsMembers`, `FailWritesFaultsMatchingKeysOnly`.
- [ ] **Step 2: Run** `--filter-class "BaseApi.Tests.Projection.L2WriterSplitTests"` — expect FAIL.
- [ ] **Step 3: Implement.** Group the batch tasks per root (`Dictionary<string, List<Task>>`) and await them with `Task.WhenAll` inside a try per root after `batch.Execute()`.
- [ ] **Step 4: Run** the new class plus `StartDrivenProjectionTests`, `StartStopIdempotencyTests`, `StartCarriesCacheRefsTests` — expect PASS.
- [ ] **Step 5: Commit** `refactor(baseapi): writer splits cache and definition writes`.

---

### Task 4: `StartCacheUploader`

**Files:**
- Create: `src/BaseApi.Service/Features/Orchestration/Projection/StartCacheUploader.cs`
- Modify: `OrchestrationServiceCollectionExtensions.cs` (register scoped + `StartCacheUploadOptions` singleton)
- Test: `src/tests/BaseApi.Tests/Orchestration/StartCacheUploaderTests.cs` (create, `[Collection("Postgres")]`, harness like `StartCarriesCacheRefsTests`)

**Interfaces:**
- Consumes: `L2ProjectionWriter.WriteCachesAsync`, `ReadCacheStateAsync` (Task 3); `CacheItemsStore.ReadAllAsync`; `OrchestrationValidationException.CacheUpload`, `CacheUploadFailure`, `CacheUploadReasons` (Task 2); `CacheRefL1.Version` (Task 1).
- Produces:
  - `internal sealed record StartCacheUploadOptions(TimeSpan Timeout)` with `Default = new(TimeSpan.FromSeconds(30))`.
  - `internal sealed class StartCacheUploader(BaseDbContext db, CacheItemsStore items, L2ProjectionWriter writer, StartCacheUploadOptions options)` with `Task<List<CacheRefL1>> UploadAsync(Guid workflowId, IReadOnlyList<CacheRefL1> refs, CancellationToken ct)` — returns the refs with `Version` set; throws `CacheUpload` listing every failed cache; lets Redis connection/timeout faults through.
- Algorithm: (1) one query for `Id` + `EF.Property<uint>(c, "xmin")` of all ref ids, **before** reading items; (2) `ReadAllAsync` per cache; (3) `WriteCachesAsync` under a token linked to `options.Timeout`; (4) per cache: fault → `OutOfMemory` when the message starts with `OOM`, else `Refused`, `written` from read-back; no fault → read back, `expected` = distinct non-empty keys, fail `CountMismatch` when root marker missing or keys ≠ expected; (5) timeout (the linked token, not `ct`) → every cache not yet verified fails `TimedOut` with `written` 0. A ref whose row vanished after the `missingCache` gate fails `CountMismatch` with expected 0.

- [ ] **Step 1: Write failing tests:**
  - `AllCachesUploadAndReturnVersions`: two caches with items → no throw, result versions non-null and equal to the rows' `xmin`.
  - `AnEmptyCachePasses` (Review Focus 1).
  - `NoRefsIsANoOpThatPasses` (Review Focus 2).
  - `AnEmptyKeyDoesNotCauseAMismatch` (Review Focus 4): insert one item with key `""` directly in SQL plus `a`, `b` → passes, expected 2.
  - `OutOfMemoryListsEveryFailedCache`: `FailWrites` on caches `b` and `c` with `RedisServerException("OOM command not allowed when used memory > 'maxmemory'.")` → `OrchestrationValidationException`, gate `cacheUpload`, offending caches `[b, c]` with reason `Redis refused the write: out of memory`, detail starts `2 of 3 caches`.
  - `OtherServerErrorIsRefused`: `RedisServerException("ERR something")` → reason `Redis refused the write`.
  - `ACountMismatchFails`: make `L2ProjectionWriter.ReadCacheStateAsync` `virtual`; a test subclass returns `(true, expected - 1)` → reason `count mismatch`, `written == expected - 1`. `AMissingRootMarkerFails`: the subclass returns `(false, expected)` → `count mismatch`.
  - `ATimeoutFailsEveryUnverifiedCache`: `StartCacheUploadOptions(TimeSpan.Zero)` → reason `timed out` for all, and the caller's `ct` was not cancelled.
  - `AConnectionFaultIsNotA422`: `FailWrites(_ => true, new RedisConnectionException(…))` → throws `RedisConnectionException`.
- [ ] **Step 2: Run** `--filter-class "BaseApi.Tests.Orchestration.StartCacheUploaderTests"` with `SKP_TEST_PG` set — expect FAIL.
- [ ] **Step 3: Implement** `StartCacheUploader` and register it.
- [ ] **Step 4: Run** — expect PASS.
- [ ] **Step 5: Commit** `feat(baseapi): start uploads and verifies its caches`.

---

### Task 5: `OrchestrationService.StartAsync` — new order

**Files:**
- Modify: `src/BaseApi.Service/Features/Orchestration/OrchestrationService.cs` (ctor, `StartAsync`, `ToDefinition`, class summary: the request now writes caches)
- Modify: `OrchestrationServiceCollectionExtensions.cs:42-51` (ctor args)
- Test: `src/tests/BaseApi.Tests/Orchestration/StartOrderTests.cs` (create, `[Collection("Postgres")]`)

**Interfaces:**
- Consumes: Tasks 2 and 4.
- Produces: `StartAsync` order after the liveness gate: (a) `IsLiveAsync` → `WorkflowRunningOnStart(id, false)`; `!TryBeginStartAsync` → `WorkflowRunningOnStart(id, true)`; (b) inside `try`: `MissingCacheValidator.Validate`, `UploadAsync` (catch `RedisException` → `Data["redisOp"] = "CacheUpload"`), build definition with the versioned refs, send; (c) `catch` anything → `EndStartAsync` then rethrow. Each 422 tagged with `workflowId`. `ToDefinition` takes the versioned refs instead of building them.
- The service ctor gains `MissingCacheValidator`, `StartCacheUploader`; `IWorkflowRunGuard` becomes required.

- [ ] **Step 1: Write failing tests.** Build the service with real `CycleDetector`, `SchemaEdgeValidator`, `PayloadConfigSchemaValidator`, a `ProcessorLivenessValidator` over `InMemoryL2` seeded with a healthy fresh replica of the step's processor (copy the seed from `ProcessorLivenessValidatorTests`), a substitute loader returning a one-step snapshot, `RedisWorkflowRunGuard` over the same `InMemoryL2`, and a substitute `IQueueSender`.
  - `ALiveWorkflowIsRefusedAndNothingSent`: `skp:live` holds it → 422 `workflowRunning`, detail contains `stop it first`, sender not called.
  - `ASecondStartIsRefusedWhileTheFirstHoldsTheMarker` → detail contains `being started`.
  - `AMissingCacheReleasesTheMarker` (Review Focus 3): binding a missing cache → 422 `missingCache`; then `TryBeginStartAsync` is true.
  - `AFailedUploadSendsNothingAndReleasesTheMarker`: `FailWrites` OOM → 422 `cacheUpload`, sender not called, marker free.
  - `ARedisFaultIsTaggedCacheUpload`: connection fault → `RedisConnectionException` with `Data["redisOp"] == "CacheUpload"`, marker free.
  - `ASendFaultReleasesTheMarker`: sender throws → marker free.
  - `AGoodStartSendsOnceWithVersionsAndKeepsTheMarker`: one `StartOrchestration` sent, every `CacheRefs[i].Version` non-null, marker still present.
- [ ] **Step 2: Run** `--filter-class "BaseApi.Tests.Orchestration.StartOrderTests"` — expect FAIL.
- [ ] **Step 3: Implement.**
- [ ] **Step 4: Run** it plus `OrchestrationRefusalDiagnosticsTests`, `CacheDefinitionTests` — expect PASS (update `CacheDefinitionTests` to the new `ToDefinition` signature only).
- [ ] **Step 5: Commit** `feat(baseapi): start refuses a running workflow and sends only after the caches are in L2`.

---

### Task 6: `StartOrchestrationHandler` — versioned path

**Files:**
- Modify: `src/BaseApi.Service/Features/Orchestration/Messaging/StartOrchestrationHandler.cs` (+ summary)
- Test: `src/tests/BaseApi.Tests/Orchestration/StartHandlerVersionTests.cs` (create, `[Collection("Postgres")]`)

**Interfaces:**
- Consumes: `WriteDefinitionAsync`, `WriteCacheAsync` (existing), `IWorkflowRunGuard.EndStartAsync`, `CacheRefL1.Version`.
- Produces: when `workflow.Caches` is empty and every ref has a `Version` (no refs counts as versioned), the handler: deleting guard → `WriteDefinitionAsync` → for each ref, read current `xmin`; changed → `ReadAllAsync` + `WriteCacheAsync`; row gone → skip with a warning → `_live.AddAsync` → publish. Inline `Caches` or any ref without a `Version` → today's path (`ResolveCachesAsync` + `WriteAsync`). `EndStartAsync` runs in a `finally` around the whole body after deserialization (Review Focus 5). `IWorkflowRunGuard` becomes required in the ctor.

- [ ] **Step 1: Write failing tests:**
  - `AnUnchangedCacheIsNotRewritten`: upload via `StartCacheUploader`, then handle the message → cache keys identical, workflow live, writer's cache write not repeated (assert an entry's value you changed directly in `InMemoryL2` after the upload is still your value).
  - `AnItemEditBeforeGoingLiveIsApplied`: upload, then `CacheItemsStore.AppendAsync` a new key, then handle → the new key is in L2 and the workflow is live.
  - `ACatchUpFaultLeavesTheWorkflowNotLive`: after an edit, `FailWrites` OOM, handle → throws, `skp:live` does not hold it, marker gone.
  - `TheDeletingGuardStillClearsTheMarker`: deleting marker set → returns, marker gone.
  - `AnOldMessageTakesTheOldPath`: refs without versions → caches written from rows as today.
- [ ] **Step 2: Run** `--filter-class "BaseApi.Tests.Orchestration.StartHandlerVersionTests"` — expect FAIL.
- [ ] **Step 3: Implement.**
- [ ] **Step 4: Run** it plus `StartCarriesCacheRefsTests`, `StartDrivenProjectionTests`, `StartStopIdempotencyTests`, `NameProjectionTests` — expect PASS.
- [ ] **Step 5: Run the whole BaseApi suite** (container if App Control blocks). Expected: only the pre-existing failures listed in the dev-machine notes.
- [ ] **Step 6: Commit** `feat(baseapi): start handler catches item edits before going live`.

---

### Task 7: Acto — render the Start's own refusal

**Files:**
- Modify: `src/Acto/src/api/client.ts:13,105-111` (422 carries the problem)
- Modify: `src/Acto/src/output/problemLines.ts` (two cases + split)
- Modify: `src/Acto/src/operate/runWorkflow.ts:43-60`
- Test: `src/Acto/src/output/problemLines.test.ts`, `src/Acto/src/operate/runWorkflow.test.ts`, `src/Acto/src/api/client.test.ts` (whichever holds the 422 mapping test)

**Interfaces:**
- Produces: `ApiError` 422 variant `{ kind: 'unprocessable'; status: 422; detail: string; problem: StartProblem | null }` — `problem` built from `errors.gate` / `errors.offending` plus the problem's `title`/`detail`.
- Produces: `export function splitStartProblem(p: StartProblem): StartProblem[]` — a `cacheUpload` problem becomes one problem per entry of `offending.caches`, each with `offending: { workflowId, caches: [thatOne] }`; any other problem → `[p]`.
- Produces: `export const START_ONLY_GATES = ['cacheUpload', 'workflowRunning'] as const`.
- `problemParts` cases (exact copy):
  - `missingCache`: reason `it is bound to ${ids.map((id) => named(boards, 'caches', id)).join(', ')}, which BaseAPI does not have`; fix `unbind that cache from the workflow; push, then start the workflow again`.
  - `cacheUpload` (one cache): reason `${named(boards, 'caches', cacheId)} did not upload to L2: ${written} of ${expected} items written; ${reason}`; fix: reason starts `Redis refused the write: out of memory` → `free Redis memory or shrink the cache, then start the workflow again` with `by: 'user'`; otherwise `start the workflow again`.
- `runWorkflow` on a start 422: keep the `Start refused` line; when `problem.gate` is in `START_ONLY_GATES`, log `splitStartProblem(problem)` each as a `Start problem` line via `problemParts`, then still run Validate; `setProblems(id, validateProblems.length + startOnly.length)`.

- [ ] **Step 1: Write failing tests:**
  - `problemLines.test.ts`: `missingCache` names the cache from the board; `cacheUpload` OOM line equals `cache <name> <ver> [id c1] did not upload to L2: 41200 of 50000 items written; Redis refused the write: out of memory` and `by === 'user'`; `splitStartProblem` turns two caches into two problems.
  - `runWorkflow.test.ts`: a start answering 422 `cacheUpload` with two caches logs two `Start problem` lines and sets the count to 2 + Validate's count; a 422 `workflowRunning` logs `it is running` and counts 1.
  - client: a 422 body with `errors: { gate, offending }` maps to `problem.gate`.
- [ ] **Step 2: Run** `npx vitest run src/output/problemLines.test.ts src/operate/runWorkflow.test.ts src/api` — expect FAIL.
- [ ] **Step 3: Implement.**
- [ ] **Step 4: Run** `npx vitest run` (whole Acto unit suite) — expect PASS.
- [ ] **Step 5: Commit** `feat(acto): a refused start names each failed cache`.

---

### Task 8: Acto — Start/Stop spinner

**Files:**
- Modify: `src/Acto/src/operate/runWorkflow.ts` (pending store)
- Modify: `src/Acto/src/board/nodes/boardContext.ts:7-15` (`ToolbarItem.busy?: boolean`)
- Modify: `src/Acto/src/board/ItemToolbar.tsx:12` (spinner span, `aria-busy`)
- Modify: `src/Acto/src/board/Toolbar.tsx:13-17,38-41` (`ToolbarDeps.pending`)
- Modify: `src/Acto/src/board/SelectionBarView.tsx:10-19` (`pending` prop)
- Modify: `src/Acto/src/App.tsx:312-336` (subscribe, pass `pending`)
- Modify: `src/Acto/src/board/board.css` (`.toolbar .spin`, `.selection-bar .spin` rotation)
- Test: `src/Acto/src/operate/runWorkflow.test.ts`, `src/Acto/src/board/Toolbar.test.ts` (create if absent)

**Interfaces:**
- Produces in `runWorkflow.ts`: `export const runPending: { get(wf: Id): RunOp | null; version(): number; subscribe(l: () => void): () => void; set(wf: Id, op: RunOp): void; clear(wf: Id): void; }`. `runWorkflow` sets it on the press (after the not-saved refusal), clears it on refusal/failure, on the live store reaching `want` (subscribe to `live`; check once right after the answer too), and in the `RUN_TIMEOUT_MS` callback. A newer press of the same workflow owns the pending entry (use `presses`).
- Produces: `ToolbarDeps.pending(wf: Id): RunOp | null`; when non-null the run item is `{ label: 'Starting…' | 'Stopping…', tone: 'go' | 'stop', disabled: true, busy: true }`.
- `ItemToolbar` renders a busy item as `<button … disabled aria-busy="true"><span className="spin" aria-hidden="true">◌</span> {label}</button>`.
- `SelectionBar` prop `pending?: RunOp | null` (the op pending for any picked triangle): both run buttons disabled; the pending one shows the spinner and `Starting…`/`Stopping…`.

- [ ] **Step 1: Write failing tests:**
  - `runWorkflow.test.ts`: pending is `start` during the request; cleared when the live store reports `running`; cleared on a 422; cleared by the timeout callback; a stop is pending until `stopped`.
  - `Toolbar.test.ts`: `toolbarFor` with `pending: () => 'start'` returns a disabled busy `Starting…` item; with `'stop'` a disabled busy `Stopping…`.
- [ ] **Step 2: Run** `npx vitest run src/operate/runWorkflow.test.ts src/board/Toolbar.test.ts` — expect FAIL.
- [ ] **Step 3: Implement**, App subscribing with `useSyncExternalStore(runPending.subscribe, runPending.version)` and passing `pending` into `toolbarFor` deps and `SelectionBar`.
- [ ] **Step 4: Run** `npx vitest run` and `npx tsc --noEmit` — expect PASS.
- [ ] **Step 5: Commit** `feat(acto): spinner on Start and Stop until the board confirms`.

---

### Task 9: Chat — aligned with the new Start

**Files:**
- Modify: `src/Acto/src/chat/prompt.ts:24,68,73` (and a new line after 68)
- Modify: `src/Acto/src/chat/tools/workflows.ts:67-100,185` (`press`, `start`, `stop`, `check_workflow` descriptions)
- Test: `src/Acto/src/chat/prompt.test.ts`, `src/Acto/src/chat/tools/tools.test.ts`

**Interfaces:**
- Consumes: `runPending` (Task 8), `statusOf`, `START_ONLY_GATES` (Task 7).
- Produces: `press()` awaits `runPending` clearing for the workflow (subscribe; resolve when `get(id)` is null) after `runWorkflow` answers `'requested'`, then reads `statusOf(ctx.live.getState(), id)`.
- Exact result text: confirmed start → `start of ${name}: started, Running. ${lines}`; confirmed stop → `stop of ${name}: stopped, Stopped. ${lines}`; otherwise → `${op} of ${name} accepted but not confirmed after 30 s: read list_workflows. ${lines}` (keep `textOf(lines)` as today).
- Prompt content (wording free, facts exact), per spec §Chat:
  - line 24: Start also checks that every linked cache exists and uploads every linked cache to L2; a refused Start sends nothing; Start refuses a workflow that runs or is being started.
  - line 68: start uploads the workflow's caches first and can take up to 30 s; refused while it runs.
  - new line: to apply a change to a running workflow: `stop`, wait for its result to say Stopped, then `start` — two calls, each asked; never present it as one restart.
  - line 73: `check_workflow` lists every problem except a cache that did not upload and a workflow that runs, which only a Start reports: quote the Start's own lines for those.
  - a cache that did not upload because Redis is out of memory: the fix is the user's (free Redis memory or shrink the cache); do not remove items or unlink the cache unless the user asks.
- Tool descriptions: `start` adds `It first uploads the workflow's caches to L2 (up to 30 s) and is refused while the workflow runs or is being started: stop it first. Answers once the board shows it Running, or that it was not confirmed.`; `stop` adds `Answers once the board shows it Stopped; start it again only after that.`; `check_workflow` adds `missing caches` to its list and `It cannot check the cache upload or whether the workflow runs: only a Start reports those.`

- [ ] **Step 1: Write failing tests:**
  - `tools.test.ts`: `start` resolves with `started, Running` only after the live store flips to running (assert the promise is still pending before the flip); a 422 `cacheUpload` result is a failure whose text contains each failed cache's line; `stop` resolves with `stopped, Stopped`; a press never confirmed resolves with `not confirmed after 30 s` (fake timers).
  - `prompt.test.ts`: the prompt contains `uploads every linked cache to L2`, `stop`…`Stopped`…`start` as two asked calls, and the `check_workflow` exception for cache upload and a running workflow.
- [ ] **Step 2: Run** `npx vitest run src/chat` — expect FAIL.
- [ ] **Step 3: Implement.**
- [ ] **Step 4: Run** `npx vitest run` — expect PASS.
- [ ] **Step 5: Commit** `feat(acto): chat knows the new Start and waits for the board`.

---

### Task 10: Callers that restarted a live workflow

**Files:**
- Modify: `tools/analyst-fire-once.sh:30-33`
- Modify: the Acto live/regression e2e specs that press Start on a running workflow (find them in Step 1)

- [ ] **Step 1: Find them:** `grep -rn "startWorkflow\|orchestration/start\|▶ Start" src/Acto/e2e tools` and keep those that can start a workflow already live (live and regression specs; mocked-API specs are unaffected unless their mock asserts a 202 on a live workflow).
- [ ] **Step 2: `analyst-fire-once.sh`:** before the start, `POST /orchestration/stop`, then poll `GET /orchestration/live` every 2 s up to 60 s until `$WF` is absent; fail loudly on timeout.
- [ ] **Step 3: e2e specs:** stop first and wait for the board's `stopped` state (or `/orchestration/live`) before Start; a spec that asserted a restart-while-live now asserts the 422 `workflowRunning` line instead.
- [ ] **Step 4: Run** the changed mocked specs with `npx playwright test <files>` — expect PASS. Live specs run in Task 11.
- [ ] **Step 5: Commit** `test(acto,tools): stop before starting a running workflow`.

---

### Task 11: Deploy to dev and verify live (ask the user before deploying)

- [ ] **Step 1:** Ask the user to confirm the dev rollout of BaseApi and Acto.
- [ ] **Step 2:** Build and roll out BaseApi and Acto to dev the way the last rollouts did (images loaded into `desktop-control-plane`, `kubectl -n skp rollout restart`); wait for ready.
- [ ] **Step 3: Live checks** against `http://localhost:18080/api/v1`:
  - Start the chain while live → 422 `workflowRunning`.
  - Stop it, wait for it to leave `/orchestration/live`, Start → 202, live within 30 s, its caches' key counts equal their `itemCount`.
  - Temporarily bind a cache bigger than Redis's free memory to a stopped test workflow → 422 `cacheUpload` with `out of memory`, workflow not live, no start message on the control queue; unbind it and Start → 202.
- [ ] **Step 4:** Run the live Acto specs changed in Task 10 (`npx playwright test e2e/live e2e/regression/<files>`) — expect PASS except the pre-existing failures in the dev-machine notes.
- [ ] **Step 5:** Report results to the user with the commands' output.
