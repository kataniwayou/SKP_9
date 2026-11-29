using Messaging.Contracts;
using Processor.Analyst.Panels;
using Xunit;

namespace BaseApi.Tests.Analyst;

public sealed class PanelRegistryTests
{
    [Fact]
    public void EveryOpsPanelExceptOrchestratorCarriesTheProcessorsPlaceholder()
    {
        Assert.All(
            PanelRegistry.All.Where(p => p.Layer == "ops" && !p.PanelId.StartsWith("orchestrator-", StringComparison.Ordinal)),
            p => Assert.Contains("processorId=~\"{{PROCESSORS}}\"", p.Query, StringComparison.Ordinal));
    }

    [Fact]
    public void NoPanelCarriesTheHistoryNotion()
    {
        Assert.All(
            PanelRegistry.All,
            p => Assert.DoesNotContain("since-start", p.Description, StringComparison.OrdinalIgnoreCase));
    }

    [Fact]
    public void EveryPanelIdIsUnique()
    {
        var ids = PanelRegistry.All.Select(p => p.PanelId).ToArray();

        Assert.Equal(ids.Length, ids.Distinct().Count());
    }

    [Fact]
    public void EveryPanelDeclaresABusinessOrOpsLayer()
    {
        Assert.All(PanelRegistry.All, p => Assert.Contains(p.Layer, new[] { "business", "ops" }));
    }

    [Fact]
    public void EveryPanelHasADescriptionLongEnoughToBeUseful()
    {
        // The descriptions go into the system prompt: they are the only thing telling the model what
        // a panel means. "queue" is not a description.
        Assert.All(PanelRegistry.All, p => Assert.True(p.Description.Length >= 20, p.PanelId));
    }

    [Fact]
    public void BothLayersArePresent()
    {
        // An agent with only one layer cannot correlate across layers, which is the entire
        // proficiency this processor is supposed to have.
        Assert.Contains(PanelRegistry.All, p => p.Layer == "business");
        Assert.Contains(PanelRegistry.All, p => p.Layer == "ops");
    }

    [Fact]
    public void BusinessQueriesAreScopedByTheTargetWorkflowId()
    {
        // C1: both business-layer queries filter on attributes.WorkflowId via a {{WORKFLOW}}
        // placeholder -- otherwise the Analyst's own step records (it is Service:Name "processor"
        // like every other processor) satisfy "an outcome record whose emitter isn't the
        // orchestrator" and count itself.
        Assert.All(
            PanelRegistry.All.Where(p => p.Layer == "business"),
            p => Assert.Contains("{{WORKFLOW}}", p.Query, StringComparison.Ordinal));
    }

    [Fact]
    public void OpsQueriesCarryNoWorkflowPlaceholder()
    {
        // C3: pipeline_* series have no workflow label at all, so an ops query must never claim a
        // workflow scope it cannot honour.
        Assert.All(
            PanelRegistry.All.Where(p => p.Layer == "ops"),
            p => Assert.DoesNotContain("{{WORKFLOW}}", p.Query, StringComparison.Ordinal));
    }

    [Fact]
    public void EveryOpsDescriptionSaysWhoElseSharesTheSeries()
    {
        // C3: the model reads the panel descriptions, not the design doc. A processor-scoped series is
        // narrowed to this workflow's processors but is NOT this workflow's own: another workflow
        // using the same processors feeds it too. An orchestrator series is framework-wide.
        Assert.All(
            PanelRegistry.All.Where(p => p.Layer == "ops" && !p.PanelId.StartsWith("orchestrator-", StringComparison.Ordinal)),
            p =>
            {
                Assert.Contains("narrowed to the processors this workflow's graph uses", p.Description, StringComparison.Ordinal);
                Assert.Contains("shared with any other workflow that uses those processors", p.Description, StringComparison.Ordinal);
            });
        Assert.All(
            PanelRegistry.All.Where(p => p.PanelId.StartsWith("orchestrator-", StringComparison.Ordinal)),
            p => Assert.Contains("framework-wide", p.Description, StringComparison.Ordinal));
        Assert.All(
            PanelRegistry.All,
            p =>
            {
                Assert.DoesNotContain("every workflow on each replica", p.Description, StringComparison.Ordinal);
                Assert.DoesNotContain("no workflow dimension", p.Description, StringComparison.OrdinalIgnoreCase);
            });
    }

    [Fact]
    public void EverySpecBadThingHasAPanel()
    {
        var ids = PanelRegistry.All.Select(p => p.PanelId).ToHashSet(StringComparer.Ordinal);

        Assert.All(
            new[]
            {
                "step-outcomes", "step-failures", "step-outcomes-by-step", "entry-throughput", "dead-letter-depth", "queue-consumers",
                "queue-depth", "memory-vs-limit", "restarts", "gate-open", "not-acked", "produce-faults",
                "queue-wait", "consumer-duration-mean", "orchestrator-leader", "orchestrator-hydration",
            },
            id => Assert.Contains(id, ids));
    }

    [Fact]
    public void EveryPrometheusPanelNamesARealMetric()
    {
        // Each metric is one the source Grafana panel queries (and that the live Prometheus lists).
        var expected = new Dictionary<string, string[]>
        {
            ["queue-wait"] = ["pipeline_queue_wait_seconds"],
            ["produce-duration"] = ["pipeline_produce_duration_seconds"],
            ["consumer-duration-mean"] = ["pipeline_consumer_duration_seconds"],
            ["processor-liveness"] = ["pipeline_identity_ready_ratio"],
            ["dead-letter-depth"] = ["pipeline_deadletter_depth"],
            ["queue-depth"] = ["pipeline_queue_depth"],
            ["queue-consumers"] = ["pipeline_queue_consumers"],
            ["restarts"] = ["pipeline_process_start_timestamp_seconds"],
            ["gate-open"] = ["pipeline_gate_open_ratio", "pipeline_gate_trips_total"],
            ["not-acked"] = ["pipeline_messages_consumed_total"],
            ["produce-faults"] = ["pipeline_messages_produced_total"],
            ["memory-vs-limit"] = ["pipeline_container_memory_bytes", "pipeline_container_memory_limit_bytes"],
            ["orchestrator-leader"] = ["pipeline_leader_ratio"],
            ["orchestrator-hydration"] = ["pipeline_hydration_admitted_ratio"],
            ["orchestrator-gate-open"] = ["pipeline_gate_open_ratio", "pipeline_gate_trips_total"],
            ["orchestrator-not-acked"] = ["pipeline_messages_consumed_total"],
            ["orchestrator-produce-faults"] = ["pipeline_messages_produced_total"],
            ["orchestrator-dead-letter-depth"] = ["pipeline_deadletter_depth"],
            ["orchestrator-restarts"] = ["pipeline_process_start_timestamp_seconds"],
            ["orchestrator-memory-vs-limit"] = ["pipeline_container_memory_bytes", "pipeline_container_memory_limit_bytes"],
            ["orchestrator-memory-worst-replica"] = ["pipeline_container_memory_bytes", "pipeline_container_memory_limit_bytes"],
            ["orchestrator-queue-depth"] = ["pipeline_queue_depth"],
            ["orchestrator-queue-consumers"] = ["pipeline_queue_consumers"],
            ["orchestrator-queue-wait"] = ["pipeline_queue_wait_seconds"],
            ["orchestrator-consumer-duration-mean"] = ["pipeline_consumer_duration_seconds"],
            ["orchestrator-produce-duration"] = ["pipeline_produce_duration_seconds"],
            ["memory-worst-replica"] = ["pipeline_container_memory_bytes", "pipeline_container_memory_limit_bytes"],
        };

        var ops = PanelRegistry.All.Where(p => p.Layer == "ops").ToList();
        Assert.Equal(expected.Keys.Order(StringComparer.Ordinal), ops.Select(p => p.PanelId).Order(StringComparer.Ordinal));
        Assert.All(ops, p => Assert.All(expected[p.PanelId], m => Assert.Contains(m, p.Query, StringComparison.Ordinal)));
    }

    [Fact]
    public void ProcessorQueuesAreNarrowedByQueueNameToo()
    {
        // The queue gauges are per queue; a processor's queue is "processor-<id>".
        foreach (var id in new[] { "queue-depth", "queue-consumers" })
        {
            Assert.Contains("queue=~\"processor-({{PROCESSORS}})\"", PanelRegistry.All.Single(p => p.PanelId == id).Query, StringComparison.Ordinal);
        }
    }

    [Fact]
    public void TheCounterPanelsReadAnIncreasePerStepNeverARawLevel()
    {
        // query_range has no $__range: a counter panel asks for increase(...[{{STEP}}]) so each point is the
        // count in its bucket (reset-safe) and the points can be summed. A raw counter would need a
        // subtraction that a pod restart silently corrupts.
        foreach (var (id, metric) in new[]
        {
            ("not-acked", "pipeline_messages_consumed_total"),
            ("produce-faults", "pipeline_messages_produced_total"),
            ("gate-open", "pipeline_gate_trips_total"),
            ("orchestrator-not-acked", "pipeline_messages_consumed_total"),
            ("orchestrator-produce-faults", "pipeline_messages_produced_total"),
            ("orchestrator-gate-open", "pipeline_gate_trips_total"),
        })
        {
            var query = PanelRegistry.All.Single(p => p.PanelId == id).Query;
            Assert.Contains("increase(" + metric, query, StringComparison.Ordinal);
            Assert.Contains("[{{STEP}}])", query, StringComparison.Ordinal);
        }
    }

    [Fact]
    public void RestartsCountsReplicasStartedWithinEachStep()
    {
        var query = PanelRegistry.All.Single(p => p.PanelId == "restarts").Query;

        Assert.Contains("max_over_time(pipeline_process_start_timestamp_seconds", query, StringComparison.Ordinal);
        Assert.Contains(">= time() - {{STEP_SECONDS}}", query, StringComparison.Ordinal);
        Assert.Contains("count by (processorId)", query, StringComparison.Ordinal);
    }

    [Fact]
    public void QueueDepthKeepsTheDashboardsZeroSeed()
    {
        var query = PanelRegistry.All.Single(p => p.PanelId == "queue-depth").Query;

        Assert.Contains("group by (queue, service_instance_id)", query, StringComparison.Ordinal);
        Assert.Contains("* 0", query, StringComparison.Ordinal);
    }

    [Fact]
    public void PerBucketPanelsSaySoInTheirDescription()
    {
        foreach (var id in new[] { "restarts", "not-acked", "produce-faults", "gate-open",
                     "orchestrator-restarts", "orchestrator-not-acked", "orchestrator-produce-faults", "orchestrator-gate-open" })
        {
            Assert.Contains("per bucket", PanelRegistry.All.Single(p => p.PanelId == id).Description, StringComparison.Ordinal);
        }
    }

    [Fact]
    public void OrchestratorPanelsAreFrameworkWideAndCarryNoProcessorPlaceholder()
    {
        var orchestrator = PanelRegistry.All.Where(p => p.PanelId.StartsWith("orchestrator-", StringComparison.Ordinal)).ToList();

        Assert.Equal(14, orchestrator.Count);
        Assert.All(orchestrator, p => Assert.DoesNotContain("{{PROCESSORS}}", p.Query, StringComparison.Ordinal));
        Assert.All(orchestrator, p => Assert.Contains("service_name=\"orchestrator\"", p.Query, StringComparison.Ordinal));
    }

    [Fact]
    public void EntryThroughputCountsOutcomesAtTheEntryStepsOverTime()
    {
        var panel = PanelRegistry.All.Single(p => p.PanelId == "entry-throughput");

        Assert.Equal("business", panel.Layer);
        Assert.Equal(PanelKind.Elastic, panel.Kind);
        Assert.Contains("\"attributes.StepId\": [ {{ENTRY_STEPS}} ]", panel.Query, StringComparison.Ordinal);
        Assert.Contains("date_histogram", panel.Query, StringComparison.Ordinal);
        Assert.Contains("{{BUCKET_FIXED}}", panel.Query, StringComparison.Ordinal);
    }

    [Fact]
    public void EveryOpsDescriptionExplainsSeriesCount()
    {
        // Review wave 3, finding 1: seriesCount reaches the model in every Prometheus ValueJson with
        // no explanation anywhere but an implementation comment. The description is the one channel
        // that reaches the model, so it has to say what the number means and its limit (a floor, not
        // a census -- an absent replica cannot be counted).
        Assert.All(
            PanelRegistry.All.Where(p => p.Layer == "ops"),
            p => Assert.Contains("seriesCount", p.Description, StringComparison.Ordinal));
    }

    [Fact]
    public void TheSubtractionDescriptionsAreHonestAboutBeingAnApproximation()
    {
        // Review wave 3, finding 3: queue-wait and produce-duration share an estimator and a join
        // key, but they count different message populations (consumed vs published), so the
        // correction is an approximation, not an exact join -- the description must say so rather
        // than claim it "lines up exactly".
        var queueWait = PanelRegistry.All.Single(p => p.PanelId == "queue-wait").Description;
        var produceDuration = PanelRegistry.All.Single(p => p.PanelId == "produce-duration").Description;

        Assert.Contains("approximat", queueWait, StringComparison.OrdinalIgnoreCase);
        Assert.Contains("approximat", produceDuration, StringComparison.OrdinalIgnoreCase);
        Assert.DoesNotContain("lines up exactly", queueWait, StringComparison.OrdinalIgnoreCase);
    }

    [Fact]
    public void EveryOpsDescriptionCarriesTheNoDataDistinguishableCaveat()
    {
        // I2: the flag's Prometheus limitation is documented on an internal class and on PanelTrust
        // itself, but neither reaches the model -- only a panel description does.
        Assert.All(
            PanelRegistry.All.Where(p => p.Layer == "ops"),
            p => Assert.Contains("distinguishable", p.Description, StringComparison.OrdinalIgnoreCase));
    }

    [Fact]
    public void QueueWaitAndProduceDurationShareTheSameEstimatorAndGroupingSoTheyCanBeSubtracted()
    {
        // I4: the two queries must be identical in shape -- same grouping key, same
        // rate(sum)/rate(count) estimator -- or the subtraction their descriptions instruct is
        // undefined (different estimators; "queue" and "destination" have no given mapping).
        var queueWait = PanelRegistry.All.Single(p => p.PanelId == "queue-wait").Query;
        var produceDuration = PanelRegistry.All.Single(p => p.PanelId == "produce-duration").Query;

        var normalizedQueueWait = queueWait.Replace(
            "pipeline_queue_wait_seconds", "X", StringComparison.Ordinal);
        var normalizedProduceDuration = produceDuration.Replace(
            "pipeline_produce_duration_seconds", "X", StringComparison.Ordinal);

        Assert.Equal(normalizedQueueWait, normalizedProduceDuration);
        // Neither groups by "queue" or "destination" -- service_instance_id is the only shared key.
        Assert.DoesNotContain("queue,", queueWait, StringComparison.Ordinal);
        Assert.DoesNotContain("destination,", produceDuration, StringComparison.Ordinal);
    }

    [Fact]
    public void ConsumerDurationMeanGroupsByQueueAndDisposition()
    {
        // I1: IngressMetrics's own doc comment says disposition "is what keeps a slow success and a
        // slow refusal from averaging into a number describing neither" -- dropping it would let a
        // requeue storm during a store outage read as processing latency.
        var query = PanelRegistry.All.Single(p => p.PanelId == "consumer-duration-mean").Query;

        Assert.Contains("disposition", query, StringComparison.Ordinal);
        Assert.Contains("queue", query, StringComparison.Ordinal);
    }

    [Fact]
    public void DeadLetterDepthIsTheOnlyPanelThatCanSeeDiscardedWork()
    {
        // The agent's whole failure mode is a confident quiet result over a blind spot, and this was
        // the widest one left: a refused message produces no StepOutcome, so BOTH business panels
        // exclude it by construction (each requires attributes.Result) and no latency series moves.
        // Without this panel every board reads clean while the deployment loses work -- which is how
        // six parked outcomes went unnoticed for two days on the live stack.
        var panel = PanelRegistry.All.Single(p => p.PanelId == "dead-letter-depth");

        Assert.Equal("ops", panel.Layer);
        Assert.Equal(PanelKind.Prometheus, panel.Kind);
        Assert.Contains("pipeline_deadletter_depth", panel.Query, StringComparison.Ordinal);
    }

    [Fact]
    public void DeadLetterDepthDedupesReplicasWithMaxRatherThanSummingThem()
    {
        // Every replica of a role probes the SAME shared dead-letter queue and reports the same
        // number, so sum by (queue) multiplies the depth by the replica count -- measured live, the
        // three orchestrator replicas turned a real depth of 10 into 30. max is the only aggregator
        // that reads the queue rather than the fleet.
        var query = PanelRegistry.All.Single(p => p.PanelId == "dead-letter-depth").Query;

        Assert.Contains("max by (queue)", query, StringComparison.Ordinal);
        Assert.DoesNotContain("sum by", query, StringComparison.Ordinal);
        // service_instance_id would re-split what max by (queue) exists to collapse.
        Assert.DoesNotContain("service_instance_id", query, StringComparison.Ordinal);
    }

    [Fact]
    public void DeadLetterDepthSaysZeroIsAReportAndAbsenceIsNot()
    {
        // This panel inverts the caveat every other ops panel carries. Its probe publishes 0
        // explicitly for a queue it read and found empty (DeadLetterDepthMetrics: "Zero is a report,
        // not a silence"), so a present zero is a genuine all-clear -- while an ABSENT series means
        // nothing is probing that queue. Read the usual way round, a missing queue would be taken as
        // a healthy one, which is the single most expensive misreading available here.
        var description = PanelRegistry.All.Single(p => p.PanelId == "dead-letter-depth").Description;

        Assert.Contains("ZERO HERE IS A REPORT", description, StringComparison.Ordinal);
        Assert.Contains("Do not read a missing queue as a healthy one", description, StringComparison.Ordinal);
    }

    [Fact]
    public void RefusedMessagesSelectsOnTheHoistedTemplatesRatherThanItsOwnCopy()
    {
        // The panel identifies a refusal by matching the emitter's message template verbatim. A
        // literal copied into this query would be a fifth copy of a string with no compiler holding
        // it to the emitter -- and the failure mode is an empty panel, not an error. Asserting the
        // SHIPPED query contains the constants also pins that the compile-time substitution actually
        // ran, which a test against the pre-substitution template would not.
        var panel = PanelRegistry.All.Single(p => p.PanelId == "refused-messages");

        Assert.Equal("business", panel.Layer);
        Assert.Equal(PanelKind.Elastic, panel.Kind);
        Assert.Contains(RefusalTemplates.Parked, panel.Query, StringComparison.Ordinal);
        Assert.Contains(RefusalTemplates.NotParked, panel.Query, StringComparison.Ordinal);
    }

    [Fact]
    public void RefusedMessagesDoesNotRequireAnOutcomeAttribute()
    {
        // The bug the Kibana refusals panel shipped with, for exactly one session: a refused message
        // produces no StepOutcome, so ANY clause requiring attributes.Result renders this panel
        // permanently empty -- and an empty panel reads as "nothing was refused", which is the most
        // expensive available misreading of this particular panel.
        var query = PanelRegistry.All.Single(p => p.PanelId == "refused-messages").Query;

        Assert.DoesNotContain("attributes.Result", query, StringComparison.Ordinal);
    }

    [Fact]
    public void RefusedMessagesDoesNotExcludeTheOrchestrator()
    {
        // Both other business panels exclude service.name "orchestrator" to drop its duplicate
        // outcome records. Copying that clause here would delete the panel's most important rows:
        // orchestrator-result.dead is the dead-letter queue that actually holds parked messages on
        // this deployment, and the orchestrator is what logs the refusal that puts them there.
        var query = PanelRegistry.All.Single(p => p.PanelId == "refused-messages").Query;

        Assert.DoesNotContain("orchestrator", query, StringComparison.Ordinal);
        Assert.DoesNotContain("must_not", query, StringComparison.Ordinal);
    }

    [Fact]
    public void RefusedMessagesDoesNotPullStackTracesIntoTheTranscript()
    {
        // A successful read_panel result enters the model transcript UNTRUNCATED -- that is why
        // MaxTokenBudget exists. Five stack traces would be a large and almost entirely redundant
        // share of the dispatch's budget; exception type and message are the part that says why.
        var query = PanelRegistry.All.Single(p => p.PanelId == "refused-messages").Query;

        Assert.DoesNotContain("stacktrace", query, StringComparison.OrdinalIgnoreCase);
        Assert.Contains("attributes.exception.type", query, StringComparison.Ordinal);
        Assert.Contains("attributes.exception.message", query, StringComparison.Ordinal);
    }

    [Fact]
    public void RefusedMessagesAndDeadLetterDepthDescribeThemselvesAsEventsVersusLevel()
    {
        // The pair is the point: depth is a LEVEL with no attribution (still sitting there, whose
        // work unknown), refusals are EVENTS scoped to this workflow in this window. depth > 0 with
        // no refusals in window is old unresolved loss; refusals in window is losing work NOW. A
        // model that does not know they disagree on purpose will read a conflict as an error.
        var refused = PanelRegistry.All.Single(p => p.PanelId == "refused-messages").Description;
        var depth = PanelRegistry.All.Single(p => p.PanelId == "dead-letter-depth").Description;

        Assert.Contains("dead-letter-depth", refused, StringComparison.Ordinal);
        Assert.Contains("EVENTS IN THIS WINDOW, NOT A LEVEL", refused, StringComparison.Ordinal);
        Assert.Contains("LEVEL, not a rate", depth, StringComparison.Ordinal);
    }

    [Fact]
    public void RefusedMessagesAdmitsThatAnUnattributedRefusalIsInvisibleToIt()
    {
        // The panel is workflow-scoped, and the workflow id reaches a refusal record only through
        // the delivery's own headers. A message parked before the sender stamped them -- or by a
        // sender that does not -- is real lost work this panel cannot see at all, and the model has
        // to be told that rather than reading a quiet panel as an all-clear. dead-letter-depth is
        // the cross-check, because a queue depth needs no attribution to be counted.
        var description = PanelRegistry.All.Single(p => p.PanelId == "refused-messages").Description;

        Assert.Contains("carries no workflow id is invisible here", description, StringComparison.Ordinal);
    }

    [Fact]
    public void TheOldArrivalMeanIdIsGone()
    {
        // M2: renamed while it was still free to rename -- the id freezes once shipped as a model
        // tool argument. "arrival" in this codebase names pipeline.queue.wait, not the consumer-hold
        // instrument this panel actually reads.
        Assert.DoesNotContain(PanelRegistry.All, p => p.PanelId == "arrival-mean");
        Assert.Contains(PanelRegistry.All, p => p.PanelId == "consumer-duration-mean");
    }

    [Fact]
    public void RunBoundariesIsTheAgentsCounterpartToTheOperatorsEdgesPie()
    {
        // The maintenance rule on PanelRegistry: an operator panel without a PanelDefinition is a
        // hole in the shared language. The Kibana run-edges pie counts the StepRole records
        // themselves; this panel selects on the same constants, and on no outcome template.
        var panel = PanelRegistry.All.Single(p => p.PanelId == "run-boundaries");

        Assert.Equal("business", panel.Layer);
        Assert.Equal(PanelKind.Esql, panel.Kind);
        Assert.Contains($"attributes.{StepRoles.Key}", panel.Query, StringComparison.Ordinal);
        Assert.Contains($"\"{StepRoles.Entry}\"", panel.Query, StringComparison.Ordinal);
        Assert.All(OutcomeTemplates.All, t => Assert.DoesNotContain(t, panel.Query, StringComparison.Ordinal));
        Assert.DoesNotContain("$", panel.Query, StringComparison.Ordinal);
    }

    [Fact]
    public void RunBoundariesIsThreeStatementsFiresEdgesPolls()
    {
        // ElasticPanelSource splits the query on a line holding only "---" and posts each statement
        // to /_query in this order.
        var statements = PanelRegistry.All.Single(p => p.PanelId == "run-boundaries").Query
            .Replace("\r\n", "\n", StringComparison.Ordinal)
            .Split("\n---\n");

        Assert.Equal(3, statements.Length);
        Assert.All(statements, s => Assert.StartsWith($"FROM {PanelRegistry.ElasticIndex}", s, StringComparison.Ordinal));
        Assert.All(statements, s => Assert.Contains("{{FROM}}", s, StringComparison.Ordinal));
        Assert.All(statements, s => Assert.Contains("{{TO}}", s, StringComparison.Ordinal));
        Assert.Contains(
            "STATS totalWorkflowRecords = COUNT(*), fires = COUNT_DISTINCT(attributes.CorrelationId) WHERE attributes.StepRole == \"entry\", earliest = MIN(@timestamp) WHERE attributes.StepRole == \"entry\"",
            statements[0], StringComparison.Ordinal);
        Assert.DoesNotContain("roleRecords", statements[0], StringComparison.Ordinal);
        // The scope count is every record of the workflow in the window: statement 1's WHERE must not
        // narrow to entry records, or a dead-logging window could not be told from a quiet one.
        Assert.DoesNotContain("StepRole", statements[0].Split('\n')[1], StringComparison.Ordinal);
        // The edges are the StepRole records themselves: no message-template filter narrows them.
        Assert.DoesNotContain("{OriginalFormat}", statements[1], StringComparison.Ordinal);
        Assert.Contains("STATS records = COUNT(*) BY attributes.StepRole, attributes.StepName", statements[1], StringComparison.Ordinal);
        Assert.Contains(
            "STATS importerPolls = COUNT(*), drainedPolls = SUM(CASE(attributes.Consumed == 0, 1, 0)), recordsImported = SUM(attributes.Consumed)",
            statements[2], StringComparison.Ordinal);
    }

    [Fact]
    public void RunBoundariesCountsOnlyFiresThatEnteredInTheWindow()
    {
        // The edges are counted only for fires whose entry record falls in the window -- the
        // INLINE STATS join on CorrelationId, the same shape as the board's pie.
        var query = PanelRegistry.All.Single(p => p.PanelId == "run-boundaries").Query;

        Assert.Contains("INLINE STATS fire_entered = MAX(entered) BY attributes.CorrelationId", query, StringComparison.Ordinal);
        Assert.Contains("| WHERE fire_entered == 1\n", query.Replace("\r\n", "\n", StringComparison.Ordinal), StringComparison.Ordinal);
    }

    [Fact]
    public void RunBoundariesDescribesTheTwoEdges()
    {
        var description = PanelRegistry.All.Single(p => p.PanelId == "run-boundaries").Description;

        Assert.Contains("two edges", description, StringComparison.Ordinal);
        Assert.Contains("entry rows count dispatches", description, StringComparison.Ordinal);
        Assert.Contains("terminal rows count, by step, the outcomes at the run's exit edges", description, StringComparison.Ordinal);
        Assert.Contains("a Completed outcome that no successor accepts, and any outcome of a step with no successors", description, StringComparison.Ordinal);
        Assert.Contains("Nothing between the edges is on this panel", description, StringComparison.Ordinal);
        Assert.Contains("recordsImported 0 is a quiet window", description, StringComparison.Ordinal);
        // A cancelled or unrouted failure writes no terminal record: its absence alone is not a stall.
        Assert.Contains("its absence alone is not a stall", description, StringComparison.Ordinal);
        Assert.DoesNotContain("while items were imported is a stall", description, StringComparison.Ordinal);
        Assert.Contains("pollsThatImported", description, StringComparison.Ordinal);
        Assert.DoesNotContain("NO FIXED RATIO", description, StringComparison.Ordinal);
    }

    [Fact]
    public void FailureCausesClassifiesHowEachFailureWasLogged()
    {
        var q = PanelRegistry.All.Single(p => p.PanelId == "failure-causes").Query;

        Assert.Contains("\"the author reported the step failed*\", \"author-reported\"", q, StringComparison.Ordinal);
        Assert.Contains("\"the transform faulted*\", \"faulted\"", q, StringComparison.Ordinal);
        Assert.Contains("DATE_TRUNC({{BUCKET}}, @timestamp)", q, StringComparison.Ordinal);
        Assert.DoesNotContain(" last ", q, StringComparison.Ordinal);
    }

    [Fact]
    public void EveryPanelStatesItsScope()
    {
        // A panel's description reaches the model through the list_panels result. Without its scope, the model sets one
        // panel against another as if they counted the same records (offset 58, 2026-10-03).
        Assert.All(PanelRegistry.All, p => Assert.Contains("Scope: ", p.Description, StringComparison.Ordinal));
    }

    [Fact]
    public void TheStampedPanelsSayTheyIncludeFiresFromBeforeTheWindow()
    {
        foreach (var id in new[] { "step-outcomes", "step-failures", "failure-causes" })
        {
            var description = PanelRegistry.All.Single(p => p.PanelId == id).Description;
            Assert.Contains("whatever fire they belong to", description, StringComparison.Ordinal);
        }
    }

    [Fact]
    public void RunBoundariesSaysItDropsTheLastFiresLateTerminalRecords()
    {
        var description = PanelRegistry.All.Single(p => p.PanelId == "run-boundaries").Description;

        Assert.Contains("entered before the window is never counted", description, StringComparison.Ordinal);
        Assert.Contains("later terminal records dropped", description, StringComparison.Ordinal);
        Assert.Contains("not the same population as step-outcomes", description, StringComparison.Ordinal);
    }

    [Fact]
    public void TheWorstReplicaPanelsDivideChargeByLimitPerReplicaThenTakeTheMax()
    {
        var processors = PanelRegistry.All.Single(p => p.PanelId == "memory-worst-replica").Query;
        var orchestrator = PanelRegistry.All.Single(p => p.PanelId == "orchestrator-memory-worst-replica").Query;

        // As the dashboards' "Memory vs limit" stat: per replica charge / limit, then the max -- per processor here.
        Assert.StartsWith("max by (processorId) (max by (processorId, service_instance_id) (last_over_time(pipeline_container_memory_bytes{processorId=~\"{{PROCESSORS}}\"}[40s])) / ", processors, StringComparison.Ordinal);
        Assert.Equal(
            "max (max by (service_instance_id) (last_over_time(pipeline_container_memory_bytes{service_name=\"orchestrator\"}[40s])) / "
            + "max by (service_instance_id) (last_over_time(pipeline_container_memory_limit_bytes{service_name=\"orchestrator\"}[40s])))",
            orchestrator);
    }

    [Fact]
    public void OrchestratorQueuesAreTheOrchestratorsOwn()
    {
        foreach (var id in new[] { "orchestrator-queue-depth", "orchestrator-queue-consumers" })
        {
            Assert.Contains("queue=~\"orchestrator-.*\"", PanelRegistry.All.Single(p => p.PanelId == id).Query, StringComparison.Ordinal);
        }
    }
}
