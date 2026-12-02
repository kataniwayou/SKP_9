# SK Normalizer Whitelists by Role — Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** The SK Normalizer reads any number of whitelists by role; Acme checks the artist, then the album, cancelling on the first unlisted value, and records `WhitelistVerdict`.

**Architecture:** The payload's `whitelists` map (role → cache root) replaces `cacheRoot`. The processor builds a per-dispatch `IWhitelists` that hands a handler a `RedisFieldWhitelist` per role; each handler declares the roles it reads. The config schema (new version) lists the allowed roles and Acme's required ones, so the existing Start payload gate refuses a bad role. `WhitelistVerdict { Listed, ArtistUnlisted, AlbumUnlisted }` replaces `ArtistVerdict`.

**Tech Stack:** .NET 8 processor (`src/Processor.SKNormalizer`, `BaseProcessor.Core`), xUnit v3 + MTP in `src/tests/BaseApi.Tests`, JSON Schema 2020-12, Acto Playwright e2e.

**Spec:** `docs/superpowers/specs/2026-12-02-sknormalizer-whitelist-roles-design.md` (commit `c4267b2a`). Read it before any task.

## Global Constraints

- Role names, exact: `artist`, `album`. Acme constants `ArtistRole = "artist"`, `AlbumRole = "album"`.
- Payload property, exact: `whitelists` (object, role → root). `cacheRoot` / `CacheRoot` is removed everywhere.
- Verdict enum, exact: `WhitelistVerdict { Listed, ArtistUnlisted, AlbumUnlisted }`; `ArtistVerdict` is deleted.
- Order (business rule): artist lookup first; unlisted → cancel `ArtistUnlisted`, album not looked up; then album; unlisted → cancel `AlbumUnlisted`; else Completed `Listed`; both values replaced by their canonical list values.
- Missing artist / missing album → `CancelledException` with **no verdict**, message naming the missing field.
- Album list: flat, exact match on the album as written — same lookup as the artist.
- Log scope gains `WhitelistRole` beside `WhitelistRoot`, `WhitelistValue`, `WhitelistVerdict` (existing attributes unchanged).
- Schema `propertyNames.enum` = `["artist", "album"]`; Acme `allOf` requires `["artist", "album"]`; root values `minLength 1`, `pattern "^[^:]+$"`.
- BaseApi.Tests run with MTP: `dotnet src/tests/BaseApi.Tests/bin/Debug/net8.0/BaseApi.Tests.dll --filter-class "<Namespace.Class>"`; if the host build fails (CS8034) or App Control blocks DLLs, use the Docker SDK container as in the dev-machine notes. SK Normalizer tests need no Postgres.
- Commit messages end with `Co-Authored-By: Claude Opus 5.5 <noreply@anthropic.com>`; stage only your own files (the user has unrelated uncommitted files); work on `feature/acto` in the main checkout.

## Review Focus

1. **Artist unlisted never looks up the album** — no album lookup is logged and the album whitelist's root is never read. Test in Task 2.
2. **A handler with no roles (AlphaBeta, Sample) with a payload carrying no `whitelists`** still runs and never touches Redis. Test in Task 1.
3. **A payload naming a role the handler does not use** (e.g. Sample with `whitelists: { artist: … }`) is ignored, not an error. Test in Task 1.
4. **An old payload still carrying `cacheRoot`** against the new record binds nothing: Acme then fails with the "names no root for whitelist 'artist'" payload defect, not a silent cancel. Test in Task 1.
5. **The canonical values both apply** — completed metadata carries the list's artist **and** album values, not the raw ones. Test in Task 2.

---

### Task 1: Roles — config, `IWhitelists`, handler and pipeline signatures

**Files:**
- Modify: `src/Processor.SKNormalizer/SKNormalizerConfig.cs` (record + summary)
- Create: `src/Processor.SKNormalizer/Services/IWhitelists.cs`, `src/Processor.SKNormalizer/Services/PayloadWhitelists.cs`
- Modify: `src/Processor.SKNormalizer/Services/RedisFieldWhitelist.cs` (role in ctor + log scope), `Services/UnconfiguredFieldWhitelist.cs` (role in message)
- Modify: `src/Processor.SKNormalizer/SKNormalizerProcessor.cs` (`WhitelistFor` → `WhitelistsFor`)
- Modify: `src/Processor.SKNormalizer/Handlers/IProviderHandler.cs`, `Handlers/ProviderHandlerBase.cs`, `Handlers/AcmeHandler.cs` (signature only in this task: Acme reads `whitelists.For(ArtistRole)`), `Pipeline/NormalizationPipeline.cs`
- Modify tests: `src/tests/BaseApi.Tests/SKNormalizer/FieldWhitelists.cs`, `SKNormalizerConfigTests.cs`, `WhitelistVerdictLoggingTests.cs`, `NormalizationPipelineTests.cs`, `ProviderHandlerBaseTests.cs`, `AcmeHandlerTests.cs`, `AlphaBetaHandlerTests.cs`, `ProcessorSKNormalizerTests.cs`, `src/tests/BaseApi.Tests/EnvelopeContractTests.cs:157-199`
- Create test: `src/tests/BaseApi.Tests/SKNormalizer/PayloadWhitelistsTests.cs`

**Interfaces:**
- Produces: `public sealed record SKNormalizerConfig(string Handler, Dictionary<string, string>? Whitelists = null) : ProcessorConfig;`
- Produces: `public interface IWhitelists { IFieldWhitelist For(string role); }`
- Produces: `internal sealed class PayloadWhitelists(IConnectionMultiplexer multiplexer, Guid workflowId, IReadOnlyDictionary<string, string>? roots, ILogger<RedisFieldWhitelist> logger) : IWhitelists` — `For(role)`: a root present and non-blank → one lazily built `RedisFieldWhitelist(multiplexer, workflowId, role, root, logger)` per role, cached for the instance; otherwise `new UnconfiguredFieldWhitelist(role)`.
- Produces: `RedisFieldWhitelist(IConnectionMultiplexer multiplexer, Guid workflowId, string role, string root, ILogger<RedisFieldWhitelist> logger)`; log scope adds `["WhitelistRole"] = role`; the not-projected `FailedException` message names the role and says "the payload's whitelists.<role>" instead of "cacheRoot".
- Produces: `UnconfiguredFieldWhitelist(string role)`; its `FailedException` message: `step payload rejected: this handler checks a field against the '{role}' whitelist, but the payload's whitelists names no root for it. Bind a cache to the workflow and put that cache's root under whitelists.{role} on the step payload — the root alone, not an address.`
- Produces: `IProviderHandler.Whitelists` (`IReadOnlyList<string>`, default `[]` in `ProviderHandlerBase`), `void Augment(StandardMetadata metadata, SourceItem item, IWhitelists whitelists)`, `NormalizationPipeline.Run(FileNode root, IProviderHandler handler, IWhitelists whitelists, CancellationToken ct)`.
- Produces (test helper): `FieldWhitelists.Roles(params (string Role, IFieldWhitelist List)[] lists) : IWhitelists` — unknown role → `UnconfiguredFieldWhitelist(role)`.

- [ ] **Step 1: Write failing tests:**
  - `SKNormalizerConfigTests`: `APayloadCarryingWhitelistsBindsEveryRole` (`{"handler":"Acme","whitelists":{"artist":"a","album":"b"}}` → both entries); `AnOldCacheRootPayloadBindsNothing` (`{"handler":"Acme","cacheRoot":"x"}` → `Whitelists` null) — Review Focus 4; remove the `CacheRoot` tests.
  - `PayloadWhitelistsTests` (over `InMemoryL2`): `EachRoleReadsItsOwnRoot` (seed two roots' markers and entries; `For("artist")` and `For("album")` answer from their own roots); `ARoleIsBuiltOnceAndOnlyWhenAsked` (no Redis read before the first `TryGet`; the same instance on two `For` calls); `AMissingRoleIsAPayloadDefectNamingTheRole` (`For("album").TryGet("x", …)` throws `FailedException` containing `'album'` and `whitelists.album`).
  - `WhitelistVerdictLoggingTests`: the scope carries `WhitelistRole` with the role.
  - `ProcessorSKNormalizerTests`: `AHandlerWithNoRolesNeverTouchesRedis` — Sample with no `whitelists` normalizes and makes no Redis call (Review Focus 2); `ARoleTheHandlerDoesNotUseIsIgnored` — Sample with `whitelists: { artist: "r" }` normalizes and makes no Redis call (Review Focus 3); `AnOldCacheRootPayloadFailsAcmeAsAPayloadDefect` — Acme with `cacheRoot` fails with the `'artist'` message (Review Focus 4).
  - Update the other listed tests to the new signatures only (behaviour unchanged).
- [ ] **Step 2: Run** `--filter-class` for each SKNormalizer test class touched — expect compile failures.
- [ ] **Step 3: Implement** the interfaces above; update `SKNormalizerConfig`'s summary (whitelists replace cacheRoot; renaming a property is a schema change — keep that paragraph, re-worded). `EnvelopeContractTests` payload becomes `{"handler":"…","whitelists":{"artist":"envelope-tests"}}`.
- [ ] **Step 4: Run** all `BaseApi.Tests.SKNormalizer.*` classes plus `BaseApi.Tests.EnvelopeContractTests` — expect PASS (except the known pre-existing `APlainFileSurvivesBothHops` in the Linux container and the 4 ffmpeg tests).
- [ ] **Step 5: Commit** `feat(sknormalizer): whitelists by role replace cacheRoot`.

---

### Task 2: Acme — artist then album, `WhitelistVerdict`

**Files:**
- Delete: `src/Processor.SKNormalizer/Handlers/ArtistVerdict.cs`; Create: `src/Processor.SKNormalizer/Handlers/WhitelistVerdict.cs` (carry over the doc comment, re-worded for both lists)
- Modify: `src/Processor.SKNormalizer/Handlers/AcmeHandler.cs` (`Whitelists`, `AlbumRole`, `Augment`, `CompletedVerdict`, doc comments)
- Modify doc mentions: `src/BaseProcessor.Core/Processing/BaseProcessor.cs:153`, `ProcessStatusException.cs:30`, `VerdictValues.cs:6`, `src/Messaging.Contracts/OutcomeLogScope.cs:47` (examples `ArtistVerdict.*` → `WhitelistVerdict.*`; comment text only — do not repack Messaging.Contracts for a comment)
- Modify tests: `src/tests/BaseApi.Tests/SKNormalizer/AcmeHandlerTests.cs`, `NormalizationPipelineTests.cs:196-199`

**Interfaces:**
- Consumes: `IWhitelists.For(role)` (Task 1).
- Produces: `public enum WhitelistVerdict { Listed, ArtistUnlisted, AlbumUnlisted }`; `AcmeHandler.ArtistRole = "artist"`, `AlbumRole = "album"`, `Whitelists => [ArtistRole, AlbumRole]`, `CompletedVerdict => WhitelistVerdict.Listed`.
- Exact cancel messages: missing artist — keep today's text; missing album — `the metadata sidecar names no album, and this workflow publishes only whitelisted albums`; unlisted album — `album '{metadata.Album}' is not on this workflow's album whitelist` with `WhitelistVerdict.AlbumUnlisted`; unlisted artist keeps today's text with `WhitelistVerdict.ArtistUnlisted`.

- [ ] **Step 1: Write failing tests** in `AcmeHandlerTests` (with `FieldWhitelists.Roles`):
  - `AnUnlistedArtistCancelsWithoutLookingUpTheAlbum` — artist list empty, album list a recording double → `CancelledException`, verdict `ArtistUnlisted`, album double never asked (Review Focus 1).
  - `AListedArtistAndAnUnlistedAlbumCancelsAlbumUnlisted`.
  - `BothListedCompleteWithBothCanonicalValues` — artist `"daft punk"` → `"Daft Punk"`, album `"field recordings"` → `"Field Recordings"`; metadata carries both canonical values (Review Focus 5).
  - `AMissingAlbumCancelsWithNoVerdict` — message as above, `ex.Verdict` null; `AMissingArtistCancelsWithNoVerdict` (existing behaviour, re-asserted with roles).
  - `TheCompletedVerdictIsListed` (`WhitelistVerdict.Listed`); `AcmeReadsArtistAndAlbum` (`Whitelists` equals `["artist", "album"]`).
  - `NormalizationPipelineTests`: verdict assertions use `WhitelistVerdict.Listed`.
- [ ] **Step 2: Run** `--filter-class "BaseApi.Tests.SKNormalizer.AcmeHandlerTests"` — expect FAIL.
- [ ] **Step 3: Implement.**
- [ ] **Step 4: Run** all `BaseApi.Tests.SKNormalizer.*` classes — expect PASS (known ffmpeg failures aside); grep the repo for `ArtistVerdict` — expect only historical docs/specs.
- [ ] **Step 5: Commit** `feat(sknormalizer): Acme checks the artist, then the album; WhitelistVerdict`.

---

### Task 3: Config schema, alignment test, docs

**Files:**
- Modify: `src/tests/BaseApi.Tests/Schemas/sknormalizer-config.json` (the spec's definition verbatim, keep a `description` on each property)
- Modify: `src/tests/BaseApi.Tests/SKNormalizer/SKNormalizerConfigSchemaTests.cs`
- Modify: `kibana/README.md:69` area (verdict names), `docs/offline-shipping-2026-11-28.md:22` (`WhitelistVerdict` (Listed / ArtistUnlisted / AlbumUnlisted))

**Interfaces:**
- Consumes: `IProviderHandler.Whitelists` (Task 1), `ProviderHandlerRegistry` (existing; see `TheEnumAndTheRegistryAreTheSameSet` for how the test enumerates handlers).

- [ ] **Step 1: Write failing tests** in `SKNormalizerConfigSchemaTests`:
  - `EveryHandlersRolesMatchTheSchema` — for each registered handler: its `Whitelists` set equals the `allOf` `then.properties.whitelists.required` for its name (empty when no `allOf` entry), and every role is in `properties.whitelists.propertyNames.enum`.
  - `AnAcmePayloadWithBothRolesValidates`; `AnAcmePayloadWithoutAlbumIsRejected`; `AMisspelledRoleIsRejected` (`artsit`); `ARootWithAColonIsRejected`; `ACacheRootPayloadIsRejected` (`additionalProperties: false`); `ASamplePayloadWithoutWhitelistsValidates`.
  - `TheSchemaDescribesTheConfigRecord` (existing) still passes against the new record.
- [ ] **Step 2: Run** `--filter-class "BaseApi.Tests.SKNormalizer.SKNormalizerConfigSchemaTests"` — expect FAIL.
- [ ] **Step 3: Update the schema file and the two docs.**
- [ ] **Step 4: Run** it — expect PASS.
- [ ] **Step 5: Commit** `feat(sknormalizer): config schema lists the whitelist roles`.

---

### Task 4: Acto e2e payload fixtures

**Files:**
- Modify: `src/Acto/e2e/regression/1-build.spec.ts:46`, `src/Acto/e2e/regression/2-shared.spec.ts:21`
- Modify: `src/tests/BaseApi.Tests/Analyst/Fixtures/running-graph-busy-mixed-feed.json` only if a test asserts its payload text (otherwise leave the historical fixture)

- [ ] **Step 1:** Replace each `"cacheRoot": X` in SK Normalizer payloads with `"whitelists": {"artist": X}`; for an `Acme` payload also add `"album": <a second e2e root>` and make sure the spec creates that cache wherever it creates the artist cache (read the spec to see whether it starts the workflow; if it only builds/saves, the root names are enough).
- [ ] **Step 2: Run** `cd src/Acto && npx tsc --noEmit -p .` and `npx playwright test --list e2e/regression/1-build.spec.ts e2e/regression/2-shared.spec.ts` — expect clean.
- [ ] **Step 3: Commit** `test(acto): SK Normalizer payloads name whitelists by role`.

---

### Task 5: Rollout on dev and live check (confirm with the user before starting)

- [ ] **Step 1:** Ask the user to confirm the dev rollout (it stops the SK Normalizer workflows, including the chain).
- [ ] **Step 2:** List the workflows whose steps run the SK Normalizer (`GET /api/v1/steps` filtered by the processor id of `processor-sknormalizer`, then the workflows reaching them); `POST /orchestration/stop` each and wait until absent from `/orchestration/live`.
- [ ] **Step 3:** POST the new schema version (definition from Task 3, version above the current `sknormalizer-config`).
- [ ] **Step 4:** `docker build -f src/Processor.SKNormalizer/Dockerfile -t processor-sknormalizer:local .`; import into `desktop-control-plane`; `kubectl -n skp rollout restart deploy/processor-sknormalizer`; read the new source hash from the "no processor registered for source hash" log (or the built DLL); PUT the processor row with the hash and the new `configSchemaId`; wait until its liveness is healthy.
- [ ] **Step 5:** Create cache `album-whitelist` (root e.g. `chain-albums`) with items `SKP Endless Feed` → `SKP Endless Feed`, `SKP Seed Archives` → `SKP Seed Archives`; bind it to each SK Normalizer workflow; PUT each SK Normalizer assignment to `{"handler": "<same>", "whitelists": {"artist": "<old cacheRoot>", "album": "chain-albums"}}` (no `album` for non-Acme handlers unless they had a `cacheRoot`).
- [ ] **Step 6:** Start each workflow; expect 202 and live; for the chain, its L2 `roots` lists both roots with key counts equal to item counts.
- [ ] **Step 7: Live check:** run `tools/simulate-approved-feed.py` (chain id `8cfdbcdb-…`) for one cycle; in Elasticsearch, the chain's SK Normalizer step completes with `attributes.Verdict = Listed` and `VerdictKind = WhitelistVerdict`, and whitelist lookups log `WhitelistRole` `artist` and `album`. Then run `tools/simulate-unapproved-feed.py` for one cycle and expect `ArtistUnlisted` cancels with no album lookup logged for those items.
- [ ] **Step 8:** Report to the user with the commands' output; update memory notes (rollout done, roots used).
