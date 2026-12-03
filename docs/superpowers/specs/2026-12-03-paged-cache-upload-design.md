# Paged cache upload — design

Date: 2026-12-03 · Branch: feature/acto · Status: draft for approval

## Intent

BaseApi's pod memory must not grow with the size of a cache. Today every path that copies a whole cache from
Postgres to Redis (L2) first reads the entire cache into one `Dictionary<string,string>`
(`CacheItemsStore.ReadAllAsync`, one `SELECT` with no `LIMIT`) and then queues one Redis `SET` per item in a single
batch. Peak memory is N × (≈ 6·key chars + 2·value chars + 470 bytes): about 630 MB for 1M short artist names and
about 1.6 GB for 1M × 500-character values, against a 512Mi pod limit. The 11-27 live test needed BaseApi at 3Gi for
the first and 6Gi for the second.

This is decision I4 from the cache-items-append design. The user chose: **read in bounded batches, write each batch to
Redis, and drop it before reading the next.**

## Goals

- Every whole-cache copy to L2 holds at most one batch in BaseApi memory: **5,000 rows or 8,000,000 characters
  (key + value), whichever comes first**. The first row of a batch is always taken, so one 1,048,576-character value
  still makes progress.
- Peak extra memory during an upload is about 10–25 MB, independent of how many items the cache has.
- What ends up in L2 is unchanged: the root marker `[]`, the key set `…::keys`, one entry per item, and the
  `roots` field. Processors, Acto and the 422 `cacheUpload` contract do not change.
- A copy that dies partway is repaired by running the same operation again, as today.

## Non-goals

- **Redis memory.** Redis still holds the whole cache (1M short items ≈ 214 MB). An OOM there is still a 422
  `cacheUpload` reason `out of memory`.
- **No size pre-check or item budget.** The user ruled out a memory pre-check on 12-02. This change removes the need
  for one on the BaseApi side.
- **nginx's 60 s timeout and the 5 min starting marker** stay as they are; the 30 s total upload limit keeps a Start
  inside both.
- **Append, remove and the paged GET** are already bounded and do not change.
- **Live per-key edits** (`refresh-cache-items`, `ApplyCacheItemsAsync`) already scale with the keys sent and do not
  change.

## Anti-goals

- A running workflow seeing a cache that is empty, or missing keys it still has, at any moment during a refresh.
- Entries in Redis that no key set records. A record-less entry can never be cleaned up by delete or the next start.
- Starts that pass the 422 check while L2 holds something other than what the pages read.

## Approaches

| | How items are read | Trade-off |
|---|---|---|
| **A. Pages by key — chosen** | Each batch is its own short query: `key > @last ORDER BY key LIMIT n`, cut by the character budget. | Nothing in Postgres stays open while Redis is slow; a retry is simple. Pages can come from different snapshots; an edit made mid-upload is repaired by the start handler's version check (catch-up) and by the next refresh message, both of which already exist. |
| B. One streaming query | One `SELECT` in one transaction, flushing every 5,000 rows to Redis. | One snapshot, so always self-consistent. But a connection and transaction stay open for the whole upload, paced by Redis, and a retry starts over. |
| C. `OFFSET n LIMIT size` | Pages by index. | Postgres reads and discards the first n rows every page, so 1M rows in pages of 5,000 costs ≈ 100M row reads; pages shift on insert/delete. Rejected. |

The user picked **A** on 2026-12-03. B's extra consistency is already provided by the version check and the refresh
messages.

## Design

### 1. Reading: `CacheItemsStore.ReadBatchesAsync`

A new reader replaces `ReadAllAsync` (which is deleted, so nothing can fall back to it):

```
IAsyncEnumerable<IReadOnlyList<(string Key, string Value)>> ReadBatchesAsync(Guid cacheId, CancellationToken ct)
```

- Keyset by key, using the `(cache_id, key)` primary-key index, ascending.
- Each batch: at most **5,000 rows** (`CacheItemsStore.SliceSize`) and at most **8,000,000 characters**
  (`CacheRules.PageCharBudget`), the first row always taken. It reuses the same two-step cut as `PageAsync`: choose
  the rows from `key, char_length(key) + char_length(value)`, then read only those rows' values. This way Postgres
  never ships 5,000 large values to be thrown away.
- No `item_count`, no `Index` count and no `Next` probe: the reader stops when a batch comes back empty.
- Each batch is its own statement outside a transaction. A row added or removed between batches is simply seen or not
  seen, which the keyset cursor tolerates.
- The caller must not keep a batch after asking for the next one.

### 2. Writing one root: `L2ProjectionWriter.WriteCachePagedAsync`

One method writes a single cache root of one workflow from the batches. The Start upload, the catch-up and the full
refresh all use it. The order is what makes it safe to tear partway and rerun.

Given `workflowId`, `root` and a fresh run id `r` (a GUID):

1. `SET root "[]"`, the "was projected" marker, as today.
2. For each batch, two awaited round trips, names first (amended 2026-12-03 after the final review):
   - round trip 1: `SADD` its names to the **live key set** `…::keys` (the set grows as old ∪ new while this runs) and
     to a **run set** `…::keys:run:{r}`, with `EXPIRE` 15 min refreshed on every batch; the `SADD`s stay chunked by
     1,000 as in `QueueKeySet`;
   - round trip 2, only if every name command succeeded: `SET` each entry. A name refused by Redis (OOM under
     `noeviction`) therefore never leaves its entry written; a connection torn between the two leaves recorded names
     without entries, which is harmless;
   - both are awaited before the next page is read;
   - count the distinct non-empty names written, from the run-set `SADD` replies.
   Before step 3, `SCARD` of the run set must equal that count, or the run throws ("run set expired"): an expired run
   set recreated by a later page would otherwise make step 3 mark earlier pages' names stale.
3. `SDIFFSTORE …::keys:stale:{r}  …::keys  …::keys:run:{r}` (15 min TTL): the names the live set holds that this run did
   not write.
4. `SSCAN` the stale set in chunks of 1,000: for each chunk, `DEL` those entries and `SREM` them from the live key set.
5. `DEL` the run set and the stale set.
6. Return the number of names written (the count from step 2).

Why this order:

- **No gap for a running workflow.** Kept keys are overwritten in place, and removed keys go only after every new one is
  written. Processors look entries up by key, so they see old or new values but never "missing" for a key the
  cache still holds.
- **Nothing is unrecorded.** Every entry written is in the live key set the moment it is written, so a run torn at any
  point leaves nothing that delete or the next start cannot find. A torn run's leftover run/stale sets expire on
  their own.
- **Rerun repairs.** A rerun writes the full set again and recomputes the stale names against the live set, which now
  holds old ∪ partial-new. The result is the same end state. `DEL` and `SREM` of names already gone are harmless.
- **Legacy JSON roots.** A root still holding the pre-key-set JSON list (`ReadKeyNamesAsync` reads both) is migrated
  before step 1: its list names are `SADD`ed to the live key set in chunks, so step 3 sees them. Writing the `[]`
  marker in step 1 then ends the legacy form for that root.

The key names `…::keys:run:{r}` and `…::keys:stale:{r}` cannot collide with an entry, since entry keys are
`Cache(root) + ":" + key` and a key never contains `:`. The workflow's delete and orphan sweeps must not count them as
entries.

Memory: one batch of strings plus its queued commands (≤ ~25 MB worst case at 8M characters), plus one `SSCAN` chunk.

Redis cost: during a run Redis also holds the run set, a second copy of the key names (about 1M × ~70 bytes ≈ 70 MB at
1M items), until step 5. *Claude's call:* this is accepted. The alternative, checking each live name against Postgres,
makes the verify count race with concurrent edits.

### 3. Start upload (`StartCacheUploader` + `WriteCachesAsync`)

`WriteCachesAsync` is replaced by an orchestrated sequence. Its per-root fault reporting is kept.

1. Read the versions (`xmin`) first, unchanged.
2. Read the previous `roots`. **`HSET roots` = previous ∪ new.** Every root about to be written is recorded before its
   first entry exists, so a torn Start never leaves a root that delete cannot find.
3. For each bound cache in ref order: `WriteCachePagedAsync`. A Redis **server** reply error (`OOM…`, anything else)
   fails that root (`out of memory` / `refused`) and moves on to the next root. A connection fault, Redis timeout or
   cancellation propagates, as today.
4. Delete each **dropped** root (in previous, not in new): `SSCAN` its key set in chunks → `DEL` entries; then
   `DEL` the key set and the marker. Legacy JSON roots: the listed names are deleted too.
5. `HSET roots` = new.
6. Verify each root, unchanged rule: the marker exists, and `SCARD` of the live key set = the names that root's run
   wrote. `expected` and `written` in the failure entry come from these two numbers.
7. Any failure → 422 `cacheUpload` with every failed cache, as today; otherwise return the versioned refs.

Steps 4–5 run even when there are no refs, as today ("aligns away the previous start's leftovers").

**Timeout: 30 s total, unchanged (user, 2026-12-03).** `StartCacheUploadOptions.Timeout` (30 s) still bounds the whole
upload. That keeps it well inside the starting marker's 5 min TTL (`WorkflowRunGuard.StartingTtl`) and nginx's 60 s
default on `/api/`, so neither needs changing. On 11-27 a 1M-item Start went live in 4.3 s; paging adds about 200 round
trips. One change: the database page reads are now interleaved with the writes, so they now count against the 30 s
too (before, the whole-cache read ran first, outside it). A cache too big for 30 s fails `timed out` for every root
not yet verified, as today. A failed root's `expected` count, when its pages were never read, comes from
`caches.item_count`.

### 4. Catch-up in the start handler

`StartOrchestrationHandler.cs:218`: when a cache's version moved since the upload, call `WriteCachePagedAsync` for that
root instead of `ReadAllAsync` + `WriteCacheAsync`. It still writes only a root recorded in `roots`, and still logs
"not caught up" otherwise.

### 5. Full refresh (`RefreshCacheHandler`)

Today it reads the cache once and writes it to every live bound workflow. Now:

- Find the target workflows first (bound, live, not deleting, root recorded in `roots`).
- For each target, `WriteCachePagedAsync`. Each target re-reads the pages. *Claude's call:* the simpler loop is chosen
  over reading each page once and fanning it out to all targets. A cache is rarely bound to more than one live
  workflow, and the fan-out would need N run sets advancing in lockstep.
- Message handlers are serialized: one BaseApi replica, prefetch 1, `ConsumerDispatchConcurrency` 1
  (`RabbitMqConnection.cs:157`). So two full refreshes of one root never overlap. The unique run id keeps an overlap
  safe anyway (each run diffs against its own run set; the last to finish decides the stale names).

### 6. `PUT /caches/{id}/items` (replace everything)

The new list is already bounded by the 30 MB body. Memory today comes from loading every existing row as a tracked EF
entity (`CacheService.cs:75`, `Include(c => c.Items)` + `CacheItems.Apply`). Replace that with SQL in one transaction:

1. `SELECT … FOR UPDATE` on the cache row, as today; validate as today (duplicate keys refused by name).
2. Stamp `updated_at` / `updated_by`, which moves `xmin`, as `CacheItemsStore` already does.
3. Upsert the sent items in 5,000-row slices (`UpsertSql`, unchanged rows not rewritten).
4. Delete every stored row whose key is not in the sent list. *Builder's call* on how, with one constraint: it must not
   be O(stored × sent). For example, unnest the sent keys into a temp table (`ON COMMIT DROP`) and
   `DELETE … WHERE NOT EXISTS`, rather than `NOT (key = ANY(@keys))` over a big array parameter.
5. `item_count` = the number of distinct sent keys.
6. Commit, then `SendFullAsync` as today; the response is the cache read DTO (`itemCount`, no items), as today.

`CacheItems.Apply` and its EF diff are deleted if nothing else uses them (create may still; builder checks).

### 7. Workflow delete (`WorkflowRunGuard.EndDeleteAsync`)

Today it `SMEMBERS` each root's whole key set into one `DEL` array (≈ 100+ MB of names at 1M). Change it to the same
chunked delete as Start step 4: `SSCAN` in chunks → `DEL` entries, then the set and the marker. *Claude's call:* this is
in scope, because it is the last path that holds a whole cache's names in BaseApi memory.

### 8. Removed

- `StartOrchestrationHandler.cs:283`, the old-message fallback that reads inline caches with `ReadAllAsync`, and
  `L2ProjectionWriter.WriteAsync` (both halves in one batch), which only it uses. They were listed to go after one
  release on 12-02. BaseApi runs only on dev (user, 2026-12-03), and messages from before that deploy have drained
  there, so the removal is safe in this change.
- `CacheItemsStore.ReadAllAsync`, `L2ProjectionWriter.WriteCacheAsync` (the single-batch version) and
  `FindOwnLeftoversAsync`'s whole-dictionary diff.

## Constraints

- Same L2 key layout. `L2ProjectionKeys` gains two builders: the run set and the stale set.
- Rolling deploy: BaseApi is one replica. An old pod's single-batch write and a new pod's paged write produce the
  same end-state format, so no ordering is required beyond the usual (BaseApi before Acto; Acto is untouched here).
- dev limits stay: BaseApi 512Mi, Postgres 256Mi, Redis 144mb (`noeviction`).

## Acceptance

1. **Memory.** On dev at the default **512Mi**, with Redis temporarily raised to 700mb as in the 11-27 test:
   - Start of a workflow bound to the 1M short-artist cache succeeds and verifies.
   - A full refresh of it while running succeeds.
   - BaseApi's container working set rises by less than 50 MB over its idle level during each.
   - Then the same with a 200k × 500-character cache (≈ 200 MB in Redis).
2. **Correctness.** Unit and integration tests in `tests/BaseApi.Tests`:
   - `ReadBatchesAsync` returns every row exactly once, cuts at 5,000 rows and at 8M characters, and lets a single
     1,048,576-character value through alone.
   - `WriteCachePagedAsync`: added, kept, changed and removed keys end right. A run torn after k batches (fake
     writer), then rerun, ends identical to a clean run, with no entry outside the key set. A running reader sees no
     missing kept key at any batch boundary.
   - Start: dropped roots fully deleted; `roots` = new; a torn Start leaves every written root recorded in `roots`.
   - `PUT …/items`: replace with additions, overwrites and removals; `item_count` correct; refresh sent.
   - Delete: chunked removal leaves no key of the workflow behind.
   - Existing suites (`StartCacheUploaderTests`, `StartGatesTests`, `StartOrderTests`, `CacheProjectionWriteTests`,
     `CacheRefreshWriteTests`, `RefreshCacheHandlerTests`, `CacheItemsUpdateTests`, `CacheKeySetWriteTests`) pass,
     adjusted only where they named the removed methods.
3. **Timeout.** A staged slow upload that passes 30 s in total fails `timed out` for every root not yet verified,
   with nothing sent. The 1M short-artist Start in acceptance 1 finishes inside 30 s, through Acto and nginx.
4. **Live e2e.** `src/Acto/e2e/regression/22-start-cache-upload-live.spec.ts` still passes, including test 5 (Redis
   OOM → 422 `out of memory`).

## Left to the builder

- The exact `IAsyncEnumerable` shape.
- Run/stale set TTL value (15 min suggested) and the `SSCAN` `COUNT` hint.
- The SQL form of the replace's delete step (section 6), within its constraint.
- Whether `CacheItems.Apply` survives for create.
- How to measure the working set in acceptance 1 (the container-memory metrics from `02c92334` are on dev).
