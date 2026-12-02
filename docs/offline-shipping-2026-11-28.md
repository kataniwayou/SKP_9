# Offline shipping: code projects changed since 2026-11-27

2026-11-28

## 1. Shared libraries: code changed, and their packages are committed

| Project | What changed |
| --- | --- |
| Messaging.Contracts | `OutcomeLogScope` (verdict on the outcome record) |
| Messaging.Transport | `ContainerMemoryMetrics` (new memory meter) |
| BaseConsole.Core | registers the memory meter |
| BaseProcessor.Core | verdict support, and the schema-registry leak fix |
| BaseApi.Core | registers the memory meter |

Ship each one's `nugets/1.0.0/*.nupkg`. On the offline machine, clear `~/.nuget/packages/<lib>/1.0.0` for **all five**, or the old cached copy is used.

## 2. Services whose own code changed: rebuild

| Project | What changed |
| --- | --- |
| BaseApi.Service | cache items (paging, the 413 for over-limit bodies, statements in slices), and the schema-registry leak fix |
| Processor.SKNormalizer | `WhitelistVerdict` (Listed / ArtistUnlisted / AlbumUnlisted) |
| Acto | cache-items pages, jump to key, chat paging; its `openapi/baseapi.v1.json` is inside the project |
| Processor.Analyst | the light agent replaces the BIT and the staged loop (commits f22d481e..0ec1014e); `appsettings.json` gains `Analyst:Memory:ElasticBaseUrl`, which falls back to `Analyst:Panels:ElasticBaseUrl` when blank, so the manifest needs no new setting. Only if the offline machine runs it |

Roll out **BaseApi before Acto**, and BaseApi with no old pod beside the new one: scale it to 0, then back to 1. See `k8s/README.md`, "Rolling out the cache items change".

## 3. Services where only `packages.lock.json` changed: rebuild anyway, or they keep the old libraries without the leak fix and the meter

- Orchestrator
- Processor.KafkaImporter, FileFetcher, ArchiveExpander, ArchiveCollapser, FilePersister, KafkaExporter, OutcomeRecorder
- Processor.ObjectFetcher, ObjectPersister, Napole
- Processor.EmsExporter, Sample, if the offline machine runs them

## 4. Tests (only if the offline machine runs them)

`src/tests/BaseApi.Tests`, with new tests and its lock file.

## 5. Dashboards: imported by hand, so re-import them (rebuilding does not bring them)

| File | What changed |
| --- | --- |
| `grafana/dashboards/skp-processor.json` | Memory vs limit stat, Memory row, OS threads |
| `grafana/dashboards/skp-orchestrator.json` | the same |
| `grafana/dashboards/skp-baseapi.json` | the same, plus a new threads panel |
| `kibana/kibana-export.ndjson` | "Step outcomes over time" stacks sk-normalizer-sample by outcome verdict |

Re-import Grafana over the existing boards (same uid; overwrite). The memory panels stay empty until the services from sections 1–3 run with the new meter. Import the Kibana file with "overwrite" on. Both READMEs (`grafana/README.md`, `kibana/README.md`) changed with them.
