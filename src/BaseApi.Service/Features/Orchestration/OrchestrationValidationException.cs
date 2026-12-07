namespace BaseApi.Service.Features.Orchestration;

/// <summary>
/// A single domain exception for every orchestration validation gate, rather than a subclass per
/// gate. The <see cref="Gate"/> discriminator plus the gate-specific <see cref="Offending"/> payload
/// are what distinguish them downstream.
///
/// <para>
/// Claimed by <c>OrchestrationValidationExceptionHandler</c>, which returns a 422 and drops
/// <see cref="ErrorsExtension"/> into the problem details as a <c>{ gate, offending }</c> envelope.
/// The problem-details customizer adds the correlation id and instance on every emission, so the
/// handler must not set them itself.
/// </para>
///
/// <para>
/// <b>Information-disclosure guard:</b> the offending payloads carry only entity ids and flattened
/// validation messages — never stack traces or internal type names.
/// </para>
/// </summary>
public sealed class OrchestrationValidationException : Exception
{
    /// <summary>Gate discriminator: "cycle", "missingStep", "schemaEdge", "payloadConfigSchema", "missingPayload", "processorLiveness", "noEntryStep", "workflowDeleting", "workflowRunning", "missingCache" or "cacheUpload".</summary>
    public string Gate { get; }

    /// <summary>Gate-specific problem title.</summary>
    public string Title { get; }

    /// <summary>Gate-specific structured payload — entity ids and flattened messages only.</summary>
    public object Offending { get; }

    /// <summary>The envelope the handler writes into the problem details' errors extension.</summary>
    public object ErrorsExtension => new { gate = Gate, offending = Offending };

    private OrchestrationValidationException(string gate, string title, string detail, object offending)
        : base(detail)
    {
        Gate = gate;
        Title = title;
        Offending = offending;

        // ALSO ON Exception.Data, which is what the refusal log reads. The problem-details customizer
        // in BaseApi.Core writes that line and cannot see this type — the two assemblies must not
        // reference each other — so Data is the only channel that crosses. Same mechanism the
        // transport faults already use for redisOp and brokerOp.
        Data["gate"] = gate;
    }

    /// <summary>Cycle gate — the workflow step graph contains a cycle.</summary>
    public static OrchestrationValidationException Cycle(IReadOnlyList<Guid> stepChain)
        => new(
            "cycle",
            "Workflow contains a cycle",
            $"A cycle was detected in the workflow step graph: {string.Join(" -> ", stepChain)}.",
            new CycleOffending(stepChain));

    /// <summary>Missing-step gate — a parent step references a child step id that does not exist.</summary>
    public static OrchestrationValidationException MissingStep(Guid parentStepId, Guid missingChildId)
        => new(
            "missingStep",
            "Workflow references a missing step",
            $"Step '{parentStepId}' references missing child step '{missingChildId}'.",
            new MissingStepOffending(parentStepId, missingChildId));

    /// <summary>Schema-edge gate — the parent's output schema id does not equal the child's input schema id.</summary>
    public static OrchestrationValidationException SchemaEdge(Guid parentStepId, Guid childStepId)
        => new(
            "schemaEdge",
            "Schema-edge mismatch between steps",
            $"Schema-edge mismatch on edge '{parentStepId}' -> '{childStepId}': parent output schema does not match child input schema.",
            new SchemaEdgeOffending(parentStepId, childStepId));

    /// <summary>Payload gate — an assignment payload does not conform to its config schema.</summary>
    public static OrchestrationValidationException PayloadConfigSchema(Guid assignmentId, IReadOnlyList<string> errors)
        => new(
            "payloadConfigSchema",
            "Assignment payload does not conform to its config schema",
            $"Assignment '{assignmentId}' payload does not conform to its config schema.",
            new PayloadConfigSchemaOffending(assignmentId, errors));

    /// <summary>Missing-payload gate (2026-11-23) — a step the workflow reaches has no payload the workflow links, while its
    /// processor's config schema requires <paramref name="required"/>.</summary>
    public static OrchestrationValidationException MissingPayload(Guid workflowId, string workflowName, Guid stepId, string stepName, IReadOnlyList<string> required)
        => new(
            "missingPayload",
            "Step has no payload its config schema requires",
            $"The workflow '{workflowName}' ({workflowId}) links no payload on the step '{stepName}' ({stepId}), whose config schema requires: {string.Join(", ", required)}.",
            new MissingPayloadOffending(workflowId, stepId, required));

    /// <summary>Processor-liveness gate — no discovered replica of a participating processor is present,
    /// healthy and fresh. <paramref name="reason"/> is the aggregate count-only breakdown.</summary>
    public static OrchestrationValidationException ProcessorNotLive(Guid procId, string reason)
        => new(
            "processorLiveness",
            "Participating processor is not live",
            $"Processor '{procId}' is not live: {reason}.",
            new ProcessorLivenessOffending(procId, reason));

    /// <summary>
    /// Deletion gate (2026-10-10) — the workflow is being deleted, or was: a start would make a live id with no row
    /// to stop it by.
    /// </summary>
    public static OrchestrationValidationException WorkflowDeleting(Guid workflowId, string verb = "started")
        => new(
            "workflowDeleting",
            "Workflow is being deleted",
            $"Workflow '{workflowId}' is being deleted; it cannot be {verb}.",
            new WorkflowOffending(workflowId));

    /// <summary>
    /// Entry gate (2026-10-10) — the workflow has no entry step: the design save may store one (a design in progress),
    /// but started it would be scheduled and dispatch nothing.
    /// </summary>
    public static OrchestrationValidationException NoEntryStep(Guid workflowId)
        => new(
            "noEntryStep",
            "Workflow has no entry step",
            $"Workflow '{workflowId}' has no entry step: wire a step from the workflow circle first.",
            new WorkflowOffending(workflowId));

    /// <summary>
    /// Running gate (2026-10-10) — a delete of a running workflow: deleted, its running copy could never be stopped.
    /// </summary>
    public static OrchestrationValidationException WorkflowRunning(Guid workflowId)
        => new(
            "workflowRunning",
            "Workflow is running",
            $"Workflow '{workflowId}' is running: stop it first. Deleted while running, it could never be stopped.",
            new WorkflowOffending(workflowId));

    /// <summary>
    /// Running gate on a start (2026-12-02) — the workflow is live, or another start of it holds the starting marker
    /// (<paramref name="starting"/>): a second start would upload its caches over the first one's.
    /// </summary>
    public static OrchestrationValidationException WorkflowRunningOnStart(Guid workflowId, bool starting)
        => new(
            "workflowRunning",
            "Workflow is running",
            starting
                ? $"Workflow '{workflowId}' is being started already."
                : $"Workflow '{workflowId}' is running: stop it first, then start it again.",
            new WorkflowOffending(workflowId));

    /// <summary>Missing-cache gate (2026-12-02) — the workflow is bound to caches that no longer exist.</summary>
    public static OrchestrationValidationException MissingCache(Guid workflowId, IReadOnlyList<Guid> cacheIds)
        => new(
            "missingCache",
            "Workflow is bound to a missing cache",
            $"Workflow '{workflowId}' is bound to {(cacheIds.Count == 1 ? "1 cache that does not exist" : $"{cacheIds.Count} caches that do not exist")}: {string.Join(", ", cacheIds.Select(c => $"'{c}'"))}.",
            new MissingCacheOffending(workflowId, cacheIds));

    /// <summary>Cache-upload gate (2026-12-02) — some of the workflow's caches did not reach L2 whole.</summary>
    public static OrchestrationValidationException CacheUpload(
        Guid workflowId, int total, IReadOnlyList<CacheUploadFailure> caches, string? note = null)
        => new(
            "cacheUpload",
            "Caches were not uploaded to L2",
            $"{caches.Count} of {total} caches of workflow '{workflowId}' were not uploaded to L2: {string.Join(", ", caches.Select(c => $"'{c.root}'"))}."
                + (note is null ? "" : " " + note),
            new CacheUploadOffending(workflowId, caches));
}

/// <summary>Offending payload for the missing-cache gate — the workflow and the bound cache ids that do not exist.</summary>
public sealed record MissingCacheOffending(Guid workflowId, IReadOnlyList<Guid> cacheIds);

/// <summary>One cache that did not reach L2 whole: how many items it should hold, how many were written, and why not.</summary>
public sealed record CacheUploadFailure(Guid cacheId, string root, long expected, long written, string reason);

/// <summary>Offending payload for the cache-upload gate — the workflow and each cache that failed.</summary>
public sealed record CacheUploadOffending(Guid workflowId, IReadOnlyList<CacheUploadFailure> caches);

/// <summary>The reasons a cache upload fails with.</summary>
public static class CacheUploadReasons
{
    public const string OutOfMemory = "Redis refused the write: out of memory";
    public const string Refused = "Redis refused the write";
    public const string CountMismatch = "count mismatch";
    public const string TimedOut = "timed out";
}

/// <summary>Offending payload for the deletion and running gates — the workflow.</summary>
public sealed record WorkflowOffending(Guid workflowId);

/// <summary>Offending payload for the cycle gate — the chain of step ids forming the cycle.</summary>
public sealed record CycleOffending(IReadOnlyList<Guid> stepChain);

/// <summary>Offending payload for the missing-step gate.</summary>
public sealed record MissingStepOffending(Guid parentStepId, Guid missingChildId);

/// <summary>Offending payload for the schema-edge gate.</summary>
public sealed record SchemaEdgeOffending(Guid parentStepId, Guid childStepId);

/// <summary>Offending payload for the payload gate — the assignment id and the flattened messages.</summary>
public sealed record PayloadConfigSchemaOffending(Guid assignmentId, IReadOnlyList<string> errors);

/// <summary>Offending payload for the missing-payload gate — the workflow, the step and what its config schema requires.</summary>
public sealed record MissingPayloadOffending(Guid workflowId, Guid stepId, IReadOnlyList<string> required);

/// <summary>Offending payload for the processor-liveness gate — the processor id and an aggregate
/// reason. The reason carries per-state counts only, never instance ids, connection strings or stack
/// traces.</summary>
public sealed record ProcessorLivenessOffending(Guid procId, string reason);
