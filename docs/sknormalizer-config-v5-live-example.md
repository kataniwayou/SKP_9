# SK Normalizer config schema v5 — the live example

The config schema row `sk-normalizer-config-v5` 5.0.0 as it runs on dev since 2026-12-02 (schema id there
`414d27d7-ad10-410d-a865-442d31d6d908`), with a valid payload and the album whitelist cache it needs. Use it when
shipping the SK Normalizer "whitelists by role" change to another system. The definition below is identical to
`src/tests/BaseApi.Tests/Schemas/sknormalizer-config.json` (checked against the live row on 2026-12-02); if they ever
differ, the test file is the source. Design: `docs/superpowers/specs/2026-12-02-sknormalizer-whitelist-roles-design.md`;
full rebuild order: `docs/rebuild-filefetcher-archiveexpander-chain.md` (§2.8 schema, §3.6 processor row, §6.6 payload,
step 6b album cache).

## The definition (readable)

```json
{
  "$schema": "https://json-schema.org/draft/2020-12/schema",
  "title": "SKNormalizer step payload",
  "type": "object",
  "properties": {
    "handler": {
      "type": "string",
      "description": "The provider handler to apply. One of the names this processor version carries.",
      "enum": [
        "Acme",
        "AlphaBeta",
        "Sample"
      ]
    },
    "whitelists": {
      "anyOf": [
        {
          "type": "object"
        },
        {
          "type": "null"
        }
      ],
      "description": "Role -> cache root. Each key is a whitelist role the handler looks up (artist, album); each value is the NAME of a cache Root, not its address (the L2 address skp:{workflowId}:cache:{root} is composed at dispatch from the workflow id the message carries). Each root must be a cache bound to the workflow through WorkflowCaches -- nothing validates that, and a mismatch is a deterministic failed step naming the root. Acme requires both roles; AlphaBeta and Sample need none. Declared here because ConfigSchemaConformance compares the record's shape to this definition at startup, so every property on the config record must be described. The object-or-null type is an anyOf, not a type keyword, because ConfigSchemaConformance reads a Dictionary as a CLR array and would refuse a type of object.",
      "propertyNames": {
        "enum": [
          "artist",
          "album"
        ]
      },
      "additionalProperties": {
        "type": "string",
        "minLength": 1,
        "pattern": "^[^:]+$"
      }
    }
  },
  "required": [
    "handler"
  ],
  "additionalProperties": false,
  "allOf": [
    {
      "if": {
        "properties": {
          "handler": {
            "const": "Acme"
          }
        }
      },
      "then": {
        "required": [
          "whitelists"
        ],
        "properties": {
          "whitelists": {
            "type": "object",
            "required": [
              "artist",
              "album"
            ]
          }
        }
      }
    }
  ]
}
```

What it enforces at Start (BaseApi's `payloadConfigSchema` gate) and in Acto's payload check:

- `handler` is one of `Acme`, `AlphaBeta`, `Sample`.
- `whitelists` maps a **role** to a **cache root**. Roles are only `artist` and `album`; a root is non-empty and has no
  `:`. Nothing checks that the root names a cache bound to the workflow — that is the operator's.
- `Acme` requires `whitelists` as an object with both `artist` and `album`; `AlphaBeta` and `Sample` need none.
- No other property: the old `cacheRoot` is refused.
- `whitelists` is "object or null" through `anyOf`, not `"type": ["object", "null"]`: the processor's startup check
  (`ConfigSchemaConformance` in BaseProcessor.Core 1.0.0) reads a dictionary property as an array and would refuse a
  type of object. Keep the `anyOf`.

## The POST that creates the row

`definition` is the schema above as a JSON string.

```http
POST /api/v1/schemas
Content-Type: application/json

{
  "name": "sk-normalizer-config-v5",
  "version": "5.0.0",
  "description": "SKNormalizer step payload. Supersedes sk-normalizer-config-v4 4.0.0, which declared cacheRoot -- one dictionary's name for the one list a handler could check. The record now declares whitelists, a map from role (artist, album) to cache root, and Acme requires both roles. A referenced definition cannot be edited, so renaming a property needs a new row.",
  "definition": "{\"$schema\": \"https://json-schema.org/draft/2020-12/schema\", \"title\": \"SKNormalizer step payload\", \"type\": \"object\", \"properties\": {\"handler\": {\"type\": \"string\", \"description\": \"The provider handler to apply. One of the names this processor version carries.\", \"enum\": [\"Acme\", \"AlphaBeta\", \"Sample\"]}, \"whitelists\": {\"anyOf\": [{\"type\": \"object\"}, {\"type\": \"null\"}], \"description\": \"Role -> cache root. Each key is a whitelist role the handler looks up (artist, album); each value is the NAME of a cache Root, not its address (the L2 address skp:{workflowId}:cache:{root} is composed at dispatch from the workflow id the message carries). Each root must be a cache bound to the workflow through WorkflowCaches -- nothing validates that, and a mismatch is a deterministic failed step naming the root. Acme requires both roles; AlphaBeta and Sample need none. Declared here because ConfigSchemaConformance compares the record's shape to this definition at startup, so every property on the config record must be described. The object-or-null type is an anyOf, not a type keyword, because ConfigSchemaConformance reads a Dictionary as a CLR array and would refuse a type of object.\", \"propertyNames\": {\"enum\": [\"artist\", \"album\"]}, \"additionalProperties\": {\"type\": \"string\", \"minLength\": 1, \"pattern\": \"^[^:]+$\"}}}, \"required\": [\"handler\"], \"additionalProperties\": false, \"allOf\": [{\"if\": {\"properties\": {\"handler\": {\"const\": \"Acme\"}}}, \"then\": {\"required\": [\"whitelists\"], \"properties\": {\"whitelists\": {\"type\": \"object\", \"required\": [\"artist\", \"album\"]}}}}]}"
}
```

Record the returned id and put it on the `sk-normalizer` processor row as `configSchemaId` (with the new image's source
hash, read from the pod's "no processor registered for source hash" log line).

## Payloads

Valid (the live chain's Acme step, assignment `sk-normalizer-sample-assignment`):

```json
{"handler": "Acme", "whitelists": {"artist": "chain-artists", "album": "chain-albums"}}
```

Also valid: `{"handler": "AlphaBeta"}`, `{"handler": "Sample"}`.

### Payload example: the assignment that carries it

A payload lives on an assignment row bound to the step; `payload` is the JSON above **as a string**. The live chain's
row (dev, read back 2026-12-02):

```json
{
  "id": "5baddcdb-f356-452f-b05b-29603781383a",
  "name": "sk-normalizer-sample-assignment",
  "version": "1.0.0",
  "stepId": "4e36b683-e52c-45d7-b219-5583a480385f",
  "payload": "{\"handler\": \"Acme\", \"whitelists\": {\"artist\": \"chain-artists\", \"album\": \"chain-albums\"}}"
}
```

Moving an existing v4 payload to v5 (workflow stopped first) — send the row back with the new payload:

```http
PUT /api/v1/assignments/5baddcdb-f356-452f-b05b-29603781383a
Content-Type: application/json

{
  "name": "sk-normalizer-sample-assignment",
  "version": "1.0.0",
  "description": "<keep the row's description>",
  "stepId": "4e36b683-e52c-45d7-b219-5583a480385f",
  "payload": "{\"handler\": \"Acme\", \"whitelists\": {\"artist\": \"chain-artists\", \"album\": \"chain-albums\"}}"
}
```

| | v4 payload (before) | v5 payload (after) |
|---|---|---|
| Acme | `{"handler": "Acme", "cacheRoot": "chain-artists"}` | `{"handler": "Acme", "whitelists": {"artist": "chain-artists", "album": "chain-albums"}}` |
| AlphaBeta | `{"handler": "AlphaBeta"}` | unchanged |
| Sample | `{"handler": "Sample"}` | unchanged (a v4 `cacheRoot` on it must be removed or moved to `whitelists.artist`) |

The ids are dev's; on another system use that system's assignment and step ids.

Refused at Start (422 `payloadConfigSchema`, a `Start problem` line in Acto):

| Payload | Why |
|---|---|
| `{"handler": "Acme", "whitelists": {"artist": "chain-artists"}}` | Acme requires `album` |
| `{"handler": "Acme", "whitelists": null}` | Acme requires an object |
| `{"handler": "Acme", "whitelists": {"artsit": "x", "album": "y"}}` | `artsit` is not a role |
| `{"handler": "Acme", "cacheRoot": "chain-artists"}` | `cacheRoot` is no property any more |
| `{"handler": "Acme", "whitelists": {"artist": "a:b", "album": "y"}}` | a root must not contain `:` |

## The caches a live Acme step needs

Each role's root must be the root of a cache bound to the workflow (the start uploads every bound cache to L2):

| Role | Cache (dev) | Root | Items (key → canonical value) |
|---|---|---|---|
| artist | `chain-artist-whitelist` | `chain-artists` | the approved artists |
| album | `chain-album-whitelist` | `chain-albums` | `SKP Endless Feed` → `SKP Endless Feed`, `SKP Seed Archives` → `SKP Seed Archives` |

```http
POST /api/v1/caches
Content-Type: application/json

{"name": "chain-album-whitelist", "version": "1.0.0", "root": "chain-albums",
 "description": "Albums the chain publishes (SK Normalizer album role). Key = album as the sidecar writes it; value = its canonical form."}

POST /api/v1/caches/{id}/items
Content-Type: application/json

{"items": [{"key": "SKP Endless Feed", "value": "SKP Endless Feed"},
           {"key": "SKP Seed Archives", "value": "SKP Seed Archives"}]}
```

Then add the cache id to the workflow's `cacheIds` (a workflow PUT replaces all its lists: send every list back).

## What the processor records

Per item, Acme checks the artist list, then — only if the artist is listed — the album list:

| Outcome | `attributes.VerdictKind` | `attributes.Verdict` |
|---|---|---|
| both listed (artist and album replaced by their canonical values) | `WhitelistVerdict` | `Listed` |
| artist not listed (album not looked up) | `WhitelistVerdict` | `ArtistUnlisted` |
| artist listed, album not listed | `WhitelistVerdict` | `AlbumUnlisted` |
| no artist / no album in the sidecar | — (cancelled, no verdict) | — |

Each lookup logs `WhitelistRole` (`artist` / `album`), `WhitelistRoot`, `WhitelistValue` and `WhitelistVerdict`
(`Listed` / `Unlisted`).
