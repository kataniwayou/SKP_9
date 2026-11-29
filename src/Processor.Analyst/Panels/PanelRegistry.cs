using Messaging.Contracts;

namespace Processor.Analyst.Panels;

/// <summary>Which transport a panel's <see cref="PanelDefinition.Query"/> is written for.</summary>
internal enum PanelKind
{
    Elastic,
    Prometheus,

    /// <summary>One or more ES|QL statements posted to <c>/_query</c>; see <see cref="PanelDefinition.Query"/>.</summary>
    Esql,
}

/// <summary>
/// One panel: a query plus enough metadata to describe it to the model. The viz half of a real
/// dashboard panel is deliberately absent — only the query and what it means to a reader matter here.
/// </summary>
/// <param name="PanelId">Stable id. This is the tool argument the model sends, so it must never change once shipped.</param>
/// <param name="Layer">"business" (Elasticsearch, what the workflow did) or "ops" (Prometheus, how the pipeline behaved).</param>
/// <param name="Description">
/// Goes into the system prompt verbatim — the only thing telling the model what this panel means, and
/// where every gotcha a reader would otherwise learn by getting burned belongs.
/// </param>
/// <param name="Kind">Which source executes <see cref="Query"/>.</param>
/// <param name="Query">
/// For <see cref="PanelKind.Prometheus"/>, a raw PromQL expression evaluated with <c>query_range</c>.
/// Carries no <c>{{WORKFLOW}}</c> placeholder and never will: <c>pipeline_*</c> series have no
/// workflow label, and a replica ordinarily serves several workflows at once (see §2.2's amendment in
/// the design doc).
/// For <see cref="PanelKind.Elastic"/>, a <c>_search</c> request body against
/// <see cref="PanelRegistry.ElasticIndex"/>, with <c>{{FROM}}</c>, <c>{{TO}}</c> and
/// <c>{{WORKFLOW}}</c> substituted at read time — the window's bounds (<c>o</c>-formatted, UTC) and
/// the target workflow id (<c>"D"</c>-formatted, matching
/// <c>BaseApi.Tests.Live.Resilience.ElasticLogReader</c>'s own use of the same field).
/// For <see cref="PanelKind.Esql"/>, one or more ES|QL statements separated by a line holding only
/// <c>---</c>, each posted to <c>/_query</c> in order, with the same three placeholders.
/// </param>
internal sealed record PanelDefinition(
    string PanelId, string Layer, string Description, PanelKind Kind, string Query);

/// <summary>
/// The compiled panel catalog. A panel here is one this processor can honestly read today, not one
/// that would be nice to have — every addition is a correctness improvement to what the agent can
/// see, and every panel invented without knowing the underlying metric or field actually exists is a
/// liability the agent will report on with the same confidence as a real one.
/// <para>
/// <b>Only the business layer is scoped to the target workflow.</b> Both Elasticsearch queries filter
/// on <c>attributes.WorkflowId</c> (and, when the Analyst runs inside the workflow it watches, leave its
/// own branch out by <c>attributes.StepId</c>: <c>PanelScope.ExcludedStepIds</c>), which is what keeps the Analyst's own dispatches out of its
/// own mirror — this processor is `Service:Name "processor"` like every other, so its own step
/// records would otherwise satisfy <c>attributes.Result:* and not service.name:"orchestrator"</c> and
/// count itself. Ops-layer (Prometheus) panels have no workflow dimension to filter on at all; see
/// each ops panel's own description and <c>IPanelReader.ReadAsync</c>'s doc comment.
/// </para>
/// <para>
/// <b>THE MAINTENANCE RULE: a panel added to an operator dashboard needs its counterpart here, or
/// the shared language has a hole. NOTHING ENFORCES THIS.</b> The stated design intent — written on
/// <c>ProcessorRow.description</c>, <see cref="PanelDefinition"/> and <c>IPanelReader</c> — is that
/// the Analyst reads the same
/// panels an operator reads: same query, same data, same window, only the rendering differing. But
/// the agent never reads Kibana or Grafana. Every <see cref="PanelDefinition"/> is a hand-written C#
/// re-expression of a dashboard panel, so this is two clients over one database, agreeing only
/// because a human keeps them agreeing. There is no test, no generator and no schema between them;
/// the failure mode is not a broken build but an agent that reads every board it has, finds them
/// clean, and reports no finding over the one metric that would have explained the incident.
/// </para>
/// <para>
/// <b>Audited 2026-09-26, and the gap is wide.</b> (Every metric named below was confirmed present
/// in the live Prometheus at audit time rather than copied from a note — the whole point of this
/// registry is that a panel naming a series that does not exist reads as a confident all-clear.) The operator has 5 Kibana panels and ~60 Grafana
/// panels over ~14 distinct <c>pipeline_*</c> metrics; this registry has 8. Nine metrics the operator
/// can see still have no counterpart here, and three of them are this agent's own recurring failure
/// modes — it can observe that queue wait rose and cannot see that the L2 gate was shut
/// (<c>pipeline_gate_open_ratio</c>, <c>pipeline_gate_trips_total</c>), that the queue was backed up
/// (<c>pipeline_queue_depth</c>), or that a pod restarted inside the same window
/// (<c>pipeline_process_start_timestamp_seconds</c>). Also absent:
/// <c>pipeline_messages_consumed_total</c> (requeue storms), <c>pipeline_messages_produced_total</c>,
/// <c>pipeline_queue_consumers</c> (a queue with no consumer attached),
/// <c>pipeline_gate_probe_duration_seconds</c> (a histogram — only <c>_bucket</c>, <c>_sum</c> and
/// <c>_count</c> series exist, so the bare name matches nothing, exactly as for queue-wait's
/// instrument), <c>pipeline_leader_ratio</c> /
/// <c>pipeline_hydration_admitted_ratio</c>, and the whole <c>skp-baseapi</c> board (5xx, p95,
/// exception rate). On the business side, Kibana's "Whitelist verdicts by value" has no counterpart
/// either. In priority order the next three are <c>gate-open</c>, <c>queue-depth</c> and
/// <c>restarts</c>: they are the panels that explain what the agent already observes.
/// </para>
/// <para>
/// <b>The pair that closed the first hole is worth copying as a shape.</b>
/// <c>refused-messages</c> was added because the session that gave the operator a Kibana refusals
/// panel left the agent without one — the drift happening in real time, in the same session that
/// documented it. Two things made it safe to add: the selector it matches on is a compiled constant
/// shared with the emitter (<see cref="RefusalTemplates"/>), not a literal retyped into the query;
/// and its query was executed against the live store before shipping, because a panel invented
/// without confirming the field or metric exists is a liability the agent will report on with the
/// same confidence as a real one.
/// </para>
/// </summary>
internal static class PanelRegistry
{
    /// <summary>
    /// The data stream every business-layer panel reads. Confirmed by
    /// <c>docs/superpowers/specs/2026-09-22-kibana-operator-dashboard-design.md</c> §3.1.
    /// </summary>
    internal const string ElasticIndex = "logs-generic.otel-default";

    /// <summary>
    /// The rate-window every ops-layer <c>rate()</c>/<c>increase()</c> query uses, matching the
    /// telemetry resolution floor (15s scrape, but a 60s window keeps at least 4 samples under it).
    /// </summary>
    private const string RateWindow = "60s";

    /// <summary>
    /// The label matcher that narrows a Prometheus ops query to the processors the target workflow's
    /// graph uses: <see cref="PrometheusPanelSource"/> replaces <c>{{PROCESSORS}}</c> with the ids,
    /// <c>|</c>-joined. The series carry a <c>processorId</c> label (grafana/dashboards/skp-processor.json
    /// selects on it the same way). Panels about the framework itself (orchestrator) carry no placeholder.
    /// </summary>
    private const string ProcessorSelector = "{processorId=~\"{{PROCESSORS}}\"}";

    /// <summary>
    /// The sentence every processor-scoped ops description carries. <c>pipeline_*</c> series have no
    /// workflow label: narrowing by <c>processorId</c> is the closest the Analyst gets, and a processor
    /// serves every workflow whose graph uses it, so the numbers are never this workflow's alone.
    /// </summary>
    private const string SharedSeries =
        "The series are narrowed to the processors this workflow's graph uses, and are still shared with " +
        "any other workflow that uses those processors (framework-wide telemetry, not workflow-specific).";

    /// <summary>Same, for the orchestrator panels: no processor narrowing exists, the whole framework answers.</summary>
    private const string FrameworkWide =
        "This is framework-wide telemetry: the orchestrator's own, not narrowed to any workflow or processor " +
        "and shared with every workflow the framework runs.";

    /// <summary>The ops panels all end the same way: what an empty reading does and does not mean.</summary>
    private const string SeriesCaveat =
        " An empty reading is never distinguishable from a genuinely quiet series; see " +
        "PanelTrust.NoDataDistinguishable's own caveat for why. The reading also carries seriesCount: how " +
        "many series reported at all in this window. A series missing from the response entirely cannot be " +
        "counted, so seriesCount is a floor, not a census -- a drop in it is meaningful, but a steady value " +
        "is not proof every expected series is present.";

    /// <summary>
    /// The label matchers (without braces) that narrow a processor-queue gauge: the queue name is
    /// <c>processor-&lt;id&gt;</c> and the series also carries <c>processorId</c>.
    /// </summary>
    private const string ProcessorQueueLabels = "queue=~\"processor-({{PROCESSORS}})\",processorId=~\"{{PROCESSORS}}\"";

    /// <summary>
    /// A Prometheus counter, read as its increase within each step bucket: <c>{{STEP}}</c> is replaced by
    /// the step the read uses, so every point is the count in the bucket ending there and the points can be
    /// summed over the window. <c>increase()</c> is reset-safe (a pod restart does not corrupt it). The
    /// trailing <c>or</c> zero-seeds one series per replica that is reporting, so a replica whose counter
    /// never moved reads 0 instead of vanishing -- as the dashboard does.
    /// </summary>
    private static string CounterIncrease(string metric, string labels, string zeroSelector = ProcessorSelector) =>
        $"sum by (service_instance_id) (increase({metric}{{{labels}}}[{{{{STEP}}}}])) or " +
        $"(group by (service_instance_id) (last_over_time(pipeline_gate_open_ratio{zeroSelector}[{{{{STEP}}}}])) * 0)";

    /// <summary>The orchestrator's own series (skp-orchestrator dashboard, $service_name = orchestrator).</summary>
    private const string OrchestratorSelector = "{service_name=\"orchestrator\"}";

    private const string OrchestratorQueueLabels = "queue=~\"orchestrator-.*\",service_name=\"orchestrator\"";

    /// <summary>
    /// The worst replica's memory charge as a share of its limit (0..1), as the dashboards' "Memory vs limit"
    /// stat computes it: per replica charge / limit, then the max.
    /// </summary>
    private static string WorstMemoryShare(string selector, string by) =>
        $"max{by} (max by ({(by.Length == 0 ? "" : "processorId, ")}service_instance_id) (last_over_time(pipeline_container_memory_bytes{selector}[40s])) / " +
        $"max by ({(by.Length == 0 ? "" : "processorId, ")}service_instance_id) (last_over_time(pipeline_container_memory_limit_bytes{selector}[40s])))";

    internal static IReadOnlyList<PanelDefinition> All { get; } =
    [
        new PanelDefinition(
            PanelId: "step-outcomes",
            Layer: "business",
            Description:
                "Counts of step outcomes (Completed, Failed, Cancelled) for the target workflow " +
                "specifically, scoped by attributes.WorkflowId and excluding the orchestrator's own " +
                "duplicate records, read from Elasticsearch's attributes.Result field. This is the " +
                "business-layer summary of whether the monitored workflow is succeeding, failing, " +
                "or being cancelled by policy. The Analyst's own step records never appear here: " +
                "they carry the monitor workflow's id, not the target workflow's." +
                " Scope: outcome records of any fire / stamped in the window, whatever fire they belong to / " +
                "so it includes records of fires that entered before the window began, and misses records " +
                "stamped after the window end, even of fires that entered inside it.",
            Kind: PanelKind.Elastic,
            Query:
                """
                {
                  "size": 0,
                  "track_total_hits": true,
                  "query": {
                    "bool": {
                      "filter": [
                        { "range": { "@timestamp": { "gte": "{{FROM}}", "lte": "{{TO}}" } } },
                        { "exists": { "field": "attributes.Result" } },
                        { "term": { "attributes.WorkflowId": "{{WORKFLOW}}" } }
                      ],
                      "must_not": [
                        { "term": { "resource.attributes.service.name": "orchestrator" } }
                      ]
                    }
                  },
                  "aggs": {
                    "by_result": {
                      "filters": {
                        "filters": {
                          "Completed": { "term": { "attributes.Result": "Completed" } },
                          "Failed": { "term": { "attributes.Result": "Failed" } },
                          "Cancelled": { "term": { "attributes.Result": "Cancelled" } }
                        }
                      }
                    },
                    "earliest": { "min": { "field": "@timestamp" } }
                  }
                }
                """),

        new PanelDefinition(
            PanelId: "step-failures",
            Layer: "business",
            Description:
                "Up to five of the most recent Failed-outcome records (message text, emitting " +
                "scope, step id) for the target workflow specifically, scoped by " +
                "attributes.WorkflowId, alongside the total outcome-record count for the window, " +
                "from Elasticsearch. A cancelled branch is logged at Information and is never a " +
                "failure here -- only attributes.Result: \"Failed\" records for this workflow appear." +
                " Scope: Failed outcome records of any fire, and the window's outcome total / stamped in the " +
                "window, whatever fire they belong to / so a failure of a fire that entered before the window " +
                "is counted here, and one stamped after the window end is not.",
            Kind: PanelKind.Elastic,
            Query:
                """
                {
                  "size": 0,
                  "track_total_hits": true,
                  "query": {
                    "bool": {
                      "filter": [
                        { "range": { "@timestamp": { "gte": "{{FROM}}", "lte": "{{TO}}" } } },
                        { "exists": { "field": "attributes.Result" } },
                        { "term": { "attributes.WorkflowId": "{{WORKFLOW}}" } }
                      ],
                      "must_not": [
                        { "term": { "resource.attributes.service.name": "orchestrator" } }
                      ]
                    }
                  },
                  "aggs": {
                    "failed": {
                      "filter": { "term": { "attributes.Result": "Failed" } },
                      "aggs": {
                        "samples": {
                          "top_hits": {
                            "size": 5,
                            "sort": [ { "@timestamp": "desc" } ],
                            "_source": [
                              "body.text", "scope.name", "attributes.Result",
                              "attributes.StepId", "attributes.WorkflowId", "@timestamp"
                            ]
                          }
                        }
                      }
                    },
                    "earliest": { "min": { "field": "@timestamp" } }
                  }
                }
                """),

        new PanelDefinition(
            PanelId: "entry-throughput",
            Layer: "business",
            Description:
                "How many outcome records the workflow's ENTRY steps (the steps a fire enters through) " +
                "stamped, bucketed over the window, split into Completed, Failed and Cancelled, from " +
                "Elasticsearch. This is the workflow's intake as the pipeline saw it: a flat zero in a " +
                "bucket while the entry steps are normally busy means nothing entered. An outcome record is " +
                "written when the entry step FINISHES an item, so an item still in flight is not yet counted. " +
                "totalOutcomeRecords is every outcome record of the workflow in the window (the trust scope: " +
                "above zero the workflow was reporting, so a zero bucket is a fact, not a silence); " +
                "entryRecords is the part of it stamped by the entry steps. bucket names the bucket width." +
                " Scope: outcome records of the entry steps of any fire / stamped in the window / so it " +
                "includes records of fires that entered before the window began, and misses records stamped " +
                "after the window end.",
            Kind: PanelKind.Elastic,
            Query:
                """
                {
                  "size": 0,
                  "track_total_hits": true,
                  "query": {
                    "bool": {
                      "filter": [
                        { "range": { "@timestamp": { "gte": "{{FROM}}", "lte": "{{TO}}" } } },
                        { "exists": { "field": "attributes.Result" } },
                        { "term": { "attributes.WorkflowId": "{{WORKFLOW}}" } }
                      ],
                      "must_not": [
                        { "term": { "resource.attributes.service.name": "orchestrator" } }
                      ]
                    }
                  },
                  "aggs": {
                    "entry": {
                      "filter": {
                        "terms": { "attributes.StepId": [ {{ENTRY_STEPS}} ] }
                      },
                      "aggs": {
                        "over_time": {
                          "date_histogram": {
                            "field": "@timestamp",
                            "fixed_interval": "{{BUCKET_FIXED}}",
                            "min_doc_count": 0,
                            "extended_bounds": { "min": "{{FROM}}", "max": "{{TO}}" }
                          },
                          "aggs": {
                            "by_result": {
                              "filters": {
                                "filters": {
                                  "Completed": { "term": { "attributes.Result": "Completed" } },
                                  "Failed": { "term": { "attributes.Result": "Failed" } },
                                  "Cancelled": { "term": { "attributes.Result": "Cancelled" } }
                                }
                              }
                            }
                          }
                        }
                      }
                    },
                    "earliest": { "min": { "field": "@timestamp" } }
                  }
                }
                """),

        new PanelDefinition(
            PanelId: "step-outcomes-by-step",
            Layer: "business",
            Description:
                "Outcome records (Completed, Failed, Cancelled) of the target workflow per STEP and per time " +
                "bucket, from Elasticsearch: the bucketed counterpart of step-outcomes, which only totals " +
                "the window. Use it to see WHICH step a burst of failures or cancellations came from and " +
                "WHEN: each step lists its buckets in order, bucket names the width. A step with no record in " +
                "a bucket shows zeros; a step that wrote nothing in the whole window is absent. totalOutcomeRecords is " +
                "every outcome record of the workflow in the window (the trust scope: above zero the workflow " +
                "was reporting, so a zero bucket is a fact, not a silence). At most 50 steps are listed." +
                " Scope: outcome records of any fire / stamped in the window, whatever fire they belong to / " +
                "so it includes records of fires that entered before the window began, and misses records " +
                "stamped after the window end.",
            Kind: PanelKind.Elastic,
            Query:
                """
                {
                  "size": 0,
                  "track_total_hits": true,
                  "query": {
                    "bool": {
                      "filter": [
                        { "range": { "@timestamp": { "gte": "{{FROM}}", "lte": "{{TO}}" } } },
                        { "exists": { "field": "attributes.Result" } },
                        { "term": { "attributes.WorkflowId": "{{WORKFLOW}}" } }
                      ],
                      "must_not": [
                        { "term": { "resource.attributes.service.name": "orchestrator" } }
                      ]
                    }
                  },
                  "aggs": {
                    "over_time": {
                      "date_histogram": {
                        "field": "@timestamp",
                        "fixed_interval": "{{BUCKET_FIXED}}",
                        "min_doc_count": 0,
                        "extended_bounds": { "min": "{{FROM}}", "max": "{{TO}}" }
                      },
                      "aggs": {
                        "by_step": {
                          "terms": { "field": "attributes.StepId", "size": 50 },
                          "aggs": {
                            "by_result": {
                              "filters": {
                                "filters": {
                                  "Completed": { "term": { "attributes.Result": "Completed" } },
                                  "Failed": { "term": { "attributes.Result": "Failed" } },
                                  "Cancelled": { "term": { "attributes.Result": "Cancelled" } }
                                }
                              }
                            }
                          }
                        }
                      }
                    },
                    "earliest": { "min": { "field": "@timestamp" } }
                  }
                }
                """),

        // queue-wait and produce-duration are a matched pair: same estimator (a count-weighted mean,
        // rate(sum)/rate(count) -- never avg() of per-series ratios), same single grouping key
        // (service_instance_id alone). "queue" and "destination" are different label spaces with no
        // given mapping between them, so grouping either panel by its own extra label would make the
        // subtraction the two panels exist for undefined. Replica is the one dimension both
        // instruments share, so it is the only one either panel groups by.
        new PanelDefinition(
            PanelId: "queue-wait",
            Layer: "ops",
            Description:
                "Mean seconds a message sat in the broker before a consumer picked it up, from " +
                "Prometheus, grouped by replica only (service_instance_id, never instance -- " +
                "instance is the scrape target). " + SharedSeries +
                "About 12 of every ~13ms in this number is the sender's own publisher confirm, " +
                "double-counted: subtract the produce-duration panel's mean, for the SAME " +
                "service_instance_id, to approximate the true broker wait -- both panels use the " +
                "identical estimator and grouping, which makes the subtraction meaningful, but it " +
                "remains an approximation because the two instruments count different message " +
                "populations (consumed versus published) over the same window. An empty reading " +
                "here is never distinguishable from a genuinely idle broker; see " +
                "PanelTrust.NoDataDistinguishable's own caveat for why. The reading also carries " +
                "seriesCount: how many replicas reported at all in this window. A replica missing " +
                "from the response entirely cannot be counted, so seriesCount is a floor, not a " +
                "census -- a drop in it is meaningful, but a steady value is not proof every " +
                "expected replica is present." +
                " Scope: messages of every workflow that uses these processors, on each replica / a rate over the trailing 60 seconds, " +
                "evaluated every 15 seconds / so the first minute of the window includes traffic from before it.",
            Kind: PanelKind.Prometheus,
            Query:
                $"sum by (service_instance_id) " +
                $"(rate(pipeline_queue_wait_seconds_sum{ProcessorSelector}[{RateWindow}])) / " +
                $"sum by (service_instance_id) " +
                $"(rate(pipeline_queue_wait_seconds_count{ProcessorSelector}[{RateWindow}]))"),

        new PanelDefinition(
            PanelId: "produce-duration",
            Layer: "ops",
            Description:
                "Mean seconds a publish call spent waiting on its own broker confirm, from " +
                "Prometheus, grouped by replica only (service_instance_id) -- matching queue-wait's " +
                "grouping and estimator exactly, so queue-wait's mean minus this panel's mean, for " +
                "the same service_instance_id, approximates the time a message actually spent " +
                "waiting in the broker rather than in the sender's own confirm. It is an " +
                "approximation, not an exact join: the two instruments count different message " +
                "populations (published here versus consumed on queue-wait) over the same window, " +
                "not the same individual messages. " + SharedSeries +
                " An empty reading is never distinguishable " +
                "from a genuinely idle publisher; see PanelTrust.NoDataDistinguishable's own caveat " +
                "for why. The reading also carries seriesCount: how many replicas reported at all in " +
                "this window. A replica missing from the response entirely cannot be counted, so " +
                "seriesCount is a floor, not a census -- a drop in it is meaningful, but a steady " +
                "value is not proof every expected replica is present." +
                " Scope: messages of every workflow that uses these processors, on each replica / a rate over the trailing 60 seconds, " +
                "evaluated every 15 seconds / so the first minute of the window includes traffic from before it.",
            Kind: PanelKind.Prometheus,
            Query:
                $"sum by (service_instance_id) " +
                $"(rate(pipeline_produce_duration_seconds_sum{ProcessorSelector}[{RateWindow}])) / " +
                $"sum by (service_instance_id) " +
                $"(rate(pipeline_produce_duration_seconds_count{ProcessorSelector}[{RateWindow}]))"),

        new PanelDefinition(
            PanelId: "consumer-duration-mean",
            Layer: "ops",
            Description:
                "Mean seconds a delivery was held end to end -- from arrival to whatever the " +
                "consumer decided to do with it -- from Prometheus, grouped by queue, disposition " +
                "and replica (service_instance_id). Disposition is not optional to include: " +
                "collapsing it averages a slow success together with a slow requeue into a number " +
                "describing neither, and during a store outage every bounced delivery is requeued, " +
                "which would read as processing latency if disposition were dropped. Read the mean, " +
                "not a quantile: the bucket ladder is coarser than the system at typical sample " +
                "counts. " + SharedSeries +
                " An empty series is never distinguishable from a " +
                "genuinely idle replica; see PanelTrust.NoDataDistinguishable's own caveat for why. " +
                "The reading also carries seriesCount: how many replicas reported at all in this " +
                "window. A replica missing from the response entirely cannot be counted, so " +
                "seriesCount is a floor, not a census -- a drop in it is meaningful, but a steady " +
                "value is not proof every expected replica is present." +
                " Scope: messages of every workflow that uses these processors, on each replica / a rate over the trailing 60 seconds, " +
                "evaluated every 15 seconds / so the first minute of the window includes traffic from before it.",
            Kind: PanelKind.Prometheus,
            Query:
                $"sum by (queue, disposition, service_instance_id) " +
                $"(rate(pipeline_consumer_duration_seconds_sum{ProcessorSelector}[{RateWindow}])) / " +
                $"sum by (queue, disposition, service_instance_id) " +
                $"(rate(pipeline_consumer_duration_seconds_count{ProcessorSelector}[{RateWindow}]))"),

        new PanelDefinition(
            PanelId: "processor-liveness",
            Layer: "ops",
            Description:
                "Whether each replica's identity was ready over the trailing 40 seconds (1 = " +
                "ready), from Prometheus, grouped by replica (service_instance_id -- the pod name, " +
                "so never compare it across a restart). " + SharedSeries +
                " A replica that drops out of this panel's " +
                "series entirely has stopped reporting, which is a different failure than reporting " +
                "unready -- and because this is Prometheus, that silence is never distinguishable " +
                "from a genuinely idle series; see PanelTrust.NoDataDistinguishable's own caveat. " +
                "The reading also carries seriesCount: how many replicas reported at all in this " +
                "window. A replica missing from the response entirely cannot be counted, so " +
                "seriesCount is a floor, not a census -- a drop in it is meaningful, but a steady " +
                "value is not proof every expected replica is present." +
                " Scope: each replica's identity / the worst value over the trailing 40 seconds, evaluated " +
                "every 15 seconds / so the first 40 seconds of the window include state from before it.",
            Kind: PanelKind.Prometheus,
            Query: $"min by (service_instance_id) (last_over_time(pipeline_identity_ready_ratio{ProcessorSelector}[40s]))"),

        // THE ONE PANEL THAT SHOWS WORK THAT WAS THROWN AWAY. Every other panel here reports what
        // the pipeline DID -- an outcome it recorded, a latency it measured. A message refused by
        // GatedQueueConsumer and dead-lettered produced no StepOutcome at all, so it is invisible to
        // step-outcomes and step-failures by construction (both require attributes.Result), and it
        // moves no latency series. Without this panel the agent can read every other board clean and
        // call report_no_finding over a window in which the deployment was silently losing work --
        // which is exactly the "confident quiet result over a blind spot" IPanelReader warns about.
        new PanelDefinition(
            PanelId: "dead-letter-depth",
            Layer: "ops",
            Description:
                "How many messages are sitting in each dead-letter queue right now: work that was " +
                "refused and has not been dealt with, from Prometheus, grouped by queue. This is a " +
                "LEVEL, not a rate -- a parked message stays counted until a human drains the " +
                "queue, so a non-zero value means the loss is still outstanding, however long ago " +
                "it happened. Grouped with max rather than sum because every replica of a role " +
                "probes the SAME shared queue and reports the same number: summing three " +
                "orchestrator replicas turns a depth of 10 into 30. " + SharedSeries +
                " A dead-letter queue belongs to a queue, not to a workflow, so this panel says work " +
                "was lost but never whose -- the refusal log records carry the workflow id and this " +
                "panel cannot show them. " +
                "ZERO HERE IS A REPORT, WHICH IS THE OPPOSITE OF EVERY OTHER PROMETHEUS PANEL ON " +
                "THIS LIST: the probe publishes 0 explicitly for a queue it read and found empty, " +
                "so a series present and reading 0 IS a confirmed all-clear and is distinguishable " +
                "from a blind spot. A series that is ABSENT is not: it means no process is probing " +
                "that queue at all -- every replica of its owner is down, or the instrument was " +
                "never wired -- which is a gap in the evidence, not an empty queue. Do not read a " +
                "missing queue as a healthy one. In a healthy deployment nearly every series is a " +
                "flat zero; a non-zero series, a rising one, or one that disappears is the signal. " +
                "The reading also carries seriesCount: how many dead-letter queues reported at all " +
                "in this window. It is a floor, not a census -- a queue whose owning process is " +
                "entirely down cannot report and cannot be counted, so a steady seriesCount is not " +
                "proof every expected queue is present. " +
                "The probe behind it runs on a five-minute backstop and is also read immediately " +
                "whenever something is parked, so a new park shows up promptly while a manual drain " +
                "can take up to five minutes to appear." +
                " Scope: queue depth across every workflow / a level sampled every 15 seconds across the " +
                "window / so its first sample already includes anything parked before the window.",
            Kind: PanelKind.Prometheus,
            Query: $"max by (queue) (pipeline_deadletter_depth{ProcessorSelector})"),

        new PanelDefinition(
            PanelId: "queue-depth",
            Layer: "ops",
            Description:
                "Messages ready and not yet taken by a consumer, per processor queue and replica, from " +
                "Prometheus (the broker's own passive declare, last value over 40 seconds). A LEVEL, not " +
                "a rate: a depth that keeps rising means the consumers are not keeping up or are not " +
                "there -- read it with queue-consumers, which says whether anything is attached. " + SharedSeries +
                SeriesCaveat +
                " Scope: the queue of every processor in this workflow's graph / a level sampled every 15 " +
                "seconds across the window / so its first sample already includes a backlog from before it.",
            Kind: PanelKind.Prometheus,
            Query:
                $"(max by (queue, service_instance_id) (last_over_time(pipeline_queue_depth{{{ProcessorQueueLabels}}}[40s]))) or " +
                $"(group by (queue, service_instance_id) (last_over_time(pipeline_queue_depth{{{ProcessorQueueLabels}}}[{{{{STEP}}}}])) * 0)"),

        new PanelDefinition(
            PanelId: "queue-consumers",
            Layer: "ops",
            Description:
                "How many consumers THE BROKER has attached to each processor queue, per replica, from " +
                "Prometheus. 0 means nothing is listening: messages pile up in queue-depth with no one to " +
                "take them. A LEVEL, not a rate. " + SharedSeries +
                SeriesCaveat +
                " Scope: the queue of every processor in this workflow's graph / a level sampled every 15 " +
                "seconds across the window / so its first sample already reflects state from before it.",
            Kind: PanelKind.Prometheus,
            Query:
                $"max by (queue, service_instance_id) " +
                $"(last_over_time(pipeline_queue_consumers{{{ProcessorQueueLabels}}}[40s]))"),

        new PanelDefinition(
            PanelId: "restarts",
            Layer: "ops",
            Description:
                "How many replicas of each processor STARTED inside each bucket, from Prometheus: a bucket's value " +
                "is the number of replicas whose process start timestamp falls within that bucket's width " +
                "(0 = no restart). Each value is per bucket, so the points can be summed over the window. A " +
                "Deployment gives every restart a new pod name (service_instance_id), so the count is by " +
                "processorId, not by replica. " + SharedSeries +
                SeriesCaveat +
                " Scope: the replicas of every processor in this workflow's graph / a count per bucket, " +
                "evaluated at each step / so the first bucket can include a start from just before the window.",
            Kind: PanelKind.Prometheus,
            Query:
                $"count by (processorId) (max_over_time(pipeline_process_start_timestamp_seconds{ProcessorSelector}[{{{{STEP}}}}]) >= time() - {{{{STEP_SECONDS}}}}) or " +
                $"(0 * count by (processorId) (max_over_time(pipeline_process_start_timestamp_seconds{ProcessorSelector}[{{{{STEP}}}}])))"),

        new PanelDefinition(
            PanelId: "gate-open",
            Layer: "ops",
            Description:
                "Whether each replica's L2 gate is open (1) or shut (0), and how often it tripped, from " +
                "Prometheus. Two series per replica: kind=\"gate\" is the last gate value over 40 seconds; " +
                "kind=\"trips\" is the number of trips in each bucket (per bucket, so the points can be " +
                "summed over the window). A shut gate refuses work, which is why queue wait rises and messages are " +
                "requeued while nothing is reported as failed. " + SharedSeries +
                SeriesCaveat +
                " Scope: each replica of every processor in this workflow's graph / the gate value sampled " +
                "every 15 seconds and the trips per bucket / so the first bucket can include a trip from just before the window.",
            Kind: PanelKind.Prometheus,
            Query:
                $"label_replace(last_over_time(pipeline_gate_open_ratio{ProcessorSelector}[40s]), \"kind\", \"gate\", \"\", \"\") or " +
                $"label_replace(sum by (service_instance_id) (increase(pipeline_gate_trips_total{ProcessorSelector}[{{{{STEP}}}}])), \"kind\", \"trips\", \"\", \"\")"),

        new PanelDefinition(
            PanelId: "not-acked",
            Layer: "ops",
            Description:
                "Deliveries a consumer did NOT acknowledge -- disposition requeued or parked -- per replica, " +
                "from Prometheus, as a count per bucket (each value is the increase within that bucket, reset-safe, " +
                "so the points can be summed over the window). Requeued is put back and retried; " +
                "parked is dead-lettered. A replica present at 0 is reporting and not refusing anything. " +
                SharedSeries + SeriesCaveat +
                " Scope: deliveries of every workflow that uses these processors, on each replica / a " +
                "count per bucket / so the first bucket can include a refusal from just before the window.",
            Kind: PanelKind.Prometheus,
            Query: CounterIncrease(
                "pipeline_messages_consumed_total",
                "processorId=~\"{{PROCESSORS}}\",processorId!=\"\",disposition=~\"requeued|parked\"")),

        new PanelDefinition(
            PanelId: "produce-faults",
            Layer: "ops",
            Description:
                "Publishes whose outcome was not accepted -- transient, unroutable or refused -- per " +
                "replica, from Prometheus, as a count per bucket (each value is the increase within that bucket, reset-safe, " +
                "so the points can be summed over the window). A fault here is a message the sender failed to hand to the broker, so the " +
                "next step never saw it. A replica present at 0 is reporting and publishing cleanly. " +
                SharedSeries + SeriesCaveat +
                " Scope: publishes of every workflow that uses these processors, on each replica / a " +
                "count per bucket / so the first bucket can include a fault from just before the window.",
            Kind: PanelKind.Prometheus,
            Query: CounterIncrease(
                "pipeline_messages_produced_total",
                "processorId=~\"{{PROCESSORS}}\",processorId!=\"\",outcome=~\"transient|unroutable|refused\"")),

        new PanelDefinition(
            PanelId: "memory-vs-limit",
            Layer: "ops",
            Description:
                "Each replica's container memory charge against its limit, in bytes, from Prometheus (the " +
                "container's own cgroup): kind=\"charge\" and kind=\"limit\". When the charge reaches the " +
                "limit the kernel OOM-kills the container, or the .NET runtime starts throwing " +
                "OutOfMemoryException first -- a charge climbing toward its limit predicts a restart. " +
                SharedSeries + SeriesCaveat +
                " Scope: each replica of every processor in this workflow's graph / a level sampled every 15 " +
                "seconds across the window / so the first sample already includes memory held from before it.",
            Kind: PanelKind.Prometheus,
            Query:
                $"label_replace(max by (service_instance_id) (pipeline_container_memory_bytes{ProcessorSelector}), \"kind\", \"charge\", \"\", \"\") or " +
                $"label_replace(max by (service_instance_id) (pipeline_container_memory_limit_bytes{ProcessorSelector}), \"kind\", \"limit\", \"\", \"\")"),

        new PanelDefinition(
            PanelId: "orchestrator-leader",
            Layer: "ops",
            Description:
                "Which orchestrator replica holds the leader lease (1) and which does not (0), from " +
                "Prometheus, per replica. Exactly one replica should read 1; none means nothing is " +
                "scheduling, and a value that moves between replicas means the lease changed hands. " +
                FrameworkWide + SeriesCaveat +
                " Scope: every orchestrator replica / a level sampled every 15 seconds / so the first " +
                "sample reflects the lease as it stood before the window.",
            Kind: PanelKind.Prometheus,
            Query: "last_over_time(pipeline_leader_ratio{service_name=\"orchestrator\"}[40s])"),

        new PanelDefinition(
            PanelId: "orchestrator-hydration",
            Layer: "ops",
            Description:
                "Whether each orchestrator replica has been admitted past hydration (1) or not (0), from " +
                "Prometheus. One-shot: a replica turns 1 once and stays there for the life of the process, " +
                "so a replica stuck at 0 never finished loading its state and is not doing work. " +
                FrameworkWide + SeriesCaveat +
                " Scope: every orchestrator replica / a level sampled every 15 seconds / so the first " +
                "sample reflects state from before the window.",
            Kind: PanelKind.Prometheus,
            Query: "last_over_time(pipeline_hydration_admitted_ratio{service_name=\"orchestrator\"}[40s])"),

        // THE ORCHESTRATOR'S OWN HEALTH (user ruling 2026-11-29): the processor panels above are narrowed by
        // processorId, which the orchestrator's series do not carry, so until these were added the agent was
        // blind to the one service every workflow depends on. Each is the processor panel's twin over
        // service_name="orchestrator", copied from the skp-orchestrator dashboard.
        new PanelDefinition(
            PanelId: "orchestrator-gate-open",
            Layer: "ops",
            Description:
                "The orchestrator's own L2 gate, from Prometheus, per replica: kind=\"gate\" is whether the gate is " +
                "open over the trailing 40 seconds (1 = open, 0 = shut), kind=\"trips\" is the number of trips per " +
                "bucket (per bucket, so the points can be summed over the window). A shut orchestrator gate stops " +
                "dispatching for every workflow while nothing is reported as failed. " + FrameworkWide + SeriesCaveat +
                " Scope: every orchestrator replica / the gate sampled every 15 seconds and the trips per bucket / so " +
                "the first bucket can include a trip from just before the window.",
            Kind: PanelKind.Prometheus,
            Query:
                $"label_replace(last_over_time(pipeline_gate_open_ratio{OrchestratorSelector}[40s]), \"kind\", \"gate\", \"\", \"\") or " +
                $"label_replace(sum by (service_instance_id) (increase(pipeline_gate_trips_total{OrchestratorSelector}[{{{{STEP}}}}])), \"kind\", \"trips\", \"\", \"\")"),

        new PanelDefinition(
            PanelId: "orchestrator-not-acked",
            Layer: "ops",
            Description:
                "Deliveries the orchestrator did not acknowledge (requeued or parked), per replica, from Prometheus, " +
                "as a count per bucket (each value is the increase within that bucket, reset-safe, so the points can " +
                "be summed over the window). These are step results and dispatch messages the orchestrator itself " +
                "refused. A replica present at 0 is reporting and not refusing anything. " + FrameworkWide + SeriesCaveat +
                " Scope: every orchestrator replica / count per bucket / so the first bucket can include a refusal " +
                "from just before the window.",
            Kind: PanelKind.Prometheus,
            Query: CounterIncrease("pipeline_messages_consumed_total",
                "service_name=\"orchestrator\",disposition=~\"requeued|parked\"", OrchestratorSelector)),

        new PanelDefinition(
            PanelId: "orchestrator-produce-faults",
            Layer: "ops",
            Description:
                "Messages the orchestrator failed to hand to the broker (transient, unroutable or refused), per " +
                "replica, from Prometheus, as a count per bucket (each value is the increase within that bucket, " +
                "reset-safe, so the points can be summed over the window). A fault here is a dispatch or a result " +
                "that never left the orchestrator. A replica present at 0 is publishing cleanly. " + FrameworkWide + SeriesCaveat +
                " Scope: every orchestrator replica / count per bucket / so the first bucket can include a fault from " +
                "just before the window.",
            Kind: PanelKind.Prometheus,
            Query: CounterIncrease("pipeline_messages_produced_total",
                "service_name=\"orchestrator\",outcome=~\"transient|unroutable|refused\"", OrchestratorSelector)),

        new PanelDefinition(
            PanelId: "orchestrator-dead-letter-depth",
            Layer: "ops",
            Description:
                "How many messages sit in each dead-letter queue the orchestrator probes, from Prometheus, grouped " +
                "by queue: a LEVEL, not a rate. Grouped with max because every orchestrator replica probes the same " +
                "shared queue. ZERO HERE IS A REPORT: the probe publishes 0 for a queue it read and found empty, so " +
                "a series present at 0 is a confirmed all-clear; an ABSENT series means nothing is probing that queue. " +
                FrameworkWide + SeriesCaveat +
                " Scope: every dead-letter queue the orchestrator probes / a level sampled across the window / so its " +
                "first sample already includes anything parked before the window.",
            Kind: PanelKind.Prometheus,
            Query: $"max by (queue) (pipeline_deadletter_depth{OrchestratorSelector})"),

        new PanelDefinition(
            PanelId: "orchestrator-restarts",
            Layer: "ops",
            Description:
                "Orchestrator restarts, from Prometheus: each value is the number of orchestrator replicas whose " +
                "process start timestamp falls within that bucket's width (0 = no restart). Each value is per bucket, " +
                "so the points can be summed over the window. " + FrameworkWide + SeriesCaveat +
                " Scope: the orchestrator as a whole / count per bucket, evaluated at each step / so the first bucket " +
                "can include a start from just before the window.",
            Kind: PanelKind.Prometheus,
            Query:
                $"count by (service_name) (max_over_time(pipeline_process_start_timestamp_seconds{OrchestratorSelector}[{{{{STEP}}}}]) >= time() - {{{{STEP_SECONDS}}}}) or " +
                $"(0 * count by (service_name) (max_over_time(pipeline_process_start_timestamp_seconds{OrchestratorSelector}[{{{{STEP}}}}])))"),

        new PanelDefinition(
            PanelId: "orchestrator-memory-vs-limit",
            Layer: "ops",
            Description:
                "Each orchestrator replica's container memory charge against its limit, in bytes, from Prometheus: " +
                "kind=\"charge\" and kind=\"limit\". A charge climbing toward its limit predicts an OOM kill, which " +
                "stops dispatching for every workflow until the replica is back. " + FrameworkWide + SeriesCaveat +
                " Scope: every orchestrator replica / a level sampled every 15 seconds across the window / so the " +
                "first sample already includes memory held from before it.",
            Kind: PanelKind.Prometheus,
            Query:
                $"label_replace(max by (service_instance_id) (pipeline_container_memory_bytes{OrchestratorSelector}), \"kind\", \"charge\", \"\", \"\") or " +
                $"label_replace(max by (service_instance_id) (pipeline_container_memory_limit_bytes{OrchestratorSelector}), \"kind\", \"limit\", \"\", \"\")"),

        new PanelDefinition(
            PanelId: "orchestrator-memory-worst-replica",
            Layer: "ops",
            Description:
                "The orchestrator's worst replica: the highest memory charge as a share of its own limit across its " +
                "replicas (0..1; 1 = at the limit), from Prometheus, as the skp-orchestrator dashboard's Memory vs " +
                "limit stat computes it. One series. " + FrameworkWide + SeriesCaveat +
                " Scope: the orchestrator as a whole / a level sampled every 15 seconds / so the first sample already " +
                "reflects memory held from before the window.",
            Kind: PanelKind.Prometheus,
            Query: WorstMemoryShare(OrchestratorSelector, "")),

        new PanelDefinition(
            PanelId: "orchestrator-queue-depth",
            Layer: "ops",
            Description:
                "How many messages are waiting in each orchestrator queue (orchestrator-*), per replica, from " +
                "Prometheus. A LEVEL, not a rate: a depth that keeps rising means the orchestrator is not keeping " +
                "up with step results or dispatch requests. " + FrameworkWide + SeriesCaveat +
                " Scope: every orchestrator queue / a level sampled every 15 seconds across the window / so its first " +
                "sample already includes a backlog from before it.",
            Kind: PanelKind.Prometheus,
            Query:
                $"(max by (queue, service_instance_id) (last_over_time(pipeline_queue_depth{{{OrchestratorQueueLabels}}}[40s]))) or " +
                $"(group by (queue, service_instance_id) (last_over_time(pipeline_queue_depth{{{OrchestratorQueueLabels}}}[{{{{STEP}}}}])) * 0)"),

        new PanelDefinition(
            PanelId: "orchestrator-queue-consumers",
            Layer: "ops",
            Description:
                "How many consumers are attached to each orchestrator queue (orchestrator-*), per replica, from " +
                "Prometheus. A LEVEL, not a rate: 0 on a queue means nothing is taking its messages. " + FrameworkWide + SeriesCaveat +
                " Scope: every orchestrator queue / a level sampled every 15 seconds across the window / so its first " +
                "sample already reflects state from before it.",
            Kind: PanelKind.Prometheus,
            Query:
                $"max by (queue, service_instance_id) " +
                $"(last_over_time(pipeline_queue_consumers{{{OrchestratorQueueLabels}}}[40s]))"),

        new PanelDefinition(
            PanelId: "orchestrator-queue-wait",
            Layer: "ops",
            Description:
                "Mean seconds a message sat in the broker before an orchestrator replica picked it up, from " +
                "Prometheus, per replica (service_instance_id). It includes the sender's own publisher confirm; " +
                "subtract orchestrator-produce-duration's mean for an approximation of the true broker wait. " +
                FrameworkWide + SeriesCaveat +
                " Scope: every orchestrator replica / a rate over the trailing 60 seconds, evaluated every 15 seconds " +
                "/ so the first minute of the window includes traffic from before it.",
            Kind: PanelKind.Prometheus,
            Query:
                $"sum by (service_instance_id) " +
                $"(rate(pipeline_queue_wait_seconds_sum{OrchestratorSelector}[{RateWindow}])) / " +
                $"sum by (service_instance_id) " +
                $"(rate(pipeline_queue_wait_seconds_count{OrchestratorSelector}[{RateWindow}]))"),

        new PanelDefinition(
            PanelId: "orchestrator-consumer-duration-mean",
            Layer: "ops",
            Description:
                "Mean seconds the orchestrator held a delivery end to end, from Prometheus, grouped by queue, " +
                "disposition and replica: a slow success and a slow requeue are different things, so disposition is " +
                "kept. Read the mean, not a quantile. " + FrameworkWide + SeriesCaveat +
                " Scope: every orchestrator replica / a rate over the trailing 60 seconds, evaluated every 15 seconds " +
                "/ so the first minute of the window includes traffic from before it.",
            Kind: PanelKind.Prometheus,
            Query:
                $"sum by (queue, disposition, service_instance_id) " +
                $"(rate(pipeline_consumer_duration_seconds_sum{OrchestratorSelector}[{RateWindow}])) / " +
                $"sum by (queue, disposition, service_instance_id) " +
                $"(rate(pipeline_consumer_duration_seconds_count{OrchestratorSelector}[{RateWindow}]))"),

        new PanelDefinition(
            PanelId: "orchestrator-produce-duration",
            Layer: "ops",
            Description:
                "Mean seconds an orchestrator publish waited on its own broker confirm, from Prometheus, per replica " +
                "-- the same estimator and grouping as orchestrator-queue-wait, so the two can be subtracted as an " +
                "approximation. " + FrameworkWide + SeriesCaveat +
                " Scope: every orchestrator replica / a rate over the trailing 60 seconds, evaluated every 15 seconds " +
                "/ so the first minute of the window includes traffic from before it.",
            Kind: PanelKind.Prometheus,
            Query:
                $"sum by (service_instance_id) " +
                $"(rate(pipeline_produce_duration_seconds_sum{OrchestratorSelector}[{RateWindow}])) / " +
                $"sum by (service_instance_id) " +
                $"(rate(pipeline_produce_duration_seconds_count{OrchestratorSelector}[{RateWindow}]))"),

        new PanelDefinition(
            PanelId: "memory-worst-replica",
            Layer: "ops",
            Description:
                "Each processor's worst replica: the highest memory charge as a share of its own limit (0..1; 1 = at " +
                "the limit), from Prometheus, one series per processorId, as the skp-processor dashboard's Memory vs " +
                "limit stat computes it for the selected processor. Use it to see at a glance which processor is " +
                "closest to an OOM kill; memory-vs-limit has the bytes behind it. " + SharedSeries + SeriesCaveat +
                " Scope: each processor in this workflow's graph / a level sampled every 15 seconds / so the first " +
                "sample already reflects memory held from before the window.",
            Kind: PanelKind.Prometheus,
            Query: WorstMemoryShare(ProcessorSelector, " by (processorId)")),

        // THE BUSINESS COUNTERPART TO dead-letter-depth, AND THE ONLY PANEL THAT CAN SAY WHOSE WORK
        // WAS LOST. The two are deliberately not redundant: depth is a level with no attribution,
        // this is an event stream scoped to one workflow. Added because the session that gave the
        // operator a Kibana refusals panel left the agent without a counterpart -- which is exactly
        // the drift this registry has no detector for. See the maintenance rule above.
        new PanelDefinition(
            PanelId: "refused-messages",
            Layer: "business",
            Description:
                "Messages the pipeline REFUSED for the target workflow: work that was thrown away " +
                "rather than completed or failed, from Elasticsearch, counted by queue and split " +
                "into the two outcomes a refusal can have, with up to five of the most recent " +
                "records and the exception that caused each one. A refused message produces no " +
                "StepOutcome at all, so it is invisible to step-outcomes and step-failures by " +
                "construction -- both require attributes.Result and a refusal has none. " +
                "THE TWO OUTCOMES MEAN DIFFERENT THINGS AND THE DIFFERENCE IS ACTIONABLE: " +
                "`parked` means the broker was told, so the message IS in that queue's dead-letter " +
                "queue and can be recovered; `notParked` means the channel died before the broker " +
                "heard the rejection, so the message was REDELIVERED instead and there is nothing " +
                "in a dead-letter queue to go and look at -- do not send anyone hunting for it. " +
                "EVENTS IN THIS WINDOW, NOT A LEVEL, which is the whole difference from " +
                "dead-letter-depth: that panel reports how many messages are sitting in each " +
                "dead-letter queue right now, with no attribution at all, however long ago they " +
                "got there. Read the pair together. Refusals here with depth flat means the parks " +
                "are landing elsewhere or being drained; depth above zero with no refusals here " +
                "means loss that is still outstanding but happened before this window or belonged " +
                "to another workflow; refusals here AND rising depth means this workflow is losing " +
                "work right now. " +
                "A zero here is a genuine all-clear whenever the reading is trusted, because the " +
                "query counts every record for this workflow in the window and narrows to refusals " +
                "only inside the aggregation: totalWorkflowRecords above zero proves the workflow " +
                "was reporting, which makes refusedCount zero a fact rather than a silence. " +
                "Its two limits both make it UNDER-report. A refusal that carries no workflow id " +
                "is invisible here, because the id reaches the record only through the delivery's " +
                "own headers and a message parked before the sender stamped them carries none -- " +
                "that is real lost work this panel cannot see, and dead-letter-depth is the " +
                "cross-check, because a queue depth needs no attribution to be counted. And " +
                "byQueue keeps only the ten busiest queues, so a wide spread of single refusals " +
                "can be undercounted there while refusedCount still totals them all. " +
                "Samples carry the exception type and message -- which is WHY the message was " +
                "refused, and the most useful field on the record -- but never the stack trace." +
                " Scope: refusal events for this workflow, of any fire / stamped in the window / an event, so " +
                "a refusal before the window is never here even if its message still sits in a dead-letter " +
                "queue.",
            Kind: PanelKind.Elastic,
            Query: WithRefusalTemplates(
                """
                {
                  "size": 0,
                  "track_total_hits": true,
                  "query": {
                    "bool": {
                      "filter": [
                        { "range": { "@timestamp": { "gte": "{{FROM}}", "lte": "{{TO}}" } } },
                        { "term": { "attributes.WorkflowId": "{{WORKFLOW}}" } }
                      ]
                    }
                  },
                  "aggs": {
                    "refusals": {
                      "filter": {
                        "terms": {
                          "attributes.{OriginalFormat}": [ "$PARKED$", "$NOT_PARKED$" ]
                        }
                      },
                      "aggs": {
                        "by_queue": {
                          "terms": {
                            "field": "attributes.Queue",
                            "size": 10,
                            "missing": "(unnamed queue)"
                          }
                        },
                        "by_outcome": {
                          "filters": {
                            "filters": {
                              "parked": {
                                "term": { "attributes.{OriginalFormat}": "$PARKED$" }
                              },
                              "notParked": {
                                "term": { "attributes.{OriginalFormat}": "$NOT_PARKED$" }
                              }
                            }
                          }
                        },
                        "samples": {
                          "top_hits": {
                            "size": 5,
                            "sort": [ { "@timestamp": "desc" } ],
                            "_source": [
                              "@timestamp", "attributes.Queue", "attributes.Type",
                              "attributes.exception.type", "attributes.exception.message",
                              "attributes.StepId", "attributes.ProcessorId",
                              "attributes.{OriginalFormat}"
                            ]
                          }
                        }
                      }
                    },
                    "earliest": { "min": { "field": "@timestamp" } }
                  }
                }
                """)),

        // THE AGENT'S COUNTERPART TO THE OPERATOR'S RUN-EDGES PIE ON THE KIBANA BOARD. Both count the
        // same thing: for the fires whose entry record falls in the range, the StepRole records of
        // those fires -- entry dispatches and terminal outcomes -- by role and step name. Three ES|QL
        // statements, split on a line holding only "---" and posted to /_query in order: scope and
        // fires (statement 1 counts every record of the workflow, the trust scope), edges, polls.
        // Statement 2 is the pie's query plus the time and workflow WHERE. Keep this in step with the
        // board -- the maintenance rule above is the only thing that detects drift between them.
        new PanelDefinition(
            PanelId: "run-boundaries",
            Layer: "business",
            Description:
                "The workflow's two edges for the fires that entered in this window. entry rows count " +
                "dispatches: one per entry step each time a fire sent it work (with one entry step, " +
                "entry equals fires). terminal rows count, by step, the outcomes at the run's exit edges: " +
                "a Completed outcome that no successor accepts, and any outcome of a step with no " +
                "successors in the graph. A Failed or Cancelled outcome that ends its branch at a step " +
                "with successors is not terminal, so terminal does not count every branch ending and " +
                "its absence alone is not a stall. Nothing between the edges is on this panel: judge " +
                "a stall from step-outcomes (completed, failed and cancelled totals) and step-failures " +
                "against recordsImported and the routing in the running graph. recordsImported is how " +
                "many items the importer took in; pollsThatImported and drainedPolls split its polls; recordsImported and its polls count importer poll records stamped in the window. " +
                "Entry with recordsImported 0 is a quiet window (every poll drained). " +
                "totalWorkflowRecords is every record the workflow logged in the window; at zero nothing " +
                "was reported at all, which cannot be told apart from logging that is not reaching the " +
                "store." +
                " Scope: fires that ENTERED in the window, and their entry and terminal records / a fire is in " +
                "when its entry record is in the window, and each of its records counts only if it too is " +
                "stamped in the window / so a fire that entered before the window is never counted, even " +
                "where its records land inside, and a fire still running at the window end has its later " +
                "terminal records dropped. Its counts are not the same population as step-outcomes, " +
                "step-failures or failure-causes.",
            Kind: PanelKind.Esql,
            Query: WithStepRoles(
                """
                FROM logs-generic.otel-default
                | WHERE @timestamp >= "{{FROM}}" AND @timestamp <= "{{TO}}" AND attributes.WorkflowId == "{{WORKFLOW}}"
                | STATS totalWorkflowRecords = COUNT(*), fires = COUNT_DISTINCT(attributes.CorrelationId) WHERE attributes.$ROLE$ == "$ENTRY$", earliest = MIN(@timestamp) WHERE attributes.$ROLE$ == "$ENTRY$"
                ---
                FROM logs-generic.otel-default
                | WHERE @timestamp >= "{{FROM}}" AND @timestamp <= "{{TO}}" AND attributes.WorkflowId == "{{WORKFLOW}}" AND attributes.$ROLE$ IS NOT NULL
                | EVAL entered = CASE(attributes.$ROLE$ == "$ENTRY$", 1, 0)
                | INLINE STATS fire_entered = MAX(entered) BY attributes.CorrelationId
                | WHERE fire_entered == 1
                | STATS records = COUNT(*) BY attributes.$ROLE$, attributes.StepName
                | SORT records DESC
                ---
                FROM logs-generic.otel-default
                | WHERE @timestamp >= "{{FROM}}" AND @timestamp <= "{{TO}}" AND attributes.WorkflowId == "{{WORKFLOW}}" AND attributes.`{OriginalFormat}` == "consumed {Consumed}/{Requested} records; stopped because {Reason}"
                | STATS importerPolls = COUNT(*), drainedPolls = SUM(CASE(attributes.Consumed == 0, 1, 0)), recordsImported = SUM(attributes.Consumed)
                """)),

        // No operator board counterpart yet: the Kibana board shows step outcomes, not causes over time.
        // When one is added, keep it in step with this query (the maintenance rule above).
        new PanelDefinition(
            PanelId: "failure-causes",
            Layer: "business",
            Description:
                "Every distinct failure cause for the target workflow over the range: the step, how it was " +
                "logged (author-reported = the step's own code rejected the item; faulted = an unexpected " +
                "exception; other), the cause text with paths, names, ids and numbers replaced by " +
                "placeholders, its count, and when it was first and last seen. Plus, per time bucket, the " +
                "items imported, failed and cancelled and the failed share. imported counts the Completed " +
                "outcomes of steps whose name contains \"importer\". A bucket's failedShare is null when it " +
                "imported nothing (failures land after their import, so such a bucket can still fail items). " +
                "The top-level failedShare is the whole range's failed over imported: the share to compare " +
                "with a declared expectation. This is the panel for telling a " +
                "deterministic problem from a transient one: persistence, onset, mix and nature. bucket " +
                "names the bucket width; a longer range uses wider buckets so it fits." +
                " Scope: Failed records by cause, and per bucket the items imported, failed and cancelled, " +
                "stamped in the range, whatever fire they belong to / so a bucket's failures can belong to " +
                "items imported in an earlier bucket or before the range began, and the range's last items " +
                "may not have completed or failed yet when it ends.",
            Kind: PanelKind.Esql,
            Query:
                """
                FROM logs-generic.otel-default
                | WHERE @timestamp >= "{{FROM}}" AND @timestamp <= "{{TO}}" AND attributes.WorkflowId == "{{WORKFLOW}}" AND attributes.Result == "Failed" AND NOT resource.attributes.service.name == "orchestrator"
                | EVAL logged = CASE(`attributes.{OriginalFormat}` LIKE "the author reported the step failed*", "author-reported", `attributes.{OriginalFormat}` LIKE "the transform faulted*", "faulted", "other")
                | EVAL cause = REPLACE(REPLACE(REPLACE(TO_STRING(body.text), "[0-9a-fA-F]{8}-[0-9a-fA-F-]{27}", "<id>"), "/[^ ]+", "<path>"), "[0-9]+", "<n>")
                | STATS count = COUNT(*), first_seen = MIN(@timestamp), last_seen = MAX(@timestamp) BY attributes.StepName, logged, cause
                | SORT count DESC
                | LIMIT 50
                ---
                FROM logs-generic.otel-default
                | WHERE @timestamp >= "{{FROM}}" AND @timestamp <= "{{TO}}" AND attributes.WorkflowId == "{{WORKFLOW}}" AND attributes.Result IS NOT NULL AND NOT resource.attributes.service.name == "orchestrator"
                | EVAL imported = CASE(attributes.StepName LIKE "*importer*" AND attributes.Result == "Completed", 1, 0), failed = CASE(attributes.Result == "Failed", 1, 0), cancelled = CASE(attributes.Result == "Cancelled", 1, 0)
                | STATS imported = SUM(imported), failed = SUM(failed), cancelled = SUM(cancelled) BY bucket = DATE_TRUNC({{BUCKET}}, @timestamp)
                | SORT bucket
                """),
    ];

    /// <summary>
    /// Substitutes the refusal templates into a panel query once, at type-initialisation time.
    /// <para>
    /// <b>A different placeholder syntax from <c>{{FROM}}</c>, deliberately.</b> The double-brace
    /// placeholders are substituted per READ by <see cref="ElasticPanelSource"/>, from the dispatch's
    /// own window and target workflow. These are substituted once, here, from a compiled constant --
    /// spelling them the same way would send a reader looking for them in the read path, where they
    /// are not and must never be.
    /// </para>
    /// <para>
    /// <b>Why substituted rather than written out.</b> The refusal templates are the only identifier
    /// a refused message has, and a literal copy here would be one no compiler holds to the emitter:
    /// the panel would go on returning a confident, trusted zero while the consumer logged something
    /// else. See <see cref="RefusalTemplates"/> and <c>RefusalTemplateTests</c>.
    /// </para>
    /// </summary>
    private static string WithRefusalTemplates(string query) => query
        .Replace("$PARKED$", RefusalTemplates.Parked, StringComparison.Ordinal)
        .Replace("$NOT_PARKED$", RefusalTemplates.NotParked, StringComparison.Ordinal);

    /// <summary>
    /// Substitutes the step-role key and its entry value into a panel query once, at
    /// type-initialisation time — the same compile-time substitution, and for the same reason, as
    /// <see cref="WithRefusalTemplates"/>: the orchestrator writes these values and a dashboard and
    /// this panel both select on them, so a literal retyped here would be a copy no compiler holds
    /// to the emitter.
    /// </summary>
    private static string WithStepRoles(string query) => query
        .Replace("$ROLE$", StepRoles.Key, StringComparison.Ordinal)
        .Replace("$ENTRY$", StepRoles.Entry, StringComparison.Ordinal);
}
