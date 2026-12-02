# SK Normalizer — whitelists by role — design

Date: 2026-12-02 · Status: agreed in conversation, to be built in a later session · Depends on nothing; independent of
`2026-12-02-start-cache-upload-validation-design.md`.

## Intent

A handler of the SK Normalizer must be able to check **several fields against several whitelists** (two today in the
user's plans, any number in general), each whitelist being one cache entity bound to the workflow. Today the processor
has exactly one whitelist (`SKNormalizerConfig.CacheRoot`, `SKNormalizerProcessor.WhitelistFor`) and every handler's
`Augment(…, IFieldWhitelist whitelist)` receives that one.

## Responsibilities (user rulings, 2026-12-02)

| What | Where it lives | Owner |
|---|---|---|
| Role names, and which field each role checks | handler code (hard-coded constants) | developer |
| Allowed roles, and the roles each handler requires | the processor's config schema | developer (a new schema version) |
| The cache root used for each role | the step payload | operator |
| Uploading every bound cache to L2 | start orchestration | system |

- **No system-side change for L2.** The start uploads every cache bound to the workflow under its own root
  (`skp:wf:{workflowId}:cache:{root}…`, `roots` list on `skp:wf:{workflowId}`), whatever reads it. Several caches —
  more than two — per workflow are already supported by the keys and by the start-upload design.
- **Nothing checks that a payload's root names a cache bound to the workflow.** That alignment is the operator's; a wrong
  root fails at the first lookup in `RedisFieldWhitelist.EnsureDictionaryProjected`, as today.

## Design

### Payload (config record)

```json
{ "handler": "Acme",
  "whitelists": { "artist": "approved-artists", "label": "approved-labels" } }
```

`SKNormalizerConfig(string Handler, Dictionary<string, string>? Whitelists = null)` — role → cache root. Any number of
entries.

### Handler

```csharp
public interface IProviderHandler
{
    /// The roles this handler reads, by their hard-coded names. Empty for a handler that checks nothing.
    IReadOnlyList<string> Whitelists { get; }
    void Augment(StandardMetadata metadata, SourceItem item, IWhitelists whitelists);
    // other members unchanged
}

public interface IWhitelists { IFieldWhitelist For(string role); }
```

- Each handler declares its roles as constants, e.g. `AcmeHandler.ArtistRole = "artist"`, `LabelRole = "label"`, and
  asks `whitelists.For(ArtistRole).TryGet(metadata.Artist, out …)`; it never sees a root.
- `IWhitelists` is built per dispatch from the payload map: `For(role)` returns a lazily built `RedisFieldWhitelist`
  for that role's root (one per role, cached for the dispatch); a role missing from the map returns
  `UnconfiguredFieldWhitelist` (a payload defect on first use, as today). The schema below makes that unreachable for a
  handler's required roles.
- `RedisFieldWhitelist` is unchanged except its log scope gains `WhitelistRole` beside `WhitelistRoot`, so the verdict
  board can slice by role.
- Each role's miss handling is the handler's (Acme's artist miss is a `CancelledException` with `ArtistVerdict.Unlisted`;
  a new role decides its own outcome and verdict).

### Config schema (`sknormalizer-config`, new version)

```json
{
  "$schema": "https://json-schema.org/draft/2020-12/schema",
  "title": "SKNormalizer step payload",
  "type": "object",
  "properties": {
    "handler":    { "type": "string", "enum": ["Acme", "AlphaBeta", "Sample"] },
    "whitelists": {
      "type": ["object", "null"],
      "description": "Role -> cache root. Each root must be a cache bound to the workflow (operator's responsibility).",
      "propertyNames":        { "enum": ["artist", "label"] },
      "additionalProperties": { "type": "string", "minLength": 1, "pattern": "^[^:]+$" }
    }
  },
  "required": ["handler"],
  "additionalProperties": false,
  "allOf": [
    { "if":   { "properties": { "handler": { "const": "Acme" } } },
      "then": { "required": ["whitelists"],
                "properties": { "whitelists": { "required": ["artist", "label"] } } } }
  ]
}
```

- A misspelled role or a missing required role is refused at **Start** by the existing `payloadConfigSchema` gate — no
  new BaseApi gate, same 422, same Acto line.
- `ConfigSchemaConformance` reads only top-level `properties` and `required` (`ConfigSchemaConformance.cs:63-67`), so
  `allOf` does not disturb the processor's startup check.
- **Alignment test** (`SKNormalizerConfigSchemaTests`): for every registered handler, its `Whitelists` equal the schema's
  `allOf` `required` for that handler, and every role is in `propertyNames.enum`.
- The roles listed above are the shape; the actual second role is whatever the user names when they build it.

### Rollout (per the recorded config-change order)

1. POST the new schema version (the referenced one is frozen).
2. Build the processor; load the image; restart the pod; read the new source hash; PUT the processor row (hash + new
   `configSchemaId`).
3. Stop the workflows whose steps run the SK Normalizer; PUT their assignments to the new payload shape; bind any new
   caches to the workflow; start them again (the start uploads and verifies every bound cache).

## Open decision (ask the user first)

**Replace `cacheRoot`, or keep it as shorthand for the `artist` role?** Claude's recommendation: replace — one way to
name a whitelist; each SK Normalizer payload is rewritten once at rollout (today the dev chain's payloads). Keeping it
avoids the rewrite but gives two spellings that a payload could carry with different values.

## Tests (builder decides the layout)

- `IWhitelists.For` builds one whitelist per role, lazily, reading the right root; two roles read two different roots.
- A handler using two roles: both hit → both canonical values applied; either misses → that role's outcome.
- A role absent from the payload → payload defect on use.
- Schema: an Acme payload missing `label`, or carrying `artsit`, fails validation; a valid one passes; the alignment
  test above.
- `ConfigSchemaConformance` passes for the new record and schema.
