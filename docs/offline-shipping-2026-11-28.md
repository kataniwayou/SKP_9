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
| Processor.SKNormalizer | `ArtistVerdict` (Listed / Unlisted) |
| Acto | cache-items pages, jump to key, chat paging; its `openapi/baseapi.v1.json` is inside the project |

## 3. Services where only `packages.lock.json` changed: rebuild anyway, or they keep the old libraries without the leak fix and the meter

- Orchestrator
- Processor.KafkaImporter, FileFetcher, ArchiveExpander, ArchiveCollapser, FilePersister, KafkaExporter, OutcomeRecorder
- Processor.ObjectFetcher, ObjectPersister, Napole
- Processor.Analyst, EmsExporter, Sample, if the offline machine runs them

## 4. Tests (only if the offline machine runs them)

`src/tests/BaseApi.Tests`, with new tests and its lock file.
