# Analyst Light Agent Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Replace the BIT-gated, staged Analyst with a light agent that, for one target workflow, seeds suspicions deterministically, lets the model investigate them over time spans it chooses, and reports proven / still-proven / open / resolved / disproved suspicions plus rule breaks — carrying memory across runs in Elasticsearch.

**Architecture:** Approach A — slim `src/Processor.Analyst` in place. Code does every read (panel queries, Redis graph + health, ES lineage, memory) and every deterministic judgement (rule breaks, burst/trend flags, citation checks, expiry, projection checks). The model runs in one light tool loop and only decides what to suspect, where to look, and when a suspicion is proven or disproved. `Bit/`, `Loop/`, `ContractPrompt.cs`, `Tools/` and the run-context sources are deleted.

**Tech Stack:** .NET 8, C#, xUnit (MTP runner), StackExchange.Redis, Elasticsearch HTTP (`_search`, ES|QL `/_query`, `_doc` with `if_seq_no`), Prometheus `query_range`, Kimi via the existing `IAnalystModel`.

**Spec:** `docs/superpowers/specs/2026-11-28-analyst-light-agent-design.md`

## Global Constraints

- Payload is `{ "targetWorkflowId": "<uuid>" }` only; `additionalProperties: false`, camelCase.
- The model never produces a number: a conclusion may cite only reading ids minted by code in this run; memory/old reports are never evidence.
- Compiled limits (my calls, spec §10): `MaxTurns = 30`, `MaxTokens = 300_000`, `WallClock = 240 s`. Must stay below the monitor cron interval (`0 */5 * * * *`, 300 s).
- Exhausting a limit is **not** a failed step: unresolved suspicions are reported as open. Only model unreachable, every source unreachable, or a null payload fail the step.
- Memory index `skp-analyst-memory`; documents keyed by entry id (`Guid`, "D"), scoped by `targetWorkflowId`; retention 30 days (deleted at run start by `_delete_by_query`); open suspicion expires after 12 runs or 24 h; behaviour expires 72 h after its last confirmation. Proven entries never expire.
- Memory unreachable → run fresh, log a warning, never fail. Memory writes use `if_seq_no`/`if_primary_term`; on 409 re-read and re-apply once, then log and skip.
- Prometheus ops queries are narrowed with `processorId=~"{{PROCESSORS}}"` (the graph's processor ids, `|`-joined); framework-wide panels (orchestrator) carry no placeholder.
- Lineage calls are capped at 200 executions; "an input" is one execution (`attributes.ExecutionId`).
- No `JsonSchema.FromText` per call anywhere in the Analyst (schema-registry leak, 71d24b17).
- Report sent with `SendToPostAsync`; entry-step dispatch mints its executionId as today (`executionId == Guid.Empty ? NewExecutionId() : executionId`). Every memory document and the report carry `correlationId` (`BaseProcessor.CorrelationId`) and `executionId`.
- No external readers of `analyst-finding`: switch straight to the new `analyst-report` schema.
- Tests: `src/tests/BaseApi.Tests/Analyst/`. Runner is MTP: `--filter-class`, not `--filter`. If App Control blocks the freshly built DLL (0x800711C7), use `tools/analyst-test.sh` (Task 1), which runs the suite in `mcr.microsoft.com/dotnet/sdk:8.0-bookworm-slim`.
- Known pre-existing failures to ignore: `Console.StartupPreflightServiceTests.EndsSilentlyOnCancellation`, `Console.QueueDepthTests.BothInstrumentsUseAnAnnotationUnitRatherThanOne`, 4 `FfmpegAudioTranscoderTests`.
- Commit only the files each task names; the user has unrelated uncommitted edits (e.g. `src/Processor.Analyst/Bit/RehearsalGraph.cs`, `k8s/43-processor-analyst.yaml`) — Task 10 deletes `Bit/`; ask the user before discarding their `RehearsalGraph.cs` edit.

## Review Focus

1. **Every source down at once vs one source down** — one unreachable source must be recorded on the report as unavailable and the run continue; only all of ES, Prometheus and Redis unreachable fails the step. Test in Task 9.
2. **The model cites a reading id from memory or invents one** — the conclusion is rejected and the suspicion stays open with the rejection noted; the model is told why. Test in Task 9.
3. **Two overlapping runs update the same suspicion** — the second write gets 409, re-reads, re-applies; no duplicate entry. Test in Task 7.
4. **A workflow that is not running / has no projection** — report it as rule break #16 and still investigate ES history; never crash on a null graph. Test in Task 4.
5. **A proven suspicion the model never mentions this run** — it stays proven (not expired, not dropped) and appears under "still proven" with `lastExamined` unchanged and a note that it was not re-examined. Test in Task 8.

---

## File Structure

```
src/Processor.Analyst/
  AnalystConfig.cs                 MODIFY  record AnalystConfig(Guid TargetWorkflowId)
  AnalystReport.cs                 CREATE  report document (replaces AnalystFinding.cs)
  AnalystProcessor.cs              REWRITE wire sources → seeds → agent → memory → send
  ProcessorHost.cs                 MODIFY  DI for the new parts; drop BIT/loop
  AgentLimits.cs                   CREATE  compiled limits
  Readings/ReadingLedger.cs        CREATE  mints reading ids, checks citations
  Panels/PanelRegistry.cs          MODIFY  {{PROCESSORS}} placeholder; panels for spec §7
  Panels/IPanelReader.cs, PanelTypes.cs, LivePanelReader.cs,
  Panels/ElasticPanelSource.cs, PrometheusPanelSource.cs   MODIFY  PanelScope, no `history`
  Health/RedisHealthSource.cs      CREATE  replicas + liveness + workflow state
  Lineage/ElasticLineageSource.cs  CREATE  ES|QL lineage + concentration
  Seeds/SeedFlags.cs               CREATE  rule breaks + burst/trend statistics (pure)
  Memory/MemoryEntry.cs            CREATE  entry types
  Memory/ElasticMemoryStore.cs     CREATE  ensure index, recall, upsert w/ concurrency, retention
  Memory/MemoryLifecycle.cs        CREATE  state transitions, expiry, projection checks (pure)
  Agent/AgentTools.cs              CREATE  tool specs + input binding
  Agent/AgentPrompt.cs             CREATE  compiled system prompt
  Agent/AgentLoop.cs               CREATE  the light loop
  Graph/GraphRenderer.cs, L2WorkflowGraphSource.cs, RunningGraph.cs   KEEP
  Model/*                          KEEP
  Bit/, Loop/, Tools/, ContractPrompt.cs, AnalystFinding.cs,
  Graph/GraphLayers.cs, Graph/RunContext*.cs, Graph/ElasticRunContextSource.cs   DELETE (Task 10)
src/tests/BaseApi.Tests/Schemas/analyst-config.json   REWRITE (v3)
src/tests/BaseApi.Tests/Schemas/analyst-report.json   CREATE  (replaces analyst-finding.json)
tools/analyst-test.sh                                 CREATE
```

---

### Task 1: Reading ledger and the test helper

**Files:**
- Create: `src/Processor.Analyst/Readings/ReadingLedger.cs`, `tools/analyst-test.sh`
- Test: `src/tests/BaseApi.Tests/Analyst/ReadingLedgerTests.cs`

**Interfaces:**
- Produces:
  - `internal sealed record Reading(string Id, string Source, string Subject, DateTimeOffset From, DateTimeOffset To, string ValueJson)` — `Source` ∈ `"elastic" | "prometheus" | "redis" | "lineage"`; `Subject` is a panel id, `"health"`, `"graph"` or `"lineage:<stepId>"`.
  - `internal sealed class ReadingLedger { Reading Add(string source, string subject, DateTimeOffset from, DateTimeOffset to, string valueJson); IReadOnlyList<string> Unknown(IEnumerable<string> citedIds); Reading? Find(string id); IReadOnlyList<Reading> All { get; } }`
  - Ids are `r1`, `r2`, … in mint order, per ledger (one ledger per run).

- [ ] **Step 1: Write the failing tests** — `IdsAreMintedInOrder` (`Add`×2 → `"r1"`, `"r2"`); `UnknownReturnsOnlyIdsNotMinted` (`Unknown(["r1","r9","mem-3"])` → `["r9","mem-3"]`); `FindReturnsTheReading` (round-trips `ValueJson`).
- [ ] **Step 2: Create `tools/analyst-test.sh <FilterClass>`** — tars `src nugets vendor tools kibana global.json Directory.Build.props Directory.Packages.props NuGet.config SK_P.sln .config .editorconfig` (excluding `bin obj node_modules`) into the SDK 8 container, builds `src/tests/BaseApi.Tests`, runs `dotnet bin/Debug/net8.0/BaseApi.Tests.dll --filter-class "$1"` under `bash -o pipefail`, uses `MSYS_NO_PATHCONV=1`.
- [ ] **Step 3: Run** `bash tools/analyst-test.sh BaseApi.Tests.Analyst.ReadingLedgerTests` — Expected: FAIL (type missing).
- [ ] **Step 4: Implement `ReadingLedger`.**
- [ ] **Step 5: Run again** — Expected: 3 passed.
- [ ] **Step 6: Commit** `feat(analyst): reading ledger mints ids the model may cite`

---

### Task 2: Panel scope — workflow + processors, model-chosen range

**Files:**
- Modify: `src/Processor.Analyst/Panels/IPanelReader.cs`, `PanelTypes.cs`, `LivePanelReader.cs`, `ElasticPanelSource.cs`, `PrometheusPanelSource.cs`, `PanelRegistry.cs`
- Modify: `src/tests/BaseApi.Tests/Analyst/FixturePanelReader.cs`, `PanelRegistryTests.cs`, `PanelTrustTests.cs`
- Delete: `src/tests/BaseApi.Tests/Analyst/HistoryReadTests.cs`

**Interfaces:**
- Produces:
  - `internal sealed record PanelScope(Guid WorkflowId, IReadOnlyList<Guid> ProcessorIds)` (Task 3 appends `IReadOnlyList<Guid> EntryStepIds`)
  - `IPanelReader.ReadAsync(string panelId, PanelScope scope, TimeRange range, CancellationToken ct) : Task<PanelReading>` (the `history` flag and `targetWorkflowId` parameter are removed; step/bucket always from `ComputeStep(range)` / `BucketFor(range)`, ≤ 48 buckets).
  - `IPanelReader.All : IReadOnlyList<PanelDescriptor>` (for the tool description).
  - `PrometheusPanelSource` substitutes `{{PROCESSORS}}` with `string.Join("|", ids.Select(i => i.ToString("D")))`; empty list → the panel returns `PanelTrust(false,false,false)` with `ValueJson = "{\"skipped\":\"no processors in scope\"}"` and no HTTP call.

- [ ] **Step 1: Write failing tests** in `PanelRegistryTests`: `EveryOpsPanelExceptOrchestratorCarriesTheProcessorsPlaceholder` (every `Layer=="ops"` panel whose id does not start with `orchestrator-` contains `processorId=~"{{PROCESSORS}}"`); `NoPanelCarriesTheHistoryNotion` (no `PanelDefinition.Description` contains "since-start"). In a new `PanelScopeTests`: `ProcessorsAreJoinedIntoTheRegex` (a fake `HttpMessageHandler` captures the URL; scope with two ids → decoded query contains `processorId=~"<id1>|<id2>"`); `NoProcessorsSkipsWithoutCallingPrometheus` (handler call count 0, `Trust.SeriesPresent == false`).
- [ ] **Step 2: Run** `bash tools/analyst-test.sh BaseApi.Tests.Analyst.PanelScopeTests` — Expected: FAIL.
- [ ] **Step 3: Implement** the signature change through reader, sources and `FixturePanelReader`; add `{{PROCESSORS}}` to the existing ops queries (`queue-wait`, `produce-duration`, `consumer-duration-mean`, `processor-liveness`, `dead-letter-depth`, `refused-messages`).
- [ ] **Step 4: Run** `PanelScopeTests` and `PanelRegistryTests` — Expected: PASS.
- [ ] **Step 5: Commit** `refactor(analyst): panels read a workflow+processor scope over the model's range`

---

### Task 3: Panels for every bad thing in spec §7

**Files:**
- Modify: `src/Processor.Analyst/Panels/PanelRegistry.cs`
- Test: `src/tests/BaseApi.Tests/Analyst/PanelRegistryTests.cs`

**Interfaces:**
- Produces new panel ids (copy each query from the named Grafana panel in `grafana/dashboards/skp-processor.json` / `skp-orchestrator.json`, replacing the `$processorId` variable with `{{PROCESSORS}}`): `queue-depth` ("Queue depth by queue"), `queue-consumers` ("Consumers attached by queue"), `restarts` ("Restarts"), `gate-open` ("Gate open and trips by replica"), `not-acked` ("Not acked (range)"), `produce-faults` ("Produce faults (range)"), `memory-vs-limit` ("Container memory vs limit"), `orchestrator-leader` ("Leader by replica"), `orchestrator-hydration` ("Hydration admitted by replica"), and business `entry-throughput` (ES date-histogram of `attributes.Result` records where `attributes.StepId` is an entry step — `{{ENTRY_STEPS}}` placeholder, terms filter — bucketed by `BucketFor`).
- `PanelScope` gains `IReadOnlyList<Guid> EntryStepIds`.

- [ ] **Step 1: Write failing test** `EverySpecBadThingHasAPanel` asserting the registry ids include all of: `step-outcomes, step-failures, entry-throughput, dead-letter-depth, queue-consumers, queue-depth, memory-vs-limit, restarts, gate-open, not-acked, produce-faults, queue-wait, consumer-duration-mean, orchestrator-leader, orchestrator-hydration`; and `EveryPrometheusPanelNamesARealMetric` checking each ops query contains one of the `pipeline_*` metric names used in the source Grafana panel.
- [ ] **Step 2: Run** — FAIL.
- [ ] **Step 3: Add the panels**; verify each metric exists live: `curl -s 'localhost:19090/api/v1/label/__name__/values'` (port-forward Prometheus) contains every metric named.
- [ ] **Step 4: Run** `PanelRegistryTests` — PASS.
- [ ] **Step 5: Commit** `feat(analyst): panels for every bad thing the agent watches`

---

### Task 4: Redis health and workflow state

**Files:**
- Create: `src/Processor.Analyst/Health/RedisHealthSource.cs`
- Test: `src/tests/BaseApi.Tests/Analyst/RedisHealthSourceTests.cs`

**Interfaces:**
- Consumes: `IWorkflowGraphSource.ReadAsync` (graph + `Live`), `L2ProjectionKeys.ProcessorInstances/PerInstance`, `ReplicaLivenessClassifier.Classify(string?, DateTime)`.
- Produces:
  - `internal sealed record ReplicaState(string InstanceId, ReplicaLiveness Liveness, IReadOnlyDictionary<string,string> Summary)`
  - `internal sealed record ProcessorHealth(Guid ProcessorId, string? Name, IReadOnlyList<ReplicaState> Replicas, bool AnyHealthy)`
  - `internal sealed record HealthSnapshot(DateTimeOffset At, bool WorkflowLive, bool ProjectionPresent, IReadOnlyList<ProcessorHealth> Processors, string? Unavailable)`
  - `internal interface IHealthSource { Task<HealthSnapshot> ReadAsync(GraphBriefing graph, CancellationToken ct); }`; `RedisHealthSource(IConnectionMultiplexer redis, TimeProvider clock) : IHealthSource`. Never throws for Redis faults: sets `Unavailable`.

- [ ] **Step 1: Write failing tests** against an in-memory fake of the two Redis reads (wrap the reads behind `internal interface IHealthReads { Task<string[]> Instances(Guid p); Task<string?> Entry(Guid p, string i); }` so tests need no Redis): `AHealthyReplicaMakesTheProcessorHealthy`; `AStaleEntryIsNotHealthy` (timestamp older than 2×interval); `AFailedSchemaCheckIsKeptInTheSummary` (`configSchema: "FAILURE"` survives into `Summary`); `AMissingProjectionIsReportedNotThrown` (`GraphBriefing.Missing("…")` → `ProjectionPresent == false`, `Processors` empty); `ARedisFaultSetsUnavailable`.
- [ ] **Step 2: Run** — FAIL.
- [ ] **Step 3: Implement** `RedisHealthSource` + the `IHealthReads` Redis adapter.
- [ ] **Step 4: Run** `RedisHealthSourceTests` — PASS.
- [ ] **Step 5: Commit** `feat(analyst): read processor health and workflow state from L2`

---

### Task 5: Lineage and concentration

**Files:**
- Create: `src/Processor.Analyst/Lineage/ElasticLineageSource.cs`
- Test: `src/tests/BaseApi.Tests/Analyst/ElasticLineageSourceTests.cs`

**Interfaces:**
- Produces:
  - `internal sealed record LineageRequest(Guid WorkflowId, Guid StepId, string Result, TimeRange Range)` — `Result` ∈ `Failed|Cancelled`.
  - `internal sealed record ExecutionTrail(Guid ExecutionId, IReadOnlyList<(Guid StepId, string Result, DateTimeOffset At)> Steps)`
  - `internal sealed record LineageSummary(int Executions, int Capped, double TopReasonShare, int DistinctReasons, IReadOnlyList<(string Reason, int Count)> Reasons, IReadOnlyList<ExecutionTrail> Sample)` — `Capped` = executions beyond 200 not traced; `Reasons` are normalized (GUIDs → `#`, digit runs → `#`) and ordered by count desc; `Sample` ≤ 10 trails.
  - `internal sealed class ElasticLineageSource(HttpClient http) { Task<LineageSummary> TraceAsync(LineageRequest r, CancellationToken ct); internal static string Normalize(string reason); }` — ES|QL in the style of `Processor.Napole/ElasticTrailSource.cs`: first the failing executions (processor-side records carry `Reason`), `LIMIT 200`; then their orchestrator step records `WHERE attributes.ExecutionId IN (…)`. Throws `PanelUnavailableException("lineage", …)` on transport failure.
  - `Task<int> UnfinishedAsync(Guid workflowId, TimeRange range, TimeSpan olderThan, CancellationToken ct)` — executions whose entry record is in `range`, older than `olderThan` (my call: 30 min), with no `BranchEnds`/final outcome record (spec §7 #4).
  - `Task<IReadOnlyList<(string Reason, DateTimeOffset FirstSeen, int Count)>> ReasonsAsync(Guid workflowId, TimeRange range, CancellationToken ct)` — normalized failure reasons with first-seen time (spec §7 #5).

- [ ] **Step 1: Write failing tests** — `UnfinishedCountsOnlyExecutionsOlderThanTheCutoff` (canned rows: 3 entered, 1 finished, 1 too young → 1); `ReasonsAreNormalizedWithFirstSeen`; `NormalizeStripsIdsAndNumbers` (`"input failed its schema 85f9c137-e254-4e3e-acc6-63b7e6f5c3cc — 3 errors"` → `"input failed its schema # — # errors"`); `ConcentrationIsTheTopReasonsShare` (parse a canned ES|QL response of 4 executions, 3 same reason → `TopReasonShare == 0.75`, `DistinctReasons == 2`); `MoreThan200IsCappedAndCounted` (count row says 260 → `Capped == 60`).
- [ ] **Step 2: Run** — FAIL.
- [ ] **Step 3: Implement**; parse via the same row shape as `ElasticPanelSource.ParseEsqlRows`.
- [ ] **Step 4: Run** — PASS. Then live spot check: port-forward ES (19200) and run a throwaway console call for the chain's expander step (`split-archiveexpander`) over the last 24 h; expect non-zero `Executions`.
- [ ] **Step 5: Commit** `feat(analyst): trace failing executions and measure concentration`

---

### Task 6: Seed flags — rule breaks and burst/trend statistics

**Files:**
- Create: `src/Processor.Analyst/Seeds/SeedFlags.cs`
- Test: `src/tests/BaseApi.Tests/Analyst/SeedFlagsTests.cs`

**Interfaces:**
- Consumes: `PanelReading` (bucketed series in `ValueJson`), `HealthSnapshot`, `ReadingLedger`, and the unfinished-count and reasons readings from Task 5 (added to the ledger as `lineage:unfinished` and `lineage:reasons`).
- Produces:
  - `internal sealed record RuleBreak(int SpecItem, string What, string ReadingId)` — `SpecItem` is the spec §7 row number.
  - `internal sealed record Seed(string Kind, string Subject, string What, string ReadingId)` — `Kind` ∈ `burst|trend|projection`.
  - `internal static class SeedFlags { IReadOnlyList<RuleBreak> Rules(IReadOnlyDictionary<string, Reading> byPanel, HealthSnapshot health, string healthReadingId); IReadOnlyList<Seed> Statistics(IReadOnlyDictionary<string, Reading> byPanel); internal static bool IsBurst(double value, IReadOnlyList<double> buckets); internal static (double Slope, double R2) Fit(IReadOnlyList<double> buckets); internal static TimeSpan? TimeToLimit(double last, double limit, double slopePerBucket, TimeSpan bucket); }`
- Values pinned (my calls): burst = value ≥ max(5, 3 × median of the window's buckets); trend = ≥ 6 buckets, slope > 0 and R² ≥ 0.5; projection seeded when `TimeToLimit` ≤ 24 h. Rules: #4 `UnfinishedAsync` > 0 (passed in as a reading); #5 a reason whose `FirstSeen` is inside the last hour of the 6 h baseline (seed `Kind = "new-cause"`); #3 entry-throughput sum == 0 over the last 3 buckets; #6 dead-letter max > 0; #7 any queue consumers == 0; #10 restarts > 0; #11 gate-open min < 1; #12 not-acked or produce-faults > 0; #14 leader count ≠ 1 or hydration admitted == 0; #15 a processor with `AnyHealthy == false` or any replica summary value ≠ `SUCCESS`; #16 `WorkflowLive == false` or `ProjectionPresent == false`.

- [ ] **Step 1: Write failing tests** — `TheLive12ZBurstIsFlagged` (hourly fetcher failures `[4,0,0,0,0,0,96,0,0,0,0,243]` → `IsBurst(243, …)` true); `ASteadyFourAnHourIsNotABurst`; `AFlatSeriesIsNoTrend` (R² < 0.5); `AClimbingMemoryProjectsTimeToLimit` (`last=300Mi, limit=384Mi, slope=10Mi per 5 min` → ≈ 42 min); one test per rule (#3, #6, #7, #10, #11, #12, #14, #15, #16) and #4, #5 with a fixture reading that trips it and one that doesn't.
- [ ] **Step 2: Run** — FAIL.
- [ ] **Step 3: Implement** (pure functions; median and least-squares by hand, no new package).
- [ ] **Step 4: Run** `SeedFlagsTests` — PASS.
- [ ] **Step 5: Commit** `feat(analyst): deterministic rule breaks and burst/trend seeds`

---

### Task 7: Memory store in Elasticsearch

**Files:**
- Create: `src/Processor.Analyst/Memory/MemoryEntry.cs`, `src/Processor.Analyst/Memory/ElasticMemoryStore.cs`
- Test: `src/tests/BaseApi.Tests/Analyst/ElasticMemoryStoreTests.cs`

**Interfaces:**
- Produces:
  - `internal enum MemoryKind { Suspicion, Behaviour, Trend, Projection, HealthSnapshot, Report }`
  - `internal enum SuspicionState { Open, Proven, Resolved, Disproved, Expired }`
  - `internal sealed record MemoryEntry(Guid Id, MemoryKind Kind, Guid TargetWorkflowId, Guid MonitorWorkflowId, Guid CorrelationId, Guid ExecutionId, DateTimeOffset FirstSeen, DateTimeOffset LastExamined, SuspicionState? State, string Subject, string Summary, string? WhatWouldSettleIt, IReadOnlyList<string> EvidenceSummaries, int RunsOpen, DateTimeOffset? DueAt, bool? ProjectionHit, string? CitesLeadId)`
  - `internal sealed record Recalled(MemoryEntry Entry, long SeqNo, long PrimaryTerm)`
  - `internal interface IMemoryStore { Task<IReadOnlyList<Recalled>?> RecallAsync(Guid target, CancellationToken ct); Task<bool> UpsertAsync(MemoryEntry entry, Recalled? previous, Func<MemoryEntry, MemoryEntry>? reapply, CancellationToken ct); Task PruneAsync(DateTimeOffset olderThan, CancellationToken ct); }` — `RecallAsync` returns **null** when ES is unreachable (caller runs fresh); recalls non-final suspicions plus behaviours/trends/projections and the last `Report`, newest first, ≤ 200.
  - `ElasticMemoryStore(HttpClient http, ILogger<ElasticMemoryStore> log) : IMemoryStore`; index `skp-analyst-memory` created on first use with an explicit mapping (`keyword` for ids/kind/state/subject, `date` for times, `text` for summary).

- [ ] **Step 1: Write failing tests** (fake `HttpMessageHandler`): `AnUnreachableIndexRecallsNull`; `AnUpdateSendsSeqNoAndPrimaryTerm` (URL contains `if_seq_no=7&if_primary_term=1`); `AConflictReReadsAndReappliesOnce` (first PUT 409, GET returns seq 8, second PUT with `if_seq_no=8` succeeds; `reapply` invoked once); `ASecondConflictGivesUpWithoutThrowing` (returns false); `ANewEntryUsesOpTypeCreate` (`?op_type=create`); `PruneDeletesByQueryOlderThan30Days`.
- [ ] **Step 2: Run** — FAIL.
- [ ] **Step 3: Implement.**
- [ ] **Step 4: Run** `ElasticMemoryStoreTests` — PASS.
- [ ] **Step 5: Commit** `feat(analyst): memory index with optimistic concurrency`

---

### Task 8: Memory lifecycle — transitions, expiry, projection checks

**Files:**
- Create: `src/Processor.Analyst/Memory/MemoryLifecycle.cs`
- Test: `src/tests/BaseApi.Tests/Analyst/MemoryLifecycleTests.cs`

**Interfaces:**
- Consumes: `MemoryEntry`, `SuspicionState`, `ReadingLedger`.
- Produces:
  - `internal sealed record Conclusion(Guid? SuspicionId, string Subject, SuspicionState Verdict, string Reasoning, IReadOnlyList<string> CitedReadingIds, string? WhatWouldSettleIt, string? CitesLeadId)` — what the model submits (Task 9 binds it).
  - `internal static class MemoryLifecycle { static (MemoryEntry? Updated, string? Rejected) Apply(MemoryEntry? existing, Conclusion c, ReadingLedger ledger, RunIds ids, DateTimeOffset now); static IReadOnlyList<MemoryEntry> Age(IReadOnlyList<MemoryEntry> recalled, IReadOnlySet<Guid> examinedThisRun, RunIds ids, DateTimeOffset now); static MemoryEntry CheckProjection(MemoryEntry projection, Reading actual, DateTimeOffset now); }`
  - `internal sealed record RunIds(Guid Target, Guid Monitor, Guid CorrelationId, Guid ExecutionId)`
- Rules: `Proven/Disproved/Resolved` require `CitedReadingIds` non-empty and `ledger.Unknown(...)` empty, else `Rejected` names the unknown ids and the entry stays as it was; `Resolved` only from `Proven`; `Resolved/Disproved/Expired` are final (a conclusion against a final entry with the same id is rejected — the model must open a new one with `CitesLeadId`); `Open` increments `RunsOpen`. `Age`: non-examined `Open` → `Expired` when `RunsOpen ≥ 12` or `now - FirstSeen ≥ 24h`; behaviour → removed from recall set when `now - LastExamined ≥ 72h`; `Proven` untouched. `CheckProjection` sets `ProjectionHit` when `now ≥ DueAt`, hit = actual reading's last value within ±10% of the predicted limit or beyond it.

- [ ] **Step 1: Write failing tests** — `AProvenConclusionCitingAMemoryIdIsRejected` (`["mem-…"]` → `Rejected` contains it); `AProvenConclusionCitingFreshReadingsIsAccepted`; `ResolvedIsOnlyReachableFromProven`; `AFinalEntryCannotBeReopened`; `AnOpenSuspicionExpiresAfter12Runs`; `AnOpenSuspicionExpiresAfter24Hours`; `AProvenSuspicionNotExaminedStaysProven` (Review Focus 5); `AProjectionPastDueIsCheckedHitOrMiss`.
- [ ] **Step 2: Run** — FAIL.
- [ ] **Step 3: Implement** (pure).
- [ ] **Step 4: Run** `MemoryLifecycleTests` — PASS.
- [ ] **Step 5: Commit** `feat(analyst): suspicion lifecycle, expiry and projection checks`

---

### Task 9: The light agent loop

**Files:**
- Create: `src/Processor.Analyst/AgentLimits.cs`, `src/Processor.Analyst/Agent/AgentTools.cs`, `src/Processor.Analyst/Agent/AgentPrompt.cs`, `src/Processor.Analyst/Agent/AgentLoop.cs`
- Test: `src/tests/BaseApi.Tests/Analyst/AgentLoopTests.cs` (uses `ScriptedModel`, `FixturePanelReader`, fakes of `IHealthSource`, lineage, `IMemoryStore`)

**Interfaces:**
- Consumes: Tasks 1–8, `IAnalystModel`, `GraphRenderer.Render(GraphBriefing)`.
- Produces:
  - `internal static class AgentLimits { const int MaxTurns = 30; const int MaxTokens = 300_000; static readonly TimeSpan WallClock = TimeSpan.FromSeconds(240); const int MaxConclusionsPerRun = 20; }`
  - Tools (`AgentTools`, names are compiled constants, input schemas are JSON text parsed **once** into static fields): `read_panel {panelId, from, to}`; `trace_lineage {stepId, result, from, to}`; `read_health {}`; `read_graph {}`; `recall {}` (memory entries as leads, ids prefixed `mem-`); `conclude {suspicionId?, subject, verdict: open|proven|resolved|disproved, reasoning, citedReadingIds[], whatWouldSettleIt?, citesLeadId?}`; `finish {narrative}`. `from`/`to` are ISO-8601; code clamps them to `[now-30d, now]` and rejects `from ≥ to` as a tool error.
  - `internal sealed record AgentInput(RunIds Ids, PanelScope Scope, GraphBriefing Graph, HealthSnapshot Health, IReadOnlyList<RuleBreak> Rules, IReadOnlyList<Seed> Seeds, IReadOnlyList<Recalled>? Memory, ReadingLedger Ledger)`
  - `internal sealed record AgentOutcome(IReadOnlyList<MemoryEntry> Updated, IReadOnlyList<string> Rejections, string? Narrative, IReadOnlyList<string> UnavailableSources, bool LimitReached, int Turns, long InputTokens, long OutputTokens)`
  - `internal sealed class AgentLoop(IAnalystModel model, IPanelReader panels, ElasticLineageSource lineage, IHealthSource health, TimeProvider clock) { Task<AgentOutcome> RunAsync(AgentInput input, CancellationToken ct); }`
- Behaviour: first user turn = rendered graph + health summary + rule breaks + seeds (each with its reading id) + recalled memory marked "leads, not evidence". Every successful read is added to the ledger and its id returned in the tool result. `conclude` goes through `MemoryLifecycle.Apply`; a rejection is returned to the model as a tool error naming the bad ids. A `PanelUnavailableException` is a tool error and the source is added to `UnavailableSources`; the loop continues. Ends on `finish`, or on any limit (`LimitReached = true`, narrative = null). Model transport failure throws `FailedException`.
- `AgentPrompt.System` — compiled text stating: the job (suspect → investigate → prove/disprove, noise may become a suspicion); choose time spans yourself; memory and old reports are leads, never evidence; cite only reading ids returned this run; Prometheus is framework-wide, tie it to this workflow only through this workflow's ES data; the narrative states conclusions, never describes panels; no severity, no recommendations.

- [ ] **Step 1: Write failing tests** — `AReadReturnsAReadingIdTheModelCanCite` (script: `read_panel` → `conclude proven` citing `r?` from the result → `Updated` has a `Proven` entry); `CitingAMemoryIdIsRejectedAndTheSuspicionStaysOpen` (Review Focus 2: tool error text contains `mem-`, no `Proven` entry); `ATimeSpanIsTheModelsChoice` (`FixturePanelReader.Requests` records the exact from/to the model sent); `OneSourceDownContinues` (Review Focus 1: Prometheus fixture `Failing` → tool error, `UnavailableSources == ["prometheus"]`, loop reaches `finish`); `HittingMaxTurnsIsNotAFailure` (31 reads, no finish → `LimitReached`, no exception); `TheFirstTurnMarksMemoryAsLeads` (`ScriptedModel.Received[0]` transcript text contains "leads, not evidence"); `ToolSchemasAreParsedOnce` (call the binder 1,000 times; `SchemaRegistry.Global` registration count unchanged — mirror `ProcessorJsonSchemaValidatorMemoryTests`).
- [ ] **Step 2: Run** `bash tools/analyst-test.sh BaseApi.Tests.Analyst.AgentLoopTests` — FAIL.
- [ ] **Step 3: Implement** `AgentLimits`, `AgentTools`, `AgentPrompt`, `AgentLoop`.
- [ ] **Step 4: Run** — PASS.
- [ ] **Step 5: Commit** `feat(analyst): light agent loop over code-minted readings`

---

### Task 10: Report, config, processor wiring, and removal of the old Analyst

**Files:**
- Create: `src/Processor.Analyst/AnalystReport.cs`, `src/tests/BaseApi.Tests/Schemas/analyst-report.json`, `src/tests/BaseApi.Tests/Analyst/AnalystReportSchemaTests.cs`
- Modify: `src/Processor.Analyst/AnalystConfig.cs`, `AnalystProcessor.cs`, `ProcessorHost.cs`, `appsettings.json` (add `Analyst:Memory:ElasticBaseUrl` defaulting to the panels' ES URL), `src/tests/BaseApi.Tests/Schemas/analyst-config.json`, `src/tests/BaseApi.Tests/Analyst/AnalystConfigSchemaTests.cs`, `AnalystProcessorTests.cs`, `AnalystHostTests.cs`, `AnalystOpensItsOwnLineageTests.cs`
- Delete: `src/Processor.Analyst/Bit/`, `Loop/`, `Tools/`, `ContractPrompt.cs`, `AnalystFinding.cs`, `Graph/GraphLayers.cs`, `Graph/RunContext.cs`, `Graph/RunContextRenderer.cs`, `Graph/ElasticRunContextSource.cs`; tests `BitPromptTests, GroundTruthRehearsalTests, PreflightBitQuorumTests, PreflightBitTests, PromptHashTests, PromptStructureTests, RehearsalFixtureTests, ReplayFixtures, StageAssertionsTests, InvestigationLoopTests, ToolCatalogTests, GraphLayersTests, RunContextSourceTests, RunContextTests, AnalystScript, AnalystFindingSchemaTests`, `Live/AnalystBitLiveTests, Live/AnalystGroundTruthLiveTests, Live/AnalystReplayCapture, Live/AnalystReplayScenarios`, `Schemas/analyst-finding.json`, `Analyst/Fixtures/replay/**` and the csproj item for it.

**Interfaces:**
- Consumes: everything above.
- Produces:
  - `public sealed record AnalystConfig(Guid TargetWorkflowId) : ProcessorConfig`
  - `internal sealed record ReportItem(Guid SuspicionId, string Subject, string State, string Reasoning, DateTimeOffset FirstSeen, DateTimeOffset LastExamined, IReadOnlyList<Reading> Evidence, string? WhatWouldSettleIt, bool ReexaminedThisRun)`
  - `internal sealed record AnalystReport(FindingTarget Target, Guid CorrelationId, Guid ExecutionId, DateTimeOffset At, IReadOnlyList<TimeRange> SpansExamined, string? Narrative, IReadOnlyList<ReportItem> Proven, IReadOnlyList<ReportItem> StillProven, IReadOnlyList<ReportItem> Open, IReadOnlyList<ReportItem> Resolved, IReadOnlyList<ReportItem> Disproved, IReadOnlyList<ReportItem> Expired, IReadOnlyList<RuleBreak> RuleBreaks, IReadOnlyList<string> UnavailableSources, bool LimitReached, ReportUsage Usage)` with `static byte[] Serialize(AnalystReport)` (camelCase); `ReportUsage(int Turns, long InputTokens, long OutputTokens, int ElapsedSeconds)`; `FindingTarget(Guid WorkflowId, string? Name)` moves here.
  - `AnalystProcessor.ProcessAsync` order: null config → `FailedException`; build `RunIds` (monitor = the protected `WorkflowId`, `CorrelationId`, minted executionId); read graph → scope (processor ids from `Steps`, entry step ids); health; memory prune + recall (null → fresh); read every registry panel over the last 6 h (the seed baseline; my call), plus `UnfinishedAsync` and `ReasonsAsync` over the same span, into the ledger; `SeedFlags`; `AgentLoop.RunAsync`; `MemoryLifecycle.Age` + projection checks; upsert every changed entry plus a `HealthSnapshot` and a `Report` entry; build and send the report. All three of ES, Prometheus and Redis unavailable → `FailedException("no evidence source reachable")`.
  - `analyst-config.json` v3: one required property `targetWorkflowId` (uuid pattern kept), `additionalProperties: false`. `analyst-report.json`: mirrors `AnalystReport`, `additionalProperties: false` at every object level.

- [ ] **Step 1: Ask the user** whether their uncommitted edit to `src/Processor.Analyst/Bit/RehearsalGraph.cs` may be discarded (the folder is deleted). Proceed only on yes.
- [ ] **Step 2: Write failing tests** — `AnalystConfigSchemaTests`: `TheSchemaDescribesTheConfigRecord` (`ConfigSchemaConformance.Check(typeof(AnalystConfig), …)` empty), `OnlyTargetWorkflowIdValidates`, `TheOldPromptFieldIsRejected`; `AnalystReportSchemaTests`: `ASerializedReportValidatesAgainstTheSchema` (build one with an item in every section); `AnalystProcessorTests`: `AllSourcesDownFailsTheStep`, `MemoryDownStillSendsAReport`, `AStillProvenItemIsCarriedWhenNotReexamined` (Review Focus 5 at the processor level: `ReexaminedThisRun == false`), `AnUnrunningWorkflowIsRuleBreak16` (Review Focus 4: `GraphBriefing.Missing` → report sent with `RuleBreaks` containing item 16); `AnalystOpensItsOwnLineageTests` keeps its existing assertion on the minted execution id.
- [ ] **Step 3: Run** the four classes — FAIL.
- [ ] **Step 4: Implement**, delete the old code and tests, rewire `ProcessorHost` (register `ReadingLedger` per run inside the processor, not DI; `IHealthSource`, `ElasticLineageSource` and `IMemoryStore` as typed `HttpClient`s like the panel sources, `PooledConnectionLifetime = 5 min`, 20 s timeout).
- [ ] **Step 5: Run the whole Analyst namespace** — `bash tools/analyst-test.sh BaseApi.Tests.Analyst` is a class filter, so run each `*Tests` class in `src/tests/BaseApi.Tests/Analyst/` (loop over file names). Expected: all PASS. Then `dotnet build SK_P.sln -c Release` — 0 errors, 0 warnings in `Processor.Analyst`.
- [ ] **Step 6: Commit** `feat(analyst)!: light agent replaces the BIT and staged loop`

---

### Task 11: Live rollout on dev

No live analyst processor row or monitor workflow exists today (the pod waits for a processor registered for its source hash), so this is a fresh registration, not a migration.

**Files:**
- Modify: `k8s/43-processor-analyst.yaml` only if a new env var is needed (`Analyst__Memory__ElasticBaseUrl`); ask the user before touching it — they have an uncommitted edit there.

- [ ] **Step 1: POST schemas** to BaseApi (`localhost:18080`): config `analyst-config` 3.0.0 from `analyst-config.json`, output `analyst-report` 1.0.0 from `analyst-report.json`. Record both ids.
- [ ] **Step 2: Build and load the image** (`docker build` the Analyst Dockerfile; `docker save --platform linux/amd64 <img> | docker exec -i desktop-control-plane ctr -n k8s.io images import -`), restart `deploy/processor-analyst`, read the 64-hex source hash from the "no processor registered for source hash" log line.
- [ ] **Step 3: POST the processor row** `analyst` 2.0.0 with that hash, `configSchemaId` and `outputSchemaId` from Step 1. Expected: pods become Ready.
- [ ] **Step 4: Create the monitor workflow** `analyst-monitor-chain`: entry step on the analyst processor with entry cron `0 */5 * * * *`, payload `{"targetWorkflowId":"8cfdbcdb-a7e0-4a7d-9b4d-e4120ccacf02"}`, next step a kafka-exporter step (PreviousCompleted) to topic `skp-analyst-reports`; POST `/orchestration/start`.
- [ ] **Step 5: Verify after two fires (~10 min):**
  - the topic holds two messages that validate against `analyst-report.json`;
  - `curl -s localhost:19200/skp-analyst-memory/_search?size=0` shows `Report` and `HealthSnapshot` entries carrying the run's `correlationId` and `executionId`;
  - the second report's `still proven` / `open` items carry the first run's `suspicionId`s (memory read back);
  - both runs finish under 240 s (step outcome timestamps).
- [ ] **Step 6: Update memory notes** (`analyst-light-agent-redesign.md`) with the live ids; commit any manifest change separately with the user's consent.
