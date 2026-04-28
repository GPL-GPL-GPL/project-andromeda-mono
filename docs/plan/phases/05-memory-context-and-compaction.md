Back to master plan: [docs/master-plan.md](../../master-plan.md)

# Phase 5: Memory, Context, And Compaction

## Objective

Build a local memory layer that captures meaningful events, embeds them, links them into a graph, supports configurable context compaction, and remains auditable end to end.

## Package Ownership

`packages/memory` owns:

- `memoryGraph.ts` and `persistedMemoryGraph.ts`: local memory graph implementations.
- `embeddingProvider.ts`: deterministic local embedding provider.
- `vectorStore.ts` and `persistedVectorStore.ts`: cosine-search vector stores.
- `freshnessTracker.ts`: freshness thresholds and stale-node tracking.
- `contextPolicyEngine.ts`: context policy application and exclusions.
- `compaction.ts`: deterministic local compactor and prompt rendering helpers.
- `retrievalEval.ts` and `evalCorpus.ts`: retrieval evaluation harness and fixture corpus.

## Embedding Strategy

Default embeddings are local and deterministic. They are stable enough for repeatable retrieval tests and require no network, credential, or provider-specific configuration.

## Compaction Strategy

`DefaultCompactor` is local and deterministic. It estimates tokens with the chars-per-token heuristic and emits a clear local summary marker. SDK-backed compaction can be added later through the active runtime discipline, but no raw provider HTTP path is part of this phase.

## Acceptance Criteria

- Long missions can produce compaction snapshots through configurable policies.
- The retrieval evaluation harness remains deterministic.
- Memory flows require no network credentials.
- No unused provider stubs are exported from the package.
