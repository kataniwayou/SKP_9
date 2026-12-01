# Analyst as a light agent — design

Date: 2026-11-28. Status: approved (approach A); builder check done, its questions answered.
Supersedes, where they differ: `2026-09-24-analyst-processor-design.md` and the later analyst specs
(Kimi backend, run boundaries and graph, operator role, panel scope).

## 1. Intent

`Processor.Analyst` today is ~6,600 lines: a preflight BIT (`Bit/`, rehearsal, ground-truth exam), a
staged investigation loop with compiled assertions (`Loop/`), and a 10-panel hand-copied registry. The
user wants it **thinner and simpler**: a light, autonomous agent that watches **one workflow** and
tells an **operator**, in a refined narrative, what is bad for that workflow now and what is heading
that way.

The heart of it is **suspicion**: pick up something — even something that starts as noise — and
investigate it until it is **disproved**, or deeper investigation produces **evidence**. Noise alone
does not prove a workflow or infrastructure failure; separating the two is the agent's real job.

### The governing rule (user)

The model is used **only for non-deterministic logic**. Anything that can be done deterministically
(a read, a count, a threshold, a slope, a projection, an id) is code. The deterministic part is **the
facts and numbers**; the model's part is understanding.

## 2. Goals, non-goals, anti-goals

Goals
- Report every proven problem, every still-open suspicion, every suspicion disproved, and every rule
  break, for one workflow.
- Tell real failure trends from noise, using lineages and cross-source timing.
- Carry understanding across runs through a memory in Elasticsearch, so a suspicion that starts as noise
  can mature over days, and learned behaviours and projections help later investigations.

Non-goals
- Reading other workflows' findings or memory (own workflow only; cross-workflow is a possible later
  feature).
- Loading Grafana/Kibana dashboard definitions at runtime.
- Severity or recommended actions in the report (unchanged from today's rationale in `AnalystFinding`).
- The BIT, in any form.

Anti-goals (failure even if it "works")
- The model inventing a number. Every number it cites must be a reading code produced in this run.
- The agent "confirming" its own earlier guess because it said so before (echo chamber).
- A learned "this is normal" behaviour hiding a real problem.
- A broken memory store stopping monitoring.
- Describing the panels back to the operator instead of concluding something.

## 3. Constraints

- It stays a normal processor on `BaseProcessor<TConfig>`: dispatched with a **correlationId**, mints its
  own **executionId** when entered as an entry step (as today, `AnalystProcessor.ProcessAsync`), and
  sends the final report with `SendToPostAsync` → orchestrator → kafka-exporter. Unchanged flow.
- Ordinary logs go through the normal OTel pipeline to Elasticsearch like every processor.
- Config schema rows are frozen once referenced: the payload change needs a **new config schema
  version**, the processor's `configSchemaId` re-pointed, and a restart (see the repo's config-payload
  rollout procedure). The report shape change likewise needs a new output schema version
  (`analyst-finding` today, `src/tests/BaseApi.Tests/Schemas/analyst-finding.json`).
- Memory limit: `k8s/43-processor-analyst.yaml` is 384Mi, paired today with a compiled token ceiling
  (`AnalystProcessor.MaxTokenBudget`). The new loop keeps a compiled ceiling for the same reason.
- `JsonSchema.FromText` per call leaks into `SchemaRegistry.Global` (fixed for processors in 71d24b17,
  BaseApi in d25f630a). The Analyst still calls it per call in `InvestigationLoop`/`PreflightBit`; both
  go away with this redesign and **no new per-call `FromText` may be introduced** — parse once.

## 4. Approaches considered

| | Approach | Trade-off |
|---|---|---|
| **A — chosen** | Slim `Processor.Analyst` in place: delete `Bit/` and the staged loop/assertions; keep the query sources, graph reader, Kimi client, send flow; add a light tool loop, lineage, Redis state reads and the memory index. | Reuses working parts; needs new config and output schema versions and the usual rollout. |
| B | A new processor from scratch, retire the Analyst. | Cleanest code, but rewrites working ES/Prometheus/model clients and needs new k8s and L2 rows. |
| C | Two processors: deterministic inspector → model investigator. | Sharpest rule/judgement split, but two processors plus a handoff — against "thinner". |

The user picked **A**.

## 5. What the agent reads

All reads are deterministic code. The model asks; code fetches.

### 5.1 Hardcoded panel queries (user ruling)
- The agent does **not** read dashboards. It runs queries copied by hand from the operator's panels
  (Grafana `grafana/dashboards/skp-*.json`; Kibana panels, which live only as saved objects in Kibana).
  Adding a dashboard panel means updating the agent by hand. This keeps today's `PanelRegistry` model.
- Only panels behind a "bad thing" (§7) need a counterpart; today's registry has 10 of ~110.
- **Prometheus is framework-wide** (user): `pipeline_*` series have no workflow label and affect every
  workflow. Code narrows series to the processors the workflow's graph uses (by `processorId`, as the
  processor board's variable does) — this narrows, it does not attribute. Framework-wide signals
  (orchestrator, gate, RabbitMQ) are context. Only this workflow's Elasticsearch data can show an
  infrastructure event actually hit this workflow.
- Every query takes a time range **the model chooses** (§6). Code fixes the bucket resolution per query.

### 5.2 Graph (Redis)
- The workflow's running graph from `skp:wf:{workflowId}` field `store` (today
  `Graph/L2WorkflowGraphSource.cs`), and whether it is running: membership of `skp:live`.
- Names of steps and processors from their entity hashes.

### 5.3 Processor health and workflow state (Redis) — added by the user at approval
- For each processor in the graph: `skp:proc:{processorId}:instances` (SET of replicas) and each
  `skp:proc:{processorId}:{instanceId}` (liveness JSON, TTL), e.g.
  `{"timestamp":…,"interval":10,"status":"Healthy","summary":{"inputSchema":"SUCCESS","outputSchema":"SUCCESS","configSchema":"SUCCESS"}}`.
- Classify replicas with the shared `ReplicaLivenessClassifier` (`Messaging.Contracts/Projections/ReplicaLiveness.cs`)
  — the same rule the orchestrator's fire-time gate and the API's start gate use, so "healthy" means
  the same thing everywhere. Deterministic.
- Workflow state: running or not (`skp:live`), the projection present or absent, its roots.
- **Redis is a snapshot of now, with no history.** Builder's call (§10): each run records the snapshot
  it saw in memory (§8), so health across runs becomes visible to later investigations.

### 5.4 Lineage (Elasticsearch)
- Executions are traced by `attributes.ExecutionId` and `attributes.EntryId` on orchestrator step
  records, as Napole's `ElasticTrailSource.cs` does (ES|QL `/_query`).
- Lineage is how noise is told from failure: failures **concentrated** in a few executions or inputs
  point to bad data; failures **spread** across unrelated lineages at the same moment, with
  infrastructure movement, point to infrastructure. Measuring concentration is code; what it means is
  the model's judgement.
- **What "an input" is (my call, after the builder check):** the execution (`ExecutionId`, with `EntryId`).
  No step or failure record names the input file: checked live 2026-11-28, records carry only
  `CorrelationId`, `EntryId`, `ExecutionId`, step/processor ids and names, `Result`, and on a failure
  `Reason`/`SchemaErrors`. Concentration is measured over executions and over normalized failure reasons.
  Adding a file-level attribute to processors is out of scope.
- **Caution from the same check:** the latest expander failures read "input failed its schema … Schema
  definition could not be evaluated" — a framework fault, not bad data. The 02:00Z/08:00Z bursts guessed
  in conversation to be bad input may not be; the reason text matters as much as concentration.
- Cost bound: the chain runs ~100,000 executions a day. Lineage is traced only for executions the model
  asks about (failed/cancelled ones inside a suspected span), capped per call.

### 5.5 Failure records (Elasticsearch)
- Failed/cancelled outcome records with `Reason` / `exception.message` / `StepId`, scoped by
  `attributes.WorkflowId`, excluding the orchestrator's duplicates — today's `step-failures` shape.

### 5.6 Memory (Elasticsearch) — §8.

## 6. The investigation

1. **Seed.** Code computes deterministic flags first: rule breaks (§7) and bursts/trends against the
   run's own baseline (rate per bucket vs baseline, consecutive rises, slopes, time to a limit). Code
   also loads this workflow's memory (§8). Seeds are offered to the model; the model may also suspect
   things below any threshold (e.g. a steady 4 collapser failures an hour). Choosing what to suspect is
   judgement.
2. **Investigate.** A light tool loop. The model asks for: a query over a time span it picks (back 6 h
   to see whether a burst happened before, into a 5-minute slice to align with a restart), the
   lineages behind failures, the graph around a step, failure samples, processor health, its memory.
   **Choosing the window is the model's judgement** (user) — not a payload value, not a fixed rule.
3. **Conclude**, per suspicion, when the model judges it is ready (user: **no evidence-count rule**):
   - **Proven** — with the readings it rests on.
   - **Disproved** — with the reason and the readings that disprove it. A match with a remembered
     behaviour never disproves anything; evidence must be found in this run.
   - **Open, still suspected** — when the limits run out first (user ruling: report it, do not drop
     it), with what was seen, since when, and what would settle it.

Deterministic enforcement:
- **Cited numbers are real.** Every reading carries an id; a conclusion may cite only reading ids
  returned in this run. A citation of an unknown id, or of memory/old reports as evidence, is rejected
  by code and the suspicion stays open.
- **Limits.** Maximum turns, tokens and wall-clock time are compiled constants (builder's call:
  constants rather than payload, so the payload stays one field; see §9). Exhaustion closes the run
  normally with every unresolved suspicion reported as open — it is not a failed step.
- **Step outcomes (user ruling 2026-11-29).** **Failed** — infrastructure: the model unreachable, any
  of Elasticsearch, Prometheus or Redis unreachable (every read of it failed; one failed read of a
  source that answered others is not); nothing is sent and no memory written.
  **Cancelled** — everything reachable but nothing for an operator (no proven or still-proven
  problem, open suspicion, rule break or resolved problem; disproved/expired alone are internal);
  memory is written, nothing is sent, so the exporter does not run. **Completed** — anything else,
  with the report. The memory index is the agent's internal store, not an evidence source: its
  being unreachable runs the agent fresh and never fails the step (guard 4 kept).

## 7. Bad things for the running chain (seed list, from the live chain 8cfdbcdb)

Chain: importer → file-fetcher → archive-expander → sk-normalizer (sample) → sk-normalizer (alphabeta)
→ archive-collapser → file-persister → exporter, each with a failure branch to record-outcome; entry
cron every 10 s; import ceiling ~150 files/min.

| # | Bad thing | Source | Deterministic part |
|---|---|---|---|
| 1 | Failed outcomes at a step | ES step outcomes | rate per bucket vs baseline |
| 2 | Cancels beyond the usual (whitelist cancels are usual) | ES step outcomes | rate vs baseline |
| 3 | No input: the entry step stops completing | ES | 0 entries in N minutes |
| 4 | Executions that enter and never end (lost data) | ES lineage | entered > X ago, no final outcome |
| 5 | A new failure cause | ES failure records | grouping by normalized message |
| 6 | Dead-letter depth > 0 | Prometheus | rule |
| 7 | No consumer on a chain queue | Prometheus | rule |
| 8 | Backlog: queue depth climbing | Prometheus | slope, time to limit |
| 9 | Memory climbing to the limit | Prometheus | slope, time to limit |
| 10 | Restarts / OOM | Prometheus | rule |
| 11 | Gate closed or tripping | Prometheus | rule |
| 12 | Not acked, produce faults | Prometheus | rule |
| 13 | Latency rising (queue wait, consumer duration) | Prometheus | vs baseline |
| 14 | Orchestrator leaderless / not admitting | Prometheus | rule |
| 15 | Processor with no healthy replica, or a schema check not SUCCESS | Redis liveness | `ReplicaLivenessClassifier` |
| 16 | Workflow not running / projection missing | Redis | rule |

Evidence that this matters (24 h, 2026-11-28): failures came in hourly bursts — expander 137 (02:00Z)
and 146 (08:00Z) with no throughput change; file-fetcher 243 at 12:00Z with throughput falling from
~45k/h to ~34k then ~21k (importer OOM). 24-hour averaging shows 0.34% and hides all of it.

## 8. Memory (Elasticsearch)

Two separate uses of Elasticsearch:
1. **Logs** — ordinary, via OTel, like every processor.
2. **Memory** — the agent's own index, written **directly** by the agent (not log records: the log
   pipeline can drop under pressure, log records cannot be updated, and memory needs its own retention).

What memory holds — each entry a document with a stable `id`, `targetWorkflowId`, `correlationId`,
`executionId` of the run that wrote/updated it, timestamps:
- **Suspicion** — state (open / proven / resolved / disproved / expired), first seen, last examined, what was seen,
  what would settle it, the reading summaries it rested on.
- **Behaviour** — a learned pattern ("expander bursts of 100–150 every few hours, from a few inputs,
  never with infrastructure movement"), last confirmed.
- **Trend** — a measured change over time ("collapser failures 4/h → 8/h over three days").
- **Projection** — a prediction with a due time ("importer memory reaches limit in ~6 h").
- **Health snapshot** — what Redis showed this run (§5.3).
- **Report** — the final narrative of each run.

**Lifecycle of a proven problem (user, after the builder check):** a proven problem **stays proven**
across runs until the **model** resolves it, with fresh readings showing it has stopped; it then moves
to **resolved**. It is not re-proven from scratch each run. Each report shows it as "proven since …" or
"resolved at …". Expiry (guard 2) applies to **open** suspicions and to behaviours, not to proven ones.
Resolved, disproved and expired are final; a recurrence is a new suspicion that may cite the old one as
a lead.

Scope: the agent reads back **its own workflow's memory only** (user).

Guards (confirmed by the user; all deterministic):
1. **Memory and old reports are leads, never evidence.** Conclusions cite only fresh readings (§6).
2. **Every open suspicion expires** after N runs or X hours as "expired, never proven"; behaviours
   expire if not reconfirmed. Expiry must be well inside the index's retention.
3. **Stable ids**: a later run updates a suspicion's entry; duplicates are impossible by construction.
4. **Memory unreachable → the run starts fresh**, it never fails because of memory.
5. **Projections are checked**: when a projection falls due, code compares it with what happened and
   records hit or miss on it; the miss rate is a measurable reliability signal on the agent itself.

**Whose memory (my call, after the builder check):** memory is knowledge about the **target**, so
entries are keyed by `targetWorkflowId`; every monitor of the same target shares it, and deleting and
recreating a monitor keeps it. The monitor's workflow id is recorded on each entry as provenance only.

**Overlapping runs (my call, after the builder check):** the Analyst runs 2 replicas as competing
consumers and the orchestrator does not stop a new fire while an earlier dispatch is still processing,
so two runs for one target can overlap. Memory writes use Elasticsearch optimistic concurrency
(`if_seq_no`/`if_primary_term`); on a conflict the run re-reads the entry and re-applies its update.
The compiled wall-clock limit must stay below the monitor's cron interval, so overlap is the exception.
"Since the last report" means since the last report written to memory before this run started.

Within one run, state lives in process memory; memory is read at the start and written at turning points
and at the end.

The memory documents carry the monitor's identity, not the target's `attributes.WorkflowId`, and live
in their own index — they can never appear in the target workflow's queries.

## 9. Payload and report

### Payload (new config schema version)
**No payload (user ruling 2026-12-01, superseding `{ targetWorkflowId }`):** the Analyst watches the
workflow it is dispatched in, read from the dispatched message's `WorkflowId`; to watch a workflow, add
an Analyst entry step inside it. The processor row carries no config schema and a leftover payload is
ignored. How often the agent runs comes from the entry step's cron, like any entry step. Builder's call: budgets (turns, tokens, wall clock) become compiled constants. `Prompt`,
`PanelSet`, `WindowMinutes`, `MaxIterations`, `MaxTokens`, `WallClockSeconds`, `Expectations` are
removed.

### Report (new output schema version) — for an operator, a refined narrative
No reader outside this repo consumes today's `analyst-finding` (user, 2026-11-28): **switch straight**
to the new version; no side-by-side period. Quiet/Inconclusive verdicts are dropped with the old shape.
States what the agent **concluded**, never what a panel shows:
- **Proven** — each with its evidence (the readings, the lineages).
- **Open, still suspected** — what was seen, since when, what would settle it.
- **Still proven** — each with "since …" and the fresh readings that show it continues.
- **Resolved since the last report** — with the readings that show it stopped.
- **Disproved since the last report** — with the reason.
- **Rule breaks** — plain facts.
Plus target (id, name), the realized time spans examined, correlationId/executionId, and usage.

## 10. Left to the builder

- Exact memory index name, mapping, and retention; the expiry values N and X (must sit well inside
  retention).
- Exact compiled limits for turns/tokens/time, kept consistent with the 384Mi pod limit.
- The tool list's exact names and argument shapes, and how reading ids are minted.
- The baseline/burst/slope statistics and their parameters for the seed flags.
- Message normalization for "new failure cause" grouping (strip GUIDs and numbers, as a start).
- Which of the operator's ~110 panels get counterparts beyond those behind §7.
- How the report's narrative fields are shaped inside the output schema.
- Recording a Redis health snapshot per run in memory (proposed in §5.3).
- Migration: which current files survive (`Panels/*Source`, `Graph/L2WorkflowGraphSource`,
  `Model/KimiAnalystModel`, `TokenMeter`) and the rollout order for the new schema versions.

## Live-test rulings (2026-11-29 .. 2026-12-01)

Recorded from the dev live test of the Analyst step inside chain 8cfdbcdb; each is in code with tests.

- **Placement and target.** No payload: the Analyst watches the workflow it is dispatched in
  (`WorkflowId` of the dispatch); one Analyst entry step per watched workflow, with its own exporter
  step. Which of its steps are left out of what it reads is set by the last ruling below.
- **Cron.** Every 15 minutes on dev (every 5 used ~3M tokens/hour and exhausted the model account).
- **Final turn.** The forced finish turn starts while two of the slowest calls so far still fit, so a
  run always ends with a narrative.
- **Closed suspicions.** A suspicion disproved, or expired unproven (12 runs or 24 h), is "recently
  closed" for 6 h, counted from the moment it closed (expiry stamps `lastExamined`). It is shown to the
  model with why it closed; filing it again as open or disproved is rejected (same lead, or subjects
  sharing >= 60% of the shorter one's 5-letter word stems); a fresh proven conclusion is allowed.
- **Remember.** One entry is one pattern; a remember whose text names two or more suspicions is
  rejected (the model was saving its run summary as a behaviour).
- **Conclude before finish.** The run's first finish is rejected while a remembered open or proven
  suspicion is unconcluded; a second finish is accepted and the forced final turn is never rejected.
  The narrative states only what was recorded with conclude.
- **The Analyst is invisible to itself.** Every step that runs an Analyst processor, of any version
  (same processor name), is left out of every read, of the entry-step list, of the graph the model is
  shown and of the trace tool; the steps after it, such as its exporter, are watched like any other.
  This replaces the earlier own-branch exclusion.

