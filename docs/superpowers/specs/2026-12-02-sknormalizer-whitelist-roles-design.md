# SK Normalizer — whitelists by role — design

Date: 2026-12-02 · Status: decisions made with the user 2026-12-02 (builder check done); for approval · Independent of
`2026-12-02-start-cache-upload-validation-design.md` (that work is built and on dev).

## Intent

A handler of the SK Normalizer must be able to check **several fields against several whitelists** (any number in
general), each whitelist being one cache entity bound to the workflow. The first use: the Acme handler checks the
**artist** and then the **album**. Today the processor has exactly one whitelist (`SKNormalizerConfig.CacheRoot`,
`SKNormalizerProcessor.WhitelistFor`) and every handler's `Augment(…, IFieldWhitelist whitelist)` receives that one.

## Responsibilities (user rulings, 2026-12-02)

| What | Where it lives | Owner |
|---|---|---|
| Role names, and which field each role checks | handler code (hard-coded constants) | developer |
| Allowed roles, and the roles each handler requires | the processor's config schema | developer (a new schema version) |
| The cache root used for each role | the step payload | operator |
| Uploading every bound cache to L2 | start orchestration | system |

- **No system-side change for L2.** The start uploads every cache bound to the workflow under its own root
  (`skp:wf:{workflowId}:cache:{root}…`, `roots` list on `skp:wf:{workflowId}`), whatever reads it.
- **Nothing checks that a payload's root names a cache bound to the workflow.** That alignment is the operator's; a wrong
  root fails at the first lookup in `RedisFieldWhitelist.EnsureDictionaryProjected`, as today.

## The business rule (user, 2026-12-02)

For each item, Acme's whitelist stage (stage 4, `Augment`) does, in this order:

1. **Artist** — look the artist up in the `artist` whitelist. Unlisted → **Cancelled**, verdict `ArtistUnlisted`; the
   album is not looked up.
2. **Album** — otherwise look the album up in the `album` whitelist. Unlisted → **Cancelled**, verdict `AlbumUnlisted`.
3. Otherwise **Completed**, verdict `Listed`; the artist and the album are each replaced by the canonical value the list
   holds for them (as the artist is today).

A **missing** artist or album cancels the item at its step (fail closed, as today's artist gate: otherwise an upstream
bypasses the gate by omitting the field) — user, 2026-12-02. Such a cancel carries **no verdict**, as today's
missing-artist cancel (user, 2026-11-28: nothing was looked up); its message names which field is missing.

The album list is a **flat list of approved album titles, exact match**, the same for every artist (user, 2026-12-02):
key = the album as the sidecar writes it, value = its canonical form — exactly as the artist list works. A title with a
colon can never be listed (cache keys are colon-free), the same limit artists already have.

Consequence: the album whitelist's verdict board only sees items whose artist was listed.

## Design

### Payload (config record) — `cacheRoot` is replaced (user)

```json
{ "handler": "Acme",
  "whitelists": { "artist": "approved-artists", "album": "approved-albums" } }
```

`SKNormalizerConfig(string Handler, Dictionary<string, string>? Whitelists = null)` — role → cache root, any number of
entries. `CacheRoot` is removed (one way to name a whitelist).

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

- Acme: `ArtistRole = "artist"`, `AlbumRole = "album"`, `Whitelists => [ArtistRole, AlbumRole]`; AlphaBeta and Sample:
  empty.
- `IWhitelists` is built per dispatch from the payload map: `For(role)` returns a lazily built `RedisFieldWhitelist` for
  that role's root (one per role, cached for the dispatch); a role missing from the map returns
  `UnconfiguredFieldWhitelist` (a payload defect on first use, as today) — unreachable for a handler's required roles
  once the schema below is in force.
- `RedisFieldWhitelist` is unchanged except its log scope gains `WhitelistRole` beside `WhitelistRoot`. The Kibana
  whitelist board already draws one donut per (processor, whitelist root), so the album list appears there unchanged.

### Verdict — option A (user)

`ArtistVerdict { Listed, Unlisted }` is replaced by **`WhitelistVerdict { Listed, ArtistUnlisted, AlbumUnlisted }`**:
Acme's `CompletedVerdict` is `WhitelistVerdict.Listed` (both lists passed); an artist miss cancels with
`ArtistUnlisted`, an album miss with `AlbumUnlisted`. The "Step outcomes over time" chart stacks by the verdict name, so
the two cancel reasons are separate series. Records from before the rollout keep `ArtistVerdict`/`Unlisted` until they
age out. Update the Kibana README line that names the verdict and `docs/offline-shipping-2026-11-28.md`'s mention —
a grep of `kibana/`, `tools/`, Acto and the Analyst found no other dependency on `ArtistVerdict` (2026-12-02).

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
      "propertyNames":        { "enum": ["artist", "album"] },
      "additionalProperties": { "type": "string", "minLength": 1, "pattern": "^[^:]+$" }
    }
  },
  "required": ["handler"],
  "additionalProperties": false,
  "allOf": [
    { "if":   { "properties": { "handler": { "const": "Acme" } } },
      "then": { "required": ["whitelists"],
                "properties": { "whitelists": { "required": ["artist", "album"] } } } }
  ]
}
```

- A misspelled role or a missing required role is refused at **Start** by the existing `payloadConfigSchema` gate — no
  new BaseApi gate, same 422, same Acto line.
- `ConfigSchemaConformance` reads only top-level `properties` and `required` (`ConfigSchemaConformance.cs:63-67`), so
  `allOf` does not disturb the processor's startup check.
- **Alignment test** (`SKNormalizerConfigSchemaTests`): for every registered handler, its `Whitelists` equal the schema's
  `allOf` `required` for that handler, and every role is in `propertyNames.enum`.
- The test copy `src/tests/BaseApi.Tests/Schemas/sknormalizer-config.json` is updated to this definition.

### Rollout (per the recorded config-change order)

1. **Stop first** every workflow whose steps run the SK Normalizer (the new processor binds nothing for an old
   `cacheRoot` payload, so nothing may run in the gap) — Claude's call.
2. POST the new schema version (the referenced one is frozen).
3. Build the processor; load the image; restart the pod; read the new source hash; PUT the processor row (hash + new
   `configSchemaId`).
4. Create the album cache and bind it to each such workflow. Dev items (user, 2026-12-02): `SKP Endless Feed` and
   `SKP Seed Archives`, each canonical value = the same text. PUT their assignments to
   `whitelists: { artist: <old cacheRoot>, album: <album root> }`; start them again (the start uploads and verifies
   every bound cache).
5. Tools/fixtures that build SK Normalizer payloads with `cacheRoot` (e.g. Acto e2e specs, `tools/` scripts, test
   fixtures) move to `whitelists`.

## Approaches considered

- **Role map in the payload, roles hard-coded per handler, schema lists the roles (chosen).** Any number of lists; the
  operator names roots; misconfigured roles are refused at Start by the existing payload gate.
- **A list of roots in the payload, handler uses them by position.** Order-dependent and unreadable; a swapped pair
  silently checks artists against albums. Rejected.
- **One cache holding both kinds of key (e.g. `artist:X`, `album:Y`).** One root, but the colon is banned in keys and the
  board could no longer tell the lists apart. Rejected.

## Tests (builder decides the layout)

- `IWhitelists.For` builds one whitelist per role, lazily, reading the right root; two roles read two different roots.
- Acme: artist unlisted → Cancelled `ArtistUnlisted`, album never looked up; artist listed + album unlisted → Cancelled
  `AlbumUnlisted`; both listed → Completed `Listed`, both canonical values applied; missing artist / missing album →
  cancelled at their step.
- A role absent from the payload → payload defect on use.
- Schema: an Acme payload missing `album`, or carrying `artsit`, fails validation; a valid one passes; the alignment test.
- `ConfigSchemaConformance` passes for the new record and schema.
