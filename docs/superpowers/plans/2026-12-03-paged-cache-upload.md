# Paged Cache Upload Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Every whole-cache copy from Postgres to Redis holds one bounded batch in BaseApi memory, so the pod's memory no longer grows with cache size.

**Architecture:** `CacheItemsStore.ReadBatchesAsync` yields keyset pages (5,000 rows / 8,000,000 chars). `L2ProjectionWriter.WriteCachePagedAsync` writes one root from those pages: the live key set grows to old ∪ new, a per-run set records this run's names, then `SDIFFSTORE` finds the stale names, which are deleted in chunks. Start (`StartCacheUploader`), the start handler's catch-up, the full refresh and workflow delete all use it or its chunked delete. `PUT …/items` replaces rows in SQL instead of through EF.

**Tech Stack:** .NET 8, EF Core + Npgsql (raw SQL in `CacheItemsStore`), StackExchange.Redis, xUnit v3 (MTP runner), NSubstitute (`InMemoryL2` fake).

**Spec:** `docs/superpowers/specs/2026-12-03-paged-cache-upload-design.md` (approved 2026-12-03)

## Global Constraints

- Batch bound: **5,000 rows** (`CacheItemsStore.SliceSize`) **or 8,000,000 key+value characters** (`CacheRules.PageCharBudget`), whichever comes first; the first row of a batch is always taken.
- Start upload timeout: **30 s total** (`StartCacheUploadOptions.Default`), now covering the page reads as well as the writes and verify.
- L2 layout unchanged: root marker `"[]"` at `L2ProjectionKeys.Cache(w, root)`, key set `L2ProjectionKeys.CacheKeySet(w, root)`, entries `L2ProjectionKeys.CacheEntry(w, root, key)`, `roots` field on `L2ProjectionKeys.Workflow(w)`.
- Run set `CacheKeySet(w, root) + ":run:" + runId` and stale set `CacheKeySet(w, root) + ":stale:" + runId`, each with a **15 min** TTL. *Plan call:* their builders live in BaseApi.Service (`L2CacheRoot`), not in `Messaging.Contracts`, because changing that library means a NuGet repack and ~20 lock files (dev-machine-quirks), and nothing outside BaseApi reads them.
- `SADD` and `SSCAN` chunks: **1,000** names.
- Do not change `Messaging.Contracts`. `WorkflowL1.Caches` stays in the contract; BaseApi simply stops honouring it.
- Running tests: build `dotnet build src/tests/BaseApi.Tests/BaseApi.Tests.csproj`, then `dotnet src/tests/BaseApi.Tests/bin/Debug/net8.0/BaseApi.Tests.dll --filter-class "<Namespace.Class>"` (MTP: `dotnet test --filter` is ignored). Postgres-backed classes need `SKP_TEST_PG=Host=localhost;Port=15432;Username=postgres;Password=pg` with the `skp-test-pg` container running; without it they skip. If App Control blocks the rebuilt DLL (0x800711C7), run the same commands in `mcr.microsoft.com/dotnet/sdk:8.0-bookworm-slim` as described in the `dev-machine-quirks` memory (`Host=host.docker.internal`).
- Dev limits stay: BaseApi 512Mi, Postgres 256Mi, Redis maxmemory 144mb. Task 8 raises Redis to 700mb temporarily and restores it.
- Commits end with `Co-Authored-By: Claude Opus 5.5 <noreply@anthropic.com>`.

## Review Focus

1. **A single value of 1,048,576 characters**: one batch holds it alone and the upload moves on, with no infinite loop on a batch that came back over budget. Test: Task 2 `AValueOverTheBudgetTravelsAlone`.
2. **A key deleted from Postgres between two page reads** during Start: the upload verifies against the names it actually wrote, not against a fresh count, so it doesn't report a false `count mismatch`. Test: Task 5 `AnItemRemovedMidUploadDoesNotFailTheVerify`.
3. **A cache of zero items**: the marker is written, the key set is empty or absent, and the verify expects 0. Test: Task 4 `AnEmptyCacheLeavesTheMarkerAndNoEntries`.
4. **A Start that times out after some roots were written**: every written root is still listed in `roots`, so delete can find it. Test: Task 5 `ATimedOutStartLeavesEveryWrittenRootRecorded`.
5. **A root left in the pre-key-set JSON-list form**: its names are migrated into the set first, so a stale name is still deleted. Test: Task 4 `ALegacyListRootLosesItsStaleNames`.

---

### Task 1: `InMemoryL2` learns SSCAN and SDIFFSTORE

**Files:**
- Modify: `src/tests/BaseApi.Tests/Support/InMemoryL2.cs` (the `Wire` method)
- Test: `src/tests/BaseApi.Tests/Support/InMemoryL2Tests.cs`

**Interfaces:**
- Produces: the fake answers `IDatabaseAsync.SetScanAsync(RedisKey, RedisValue pattern, int pageSize, long cursor, int pageOffset, CommandFlags)` (an `IAsyncEnumerable<RedisValue>` over a snapshot of the members) and `SetCombineAndStoreAsync(SetOperation, RedisKey destination, RedisKey first, RedisKey second, CommandFlags)` (Difference, Union and Intersect; returns the destination's count; an empty result deletes the destination, as Redis does). Both honour `FailWrites` for the destination key only.

- [ ] **Step 1: Write the failing tests**

```csharp
[Fact] public async Task SetScanYieldsEveryMember()
{
    var l2 = new InMemoryL2();
    await l2.Db.SetAddAsync("s", ["a", "b", "c"]);
    var seen = new List<string>();
    await foreach (var m in l2.Db.SetScanAsync("s", default, 1000, 0, 0, CommandFlags.None)) seen.Add(m!);
    Assert.Equal(["a", "b", "c"], seen.Order());
}

[Fact] public async Task SetDifferenceIsStoredAndCounted()
{
    var l2 = new InMemoryL2();
    await l2.Db.SetAddAsync("live", ["a", "b", "c"]);
    await l2.Db.SetAddAsync("run", ["a"]);
    var n = await l2.Db.SetCombineAndStoreAsync(SetOperation.Difference, "stale", "live", "run", CommandFlags.None);
    Assert.Equal(2, n);
    Assert.Equal(["b", "c"], l2.Members("stale").Order());
}

[Fact] public async Task AnEmptyDifferenceLeavesNoKey()
{
    var l2 = new InMemoryL2();
    await l2.Db.SetAddAsync("live", ["a"]);
    await l2.Db.SetAddAsync("run", ["a"]);
    await l2.Db.SetCombineAndStoreAsync(SetOperation.Difference, "stale", "live", "run", CommandFlags.None);
    Assert.Empty(l2.Members("stale"));
}
```

- [ ] **Step 2: Run, expect FAIL** (`--filter-class "BaseApi.Tests.Support.InMemoryL2Tests"`): NSubstitute's default empty enumerable and 0.
- [ ] **Step 3: Stub both members in `Wire`**, next to the existing `SetMembersAsync` stub, on the database and on the batch.
- [ ] **Step 4: Run, expect PASS.**
- [ ] **Step 5: Commit** `test(baseapi): InMemoryL2 answers SSCAN and SDIFFSTORE`.

---

### Task 2: `CacheItemsStore.ReadBatchesAsync`

**Files:**
- Modify: `src/BaseApi.Service/Features/Cache/CacheItemsStore.cs`
- Test: `src/tests/BaseApi.Tests/Cache/CacheItemsStoreTests.cs` (Postgres fixture, as the existing class)

**Interfaces:**
- Produces:
  ```csharp
  public async IAsyncEnumerable<IReadOnlyList<KeyValuePair<string, string>>> ReadBatchesAsync(
      Guid cacheId, [EnumeratorCancellation] CancellationToken ct,
      int rows = SliceSize, long charBudget = CacheRules.PageCharBudget)
  ```
  Ascending by key; never yields an empty batch; ends when a read returns no rows. A missing cache yields nothing.

- [ ] **Step 1: Write the failing tests** (seed with the existing `AppendAsync`)

```csharp
[Fact] public async Task EveryRowArrivesOnceInKeyOrder()          // 12 rows, rows: 5 → batch sizes [5,5,2]; flattened keys == sorted seeded keys
[Fact] public async Task ABatchStopsAtTheCharacterBudget()        // 4 rows of key "k{i}" + 10-char value, charBudget: 25 → batches of 2
[Fact] public async Task AValueOverTheBudgetTravelsAlone()        // values 1_048_576 chars × 3, default budget 8_000_000 → [3]; charBudget 1_000 → [1,1,1]
[Fact] public async Task AnEmptyCacheYieldsNoBatch()              // Assert.Empty(batches)
```

- [ ] **Step 2: Run, expect FAIL** (`--filter-class "BaseApi.Tests.Cache.CacheItemsStoreTests"`, with `SKP_TEST_PG`): method not found.
- [ ] **Step 3: Implement.** Each batch is a `ReadingAsync` call using `PageAsync`'s two-step cut: first `SELECT key, char_length(key)+char_length(value) … AND key > @k ORDER BY key LIMIT @n`, cut with `CutByBudget`, then read only the chosen keys' values. Leave out the `item_count`, `Index` and `Next` queries. If `PageAsync` can share a private helper for the two-step read, extract it; don't change `PageAsync`'s behaviour.
- [ ] **Step 4: Run, expect PASS**, plus the whole class (`PageAsync` unchanged).
- [ ] **Step 5: Commit** `feat(baseapi): read a cache's items in bounded keyset batches`.

---

### Task 3: `L2CacheRoot` — chunked root delete, legacy migration, run/stale keys; workflow delete uses it

**Files:**
- Create: `src/BaseApi.Service/Features/Orchestration/Projection/L2CacheRoot.cs`
- Modify: `src/BaseApi.Service/Features/Workflow/Delete/WorkflowRunGuard.cs:115-135` (`EndDeleteAsync`)
- Test: create `src/tests/BaseApi.Tests/Orchestration/L2CacheRootTests.cs`; the existing workflow-delete tests must still pass

**Interfaces:**
- Produces (`internal static class L2CacheRoot`):
  ```csharp
  public const int Chunk = 1000;
  public static readonly TimeSpan RunSetTtl = TimeSpan.FromMinutes(15);
  public static string RunSet(Guid workflowId, string root, Guid runId);    // CacheKeySet(w,root) + ":run:" + runId
  public static string StaleSet(Guid workflowId, string root, Guid runId);  // CacheKeySet(w,root) + ":stale:" + runId
  public static Task MigrateLegacyNamesAsync(IDatabase db, Guid workflowId, string root);  // root's JSON list → SADD to key set (chunked); no-op for "[]" / absent / unreadable
  public static Task DeleteRootAsync(IDatabase db, Guid workflowId, string root, CancellationToken ct); // SSCAN key set (Chunk) → DEL entries; legacy list names too; then DEL key set + marker
  ```
  `ReadList` (JSON list parse) moves here from `L2ProjectionWriter`/`WorkflowRunGuard` if both use it.

- [ ] **Step 1: Write the failing tests**

```csharp
[Fact] public async Task DeleteRootRemovesEveryEntryTheSetAndTheMarker()  // 2,500 names (3 chunks): afterwards l2.Keys() has no key starting with Cache(W,"artists")
[Fact] public async Task DeleteRootAlsoRemovesLegacyListNames()           // marker holds ["old"], entry ":old" exists, no set → entry gone
[Fact] public async Task MigrateCopiesLegacyNamesIntoTheSet()             // marker ["a","b"] → Members(CacheKeySet) == [a,b]
[Fact] public async Task MigrateLeavesAMarkerRootAlone()                  // marker "[]" → set absent
[Fact] public void RunAndStaleSetsCannotBeEntries()                       // Assert.StartsWith(CacheKeySet(W,"r"), RunSet(W,"r",id)); entry keys never contain "::"
```

- [ ] **Step 2: Run, expect FAIL** (`--filter-class "BaseApi.Tests.Orchestration.L2CacheRootTests"`).
- [ ] **Step 3: Implement `L2CacheRoot`**, then make `WorkflowRunGuard.EndDeleteAsync` call `DeleteRootAsync` for each recorded root instead of building one `gone` list from `SetMembersAsync`. The workflow key itself and the deleted marker are handled as today.
- [ ] **Step 4: Run, expect PASS**, plus the delete suites: `--filter-class "BaseApi.Tests.Orchestration.WorkflowDeleteGuardFilterTests"` and any class with `EndDelete` in its tests (`grep -rl EndDeleteAsync src/tests`).
- [ ] **Step 5: Commit** `feat(baseapi): delete a cache root from L2 in chunks`.

---

### Task 4: `L2ProjectionWriter.WriteCachePagedAsync` and `RewriteRecordedCacheAsync`

**Files:**
- Modify: `src/BaseApi.Service/Features/Orchestration/Projection/L2ProjectionWriter.cs`
- Test: create `src/tests/BaseApi.Tests/Cache/CachePagedWriteTests.cs`

**Interfaces:**
- Consumes: `L2CacheRoot` (Task 3).
- Produces:
  ```csharp
  // Spec §2 steps 1-6. Returns the distinct non-empty names written. A Redis server reply error
  // (e.g. OOM) throws RedisServerException; connection faults, timeouts and cancellation propagate.
  public virtual Task<long> WriteCachePagedAsync(Guid workflowId, string root,
      IAsyncEnumerable<IReadOnlyList<KeyValuePair<string, string>>> batches, CancellationToken ct);

  // False, writing nothing, when root is not in the workflow's recorded roots; else WriteCachePagedAsync.
  public Task<bool> RewriteRecordedCacheAsync(Guid workflowId, string root,
      IAsyncEnumerable<IReadOnlyList<KeyValuePair<string, string>>> batches, CancellationToken ct);
  ```
- Order inside `WriteCachePagedAsync` (fixed by the spec): `MigrateLegacyNamesAsync` → `SET marker "[]"` → per batch { `SET` entries; `SADD` key set; `SADD` run set; `EXPIRE` run set 15 min; execute; await all (server fault → throw the first `RedisServerException` after every task has settled, as `WriteCachesAsync` does today) } → `SDIFFSTORE stale = keyset − run` + `EXPIRE` → `SSCAN stale` in chunks of 1,000 → `DEL` entries + `SREM` key set → `DEL run, stale`. A batch with an empty key: write its entry (as today) but don't add it to either set or the count.

- [ ] **Step 1: Write the failing tests** (a local `static async IAsyncEnumerable<…> Pages(params Dictionary<string,string>[] pages)` helper feeds batches)

```csharp
[Fact] public async Task AddedKeptChangedAndRemovedKeysEndRight()
    // seed by one paged write of {a:1,b:2,gone:x}; then write pages {a:1},{b:22,c:3}
    // → entries a=1,b=22,c=3; no ":gone"; Members(keyset) == [a,b,c]; returned 3
[Fact] public async Task ATornRunRerunEndsLikeACleanRun()
    // seed {a,b,old}; FailWrites(k => k.EndsWith(":c") && calls++ > 0 …) to fault the 2nd batch; ThrowsAsync<RedisServerException>;
    // clear failures; rerun the same pages → Snapshot() equals the snapshot of a clean run on a fresh InMemoryL2 apart from run/stale keys,
    // and every entry key's name is a member of the key set
[Fact] public async Task AKeptKeyIsNeverMissingBetweenBatches()
    // seed {a,b}; the pages generator asserts l2.Has(Entry("a")) && l2.Has(Entry("b")) before yielding each page of {b},{c}
[Fact] public async Task RunAndStaleSetsAreGoneAfterwards()   // no key containing ":run:" or ":stale:"
[Fact] public async Task TheRunSetCarriesATtl()               // fault the 2nd batch; Ttl(run set key) == 15 min
[Fact] public async Task AnEmptyCacheLeavesTheMarkerAndNoEntries()  // no pages over seeded {a} → marker "[]", no ":a", returns 0
[Fact] public async Task ALegacyListRootLosesItsStaleNames()  // marker holds ["a","old"], entries a/old, no set; write {a} → ":old" gone, marker "[]"
[Fact] public async Task RewriteSkipsARootTheStartDidNotRecord() // roots field ["other"] → false, nothing written
[Fact] public async Task AnOomBatchThrowsTheServerError()     // FailWrites(_ => true, new RedisServerException("OOM command not allowed")) → ThrowsAsync<RedisServerException>
```

- [ ] **Step 2: Run, expect FAIL** (`--filter-class "BaseApi.Tests.Cache.CachePagedWriteTests"`).
- [ ] **Step 3: Implement both methods.** Reuse `QueueKeySet` for the chunked `SADD`s. Await each batch with `.WaitAsync(ct)`.
- [ ] **Step 4: Run, expect PASS.**
- [ ] **Step 5: Commit** `feat(baseapi): write one cache root to L2 page by page`.

---

### Task 5: Start upload goes paged

**Files:**
- Modify: `src/BaseApi.Service/Features/Orchestration/Projection/L2ProjectionWriter.cs` (add Begin/Finish; delete `WriteCachesAsync`, `QueueCache`, `FindOwnLeftoversAsync`)
- Modify: `src/BaseApi.Service/Features/Orchestration/Projection/StartCacheUploader.cs`
- Test: `src/tests/BaseApi.Tests/Orchestration/StartCacheUploaderTests.cs`, `StartGatesTests.cs`, `StartOrderTests.cs`, `src/tests/BaseApi.Tests/Cache/CacheProjectionWriteTests.cs` (moved from `WriteCachesAsync` to the new methods)

**Interfaces:**
- Consumes: `ReadBatchesAsync` (Task 2), `WriteCachePagedAsync` (Task 4), `L2CacheRoot.DeleteRootAsync` (Task 3).
- Produces (writer):
  ```csharp
  // Reads the previous roots, HSETs roots = previous ∪ next (blank and duplicate roots dropped, next's order first), returns previous − next.
  public virtual Task<IReadOnlyList<string>> BeginCachesAsync(Guid workflowId, IReadOnlyList<string> nextRoots, CancellationToken ct);
  // DeleteRootAsync for each dropped root, then HSET roots = next.
  public virtual Task FinishCachesAsync(Guid workflowId, IReadOnlyList<string> nextRoots, IReadOnlyList<string> dropped, CancellationToken ct);
  ```
- `StartCacheUploadOptions` gains `int BatchRows` (default `CacheItemsStore.SliceSize`), passed as `ReadBatchesAsync`'s `rows`: `internal sealed record StartCacheUploadOptions(TimeSpan Timeout, int BatchRows = CacheItemsStore.SliceSize)`.
- `StartCacheUploader.UploadAsync` keeps its signature and 422 contract. New flow: one query reads `Id`, `xmin` and `ItemCount` for the refs → start the 30 s timer → `BeginCachesAsync` → per existing ref, `WriteCachePagedAsync(…, items.ReadBatchesAsync(id, linked), linked)`; a `RedisServerException` fails only that root (`OOM…` → `out of memory`, otherwise `refused`; `written` from `ReadCacheStateAsync`) → `FinishCachesAsync` → verify each written root (`rootPresent && SCARD == names written`, otherwise `count mismatch`). A server fault in Begin or Finish fails every root with that reason, or throws when there are no refs (as the old shared fault did). Timeout: every root not yet verified fails `timed out`, `expected` = names written if known, else `item_count`, `written` 0.

- [ ] **Step 1: Write the failing tests** (in `StartCacheUploaderTests`, Postgres + `InMemoryL2`)

```csharp
[Fact] public async Task ADroppedRootIsDeletedAndRootsHoldsOnlyTheNewOnes()
[Fact] public async Task ATimedOutStartLeavesEveryWrittenRootRecorded()
    // two refs; a writer subclass whose WriteCachePagedAsync for the 2nd root waits past a 200 ms timeout option
    // → 422 timed out for root 2; HashValue(roots) contains both roots
[Fact] public async Task ATimedOutRootReportsItsStoredCount()
    // Timeout = 1 ms, a cache of 3 rows → 422 timed out, expected == 3 (item_count), written == 0
[Fact] public async Task AnItemRemovedMidUploadDoesNotFailTheVerify()
    // BatchRows = 1, cache {a,b,c}; a writer subclass wraps the batches and, after yielding "a",
    // calls CacheItemsStore.RemoveAsync(["c"]) → no exception, key set == [a,b]
[Fact] public async Task AnOomOnOneRootFailsOnlyThatRoot()   // FailWrites on root B's keys → offending lists B only, A verified
```

  Keep the existing tests in that class green. Rewrite only the parts that called `WriteCachesAsync` directly.
- [ ] **Step 2: Run, expect FAIL** (`--filter-class "BaseApi.Tests.Orchestration.StartCacheUploaderTests"`).
- [ ] **Step 3: Implement** Begin/Finish and the uploader flow; delete `WriteCachesAsync`, `QueueCache` and `FindOwnLeftoversAsync`. Fix the compile errors in `CacheProjectionWriteTests`/`CacheKeySetWriteTests` by moving them to Begin → `WriteCachePagedAsync` → Finish. Assertions stay the same, except anything about the old one-batch order.
- [ ] **Step 4: Run, expect PASS:** `StartCacheUploaderTests`, `StartGatesTests`, `StartOrderTests`, `CacheProjectionWriteTests`, `CacheKeySetWriteTests`.
- [ ] **Step 5: Commit** `feat(baseapi): the start uploads caches page by page`.

---

### Task 6: Catch-up, full refresh, and the old start path go

**Files:**
- Modify: `src/BaseApi.Service/Features/Orchestration/Messaging/StartOrchestrationHandler.cs` (`CatchUpEditedCachesAsync`, `ProjectAsync`, delete `ResolveCachesAsync`)
- Modify: `src/BaseApi.Service/Features/Orchestration/Messaging/RefreshCacheHandler.cs`
- Modify: `src/BaseApi.Service/Features/Orchestration/Projection/L2ProjectionWriter.cs` (delete `WriteAsync`, `WriteCacheAsync`)
- Modify: `src/BaseApi.Service/Features/Cache/CacheItemsStore.cs` (delete `ReadAllAsync`)
- Create: `src/tests/BaseApi.Tests/Support/L2Start.cs`
- Test: `RefreshCacheHandlerTests`, `StartHandlerVersionTests`, `StartDrivenProjectionTests`, and the 8 files that call `writer.WriteAsync` (`CacheKeySetWriteTests`, `CacheRefreshWriteTests`, `RefreshCacheHandlerTests`, `RefreshCacheItemsHandlerTests`, `NameProjectionTests`, `LivenessWriterTests`, `SharedStateTests`, `L2WriterSplitTests`)

**Interfaces:**
- Consumes: `RewriteRecordedCacheAsync` (Task 4), `ReadBatchesAsync` (Task 2), Begin/Finish (Task 5).
- Produces (tests only): `static Task L2Start.StartedAsync(InMemoryL2 l2, WorkflowL1 definition, CancellationToken ct)`. It does what a start does to L2: Begin → `WriteCachePagedAsync` per `definition.Caches` entry (dictionary turned into one page) → Finish → `WriteDefinitionAsync`. It replaces every `Writer(l2).WriteAsync(...)` setup call.
- *Plan call:* a start message without versioned refs (the pre-12-02 shape, `IsVersioned` false) is logged as an error ("start message from before 2026-12-02; press Start again"), acknowledged, and not projected or made live.

- [ ] **Step 1: Write the failing tests**

```csharp
// RefreshCacheHandlerTests
[Fact] public async Task AFullRefreshRewritesEveryLiveBoundWorkflowFromPages()  // two live workflows bound; both end with the row's items; a stale key gone in both
[Fact] public async Task AFullRefreshSkipsAWorkflowWhoseStartDidNotRecordTheRoot()
// StartHandlerVersionTests
[Fact] public async Task AnEditedCacheIsCaughtUpPageByPage()                    // version moved → entries equal the rows
[Fact] public async Task AStartMessageWithoutVersionsIsNotProjected()           // inline Caches → not live, no store written
```

- [ ] **Step 2: Run, expect FAIL** (`--filter-class` for each of those two classes).
- [ ] **Step 3: Implement.** Catch-up: `RewriteRecordedCacheAsync(w, r.Root, _items.ReadBatchesAsync(r.CacheId, ct), ct)`, with false → the existing "not caught up" warning. Refresh: collect the targets (bound ∩ live, not deleting), then `RewriteRecordedCacheAsync` for each, reading the pages separately for each target (spec §5). Then delete `WriteAsync`, `WriteCacheAsync`, `ResolveCachesAsync` and `ReadAllAsync`, add `L2Start` and move the 8 test files onto it.
- [ ] **Step 4: Run, expect PASS:** the full `BaseApi.Tests` run, compared with the baseline failures listed in dev-machine-quirks (no new failures). `grep -rn "ReadAllAsync\|WriteCacheAsync\|WriteCachesAsync\|\.WriteAsync(Definition" src/BaseApi.Service src/tests` should find nothing.
- [ ] **Step 5: Commit** `feat(baseapi): catch-up and full refresh rewrite caches page by page; drop the inline-cache start path`.

---

### Task 7: `PUT /caches/{id}/items` replaces in SQL

**Files:**
- Modify: `src/BaseApi.Service/Features/Cache/CacheItemsStore.cs`
- Modify: `src/BaseApi.Service/Features/Cache/CacheService.cs:66-87` (`UpdateItemsAsync`)
- Modify or delete: `src/BaseApi.Service/Features/Cache/CacheItems.cs` (`Apply`/`Same` have no other caller)
- Test: `src/tests/BaseApi.Tests/Cache/CacheItemsUpdateTests.cs`, `CacheItemsStoreTests.cs`

**Interfaces:**
- Produces:
  ```csharp
  // In the current transaction or its own: lock the cache row (FOR UPDATE), stamp, upsert in SliceSize slices,
  // delete rows whose key is not sent (temp table ON COMMIT DROP + DELETE … WHERE NOT EXISTS — not NOT(key = ANY)),
  // set item_count = distinct sent keys. NotFoundException when the row is missing. Returns the new item_count.
  public Task<long> ReplaceAsync(Guid cacheId, IReadOnlyList<CacheItemDto> items, CancellationToken ct);
  ```
  `CacheService.UpdateItemsAsync`: validate (unchanged), `ReplaceAsync`, read the row `AsNoTracking` for `_cacheMapper.ToRead`, then `SendFullAsync`, as today.

- [ ] **Step 1: Write the failing tests** (`CacheItemsStoreTests`)

```csharp
[Fact] public async Task ReplaceAddsOverwritesAndRemoves()   // stored {a:1,b:2,c:3}; replace {a:1,b:22,d:4} → rows {a:1,b:22,d:4}, item_count 3
[Fact] public async Task ReplaceWithNothingEmptiesTheCache() // → 0 rows, item_count 0
[Fact] public async Task ReplaceMovesTheRowVersion()          // xmin differs after
[Fact] public async Task ReplaceOfAMissingCacheIsNotFound()
```

- [ ] **Step 2: Run, expect FAIL** (`--filter-class "BaseApi.Tests.Cache.CacheItemsStoreTests"`).
- [ ] **Step 3: Implement `ReplaceAsync`** and switch `UpdateItemsAsync` to it. Delete `CacheItems.Apply`/`Same` and their tests if nothing else uses them.
- [ ] **Step 4: Run, expect PASS:** `CacheItemsStoreTests`, `CacheItemsUpdateTests`, `CacheItemsEndpointsTests`, `CacheItemsHttpTests`.
- [ ] **Step 5: Commit** `feat(baseapi): replace cache items in SQL, without loading them`.

---

### Task 8: Deploy to dev and measure

**Files:**
- Modify: `src/Acto/e2e/regression/BIG-CACHE-REPORT.md` (new section "Paged upload, 2026-12-03")
- Modify: `src/BaseApi.Service/…` doc comments only if they still describe the one-batch upload (`L2ProjectionWriter` class summary, `StartCacheUploader` summary)

- [ ] **Step 1: Build and roll out BaseApi** to dev the usual way (image built, loaded with `docker save … | docker exec -i desktop-control-plane ctr -n k8s.io images import -`, `kubectl rollout restart` of BaseApi). Acto is unchanged. Check `/health` responds.
- [ ] **Step 2: Live spec 22.** `ACTO_E2E_LIVE=1 npx playwright test e2e/regression/22-start-cache-upload-live.spec.ts` from `src/Acto`, with test 5 (`SKP_OOM=1`) included. Expected: all pass.
- [ ] **Step 3: Raise Redis maxmemory to 700mb** (`CONFIG SET maxmemory 700mb`), keeping BaseApi at **512Mi**.
- [ ] **Step 4: Measure.** Use the 1M short-artist cache (`SKP Big Artist` keys), bound to a test workflow:
  - Start it through Acto/nginx. Expected: 202 within 30 s.
  - Full refresh: it only follows a `PUT …/items`, whose body is capped at 30 MB, so the largest cache a refresh can meet is about one body's worth. While the workflow is live, `PUT` about 25 MB of short items (≈ 400k) into its cache, which triggers the full refresh. Then check that the entries equal the rows and that stale keys are gone.
  - Record BaseApi's container working set (the container-memory metrics from `02c92334`) at idle and its peak during each.
  - Expected: peak − idle < 50 MB, and no OOM kill.
  - Repeat with a 200k × 500-character cache.
- [ ] **Step 5: Restore Redis maxmemory to 144mb**, delete the test workflow and caches, and write the numbers (idle, peak, durations) into `BIG-CACHE-REPORT.md`.
- [ ] **Step 6: Commit** `docs(acto): paged cache upload measured on dev at 512Mi`.
