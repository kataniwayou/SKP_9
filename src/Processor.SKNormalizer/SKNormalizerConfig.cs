using BaseProcessor.Core.Configuration;

namespace Processor.SKNormalizer;

/// <summary>
/// The step payload this processor binds.
/// <para>
/// <b><see cref="Whitelists"/> maps a ROLE to the NAME of one projected dictionary, never its
/// address</b> — <c>{"artist": "approved-artists", "album": "approved-albums"}</c>. The role is a name
/// a handler hard-codes for the field it checks; the root is the operator's choice of cache. The full
/// L2 address is <c>skp:wf:{workflowId}:cache:{root}</c>, and the workflow id half is composed at
/// dispatch from <c>BaseProcessor.WorkflowId</c> rather than authored here.
/// </para>
/// <para>
/// <b>That is the whole reason each value is a root and not an address.</b> An address carries the
/// workflow's own id, so an operator had to transcribe it into this payload by hand — and nothing on
/// any path kept the copy equal to the id it was copied from. Not the four start gates, none of which
/// inspects a cache address; not <c>PayloadConfigSchemaValidator</c>, which evaluates the payload against the schema and
/// so passes any string at all. The failure that bought was quiet: a recreated workflow left the payload
/// naming a dictionary that would never be projected, and the miss surfaced as a payload defect, which
/// was true and named the wrong half. A root cannot drift that way, because it names nothing the system
/// already knows.
/// </para>
/// <para>
/// <b>A map, not a list and not one root.</b> It replaced a single <c>cacheRoot</c> when a handler
/// needed a second list. Keying by role rather than by position is what stops a swapped pair silently
/// checking artists against albums, and it lets any number of lists share one payload.
/// </para>
/// <para>
/// <b>What the operator still owns is the alignment between each root and the workflow's bound
/// caches</b> — that every root matches a <c>CacheEntity.Root</c> bound to this workflow through
/// <c>WorkflowCaches</c>. Nothing validates it, at start or before, and that is deliberate rather than
/// an omission: the mistake fails deterministically at the first lookup, in
/// <c>RedisFieldWhitelist.EnsureDictionaryProjected</c>, as a failed step naming the composed address,
/// the role and the root. A name a reviewer can read against a cache row is a better thing to leave
/// unchecked than a GUID nobody proofreads.
/// </para>
/// <para>
/// It is declared rather than left to bind loosely because <c>ProcessorConfig.SerializerOptions</c>
/// leaves <c>UnmappedMemberHandling</c> at Skip: a payload carrying a property against a record that
/// does not declare it binds silently to nothing, which is indistinguishable from a whitelist that
/// matches nothing. That cuts both ways on a rename — a payload still carrying the old
/// <c>cacheRoot</c> binds nothing here and leaves this null.
/// </para>
/// <para>
/// <b>A role missing here is a payload defect, not a cache miss — for a handler that reads that
/// role.</b> Reporting it as a miss would cancel every document of a step whose root was simply
/// forgotten, which reads in the logs exactly like a correctly-configured empty whitelist. Handlers
/// that read no role need no map at all, and a role a handler does not read is ignored, so the
/// absence is deferred rather than refused: see <c>PayloadWhitelists</c> and
/// <c>UnconfiguredFieldWhitelist</c>. The config schema refuses a handler's missing required role at
/// Start, ahead of either.
/// </para>
/// <para>
/// <b>Declaring this property is by itself enough to require the config schema to declare it too, and
/// that is not obvious.</b> <c>ConfigSchemaConformance.Check</c> compares the shape of this record
/// against the schema definition — not against any payload — and it runs in two places:
/// <c>SKNormalizerConfigSchemaTests</c>, and <c>ProcessorStartupOrchestrator</c> at startup against the
/// live schema row. So RENAMING a property is a schema change, and a definition cannot be edited once
/// referenced: it needs a new row declaring the new name, the processor's <c>configSchemaId</c>
/// re-pointed at it, and a restart. That is exactly what replacing <c>cacheRoot</c> with
/// <c>whitelists</c> costs: a new row declaring <c>whitelists</c>, re-pointed, restarted. Deploy a
/// build carrying this record against a row that still declares <c>cacheRoot</c> and the replica
/// fails conformance, publishes UNHEALTHY, and
/// <c>ProcessorLivenessValidator</c> then refuses every workflow using it.
/// </para>
/// </summary>
public sealed record SKNormalizerConfig(string Handler, Dictionary<string, string>? Whitelists = null)
    : ProcessorConfig;
