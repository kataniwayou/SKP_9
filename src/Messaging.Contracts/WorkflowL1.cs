namespace Messaging.Contracts;

/// <summary>
/// The L1 workflow definition as it travels to the start consumer: the validated graph, flattened,
/// carrying everything the L2 write needs and nothing else.
/// <para>
/// <b>This is the API's in-memory graph minus the reference data the write does not read.</b> The
/// API's snapshot also holds processors and schemas, but those exist to feed the validators — the
/// projection write never touches them. Shipping them would put data on the wire that no consumer
/// reads, and would make every processor or schema edit look like a change to the workflow contract.
/// </para>
/// <para>
/// <b>The assignment payload is resolved by the API, not the consumer.</b> A step's payload lives on
/// an assignment bound to that step, and the API holds both sides of that binding while it holds the
/// snapshot. Flattening it here means the consumer never has to reason about the junction, and an
/// unbound step — a valid shape, since a workflow may carry steps with no payload binding — arrives
/// with an empty payload rather than a null the consumer must guard.
/// </para>
/// <para>
/// <b>A workflow has no cron of its own; its entry steps carry the whole schedule.</b> An entry step
/// listed in <see cref="EntryCrons"/> fires on that cron, and one that is not listed is unscheduled.
/// The start path does not reject an unscheduled entry step: it is still a valid projection, and the
/// decision about whether it can be scheduled belongs to whoever later reads the root, not to the write.
/// </para>
/// </summary>
/// <param name="WorkflowId">The workflow this definition is for. Also the L2 root key's identity.</param>
/// <param name="EntryStepIds">The steps a fire begins from. The BFS that discovers this graph's key
/// set on a later clean walks outward from exactly these.</param>
/// <param name="Steps">Every step in the validated graph, one entry per L2 step key to be written.</param>
/// <param name="Caches">Dictionaries carried inline. The API no longer fills this: a cache's items can be larger
/// than one broker message, so the start carries <paramref name="CacheRefs"/> and the consumer reads the rows.</param>
/// <param name="Names">Maps every workflow, step and processor id in the started graph to its display
/// name (see <see cref="EntityNames"/>). It rides this control message only, never a dispatch
/// message. It is optional: a message published before it existed deserializes with null, and the
/// workflow starts without names.</param>
/// <param name="EntryCrons">Each scheduled entry step's cron, by step id. A step listed here fires on
/// that cron; an entry step that is not listed is unscheduled — there is no workflow cron to fall back
/// to. Null when no entry step is scheduled.</param>
/// <param name="CacheRefs">The caches this workflow is bound to, to be resolved into dictionaries by the
/// consumer. Null on a message published before it existed.</param>
public sealed record WorkflowL1(
    Guid WorkflowId,
    List<Guid> EntryStepIds,
    List<StepL1> Steps,
    List<CacheL1> Caches,
    Dictionary<Guid, string>? Names = null,
    Dictionary<Guid, string>? EntryCrons = null,
    List<CacheRefL1>? CacheRefs = null);

/// <summary>
/// A cache bound to a started workflow, by identity only. The start consumer reads the cache's item
/// rows when it writes L2, so the start message stays small however large the cache is.
/// </summary>
/// <param name="CacheId">The cache row.</param>
/// <param name="Root">The cache's root, the second segment of its L2 keys.</param>
/// <param name="Version">The cache row's <c>xmin</c> when the request read its items; the handler
/// re-writes the cache when the row's <c>xmin</c> differs. Null on an older message, which the handler
/// treats the old way.</param>
public sealed record CacheRefL1(Guid CacheId, string Root, uint? Version = null);

/// <summary>
/// One step of a <see cref="WorkflowL1"/> — the flat projection of a step plus its resolved payload
/// binding, mapping one-to-one onto a single L2 step key.
/// </summary>
/// <param name="StepId">Identity of the step; the second half of its L2 key.</param>
/// <param name="EntryCondition">The step's entry condition as its underlying integer. Sent as an int
/// rather than the API's enum so the contracts leaf stays free of the entity assembly, and so the
/// wire value cannot shift if the enum's members are ever reordered.</param>
/// <param name="ProcessorId">The processor that executes this step.</param>
/// <param name="Payload">The bound assignment's payload, or empty when the step has no binding.</param>
/// <param name="NextStepIds">Successors, which are also the BFS edges a later clean follows.</param>
public sealed record StepL1(
    Guid StepId,
    int EntryCondition,
    Guid ProcessorId,
    string Payload,
    List<Guid> NextStepIds);
