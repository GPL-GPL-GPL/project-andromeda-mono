Back to master plan: [docs/master-plan.md](../../master-plan.md)

# Phase 5: Memory, Context, And Compaction

## Objective

Build a research-grade memory layer that captures every meaningful event, embeds it, links it into a graph, supports configurable context compaction, and is auditable end-to-end (original context, compacted context, retrieval hits, model-facing prompt).

## Numbered Steps

80. Build append-only memory event ingestion from scans, missions, reviews, file touches, usage, blockers.
81. Add local embeddings and vector store.
82. Add memory graph linking projects, files, missions, agents, prompts, reviews, concepts, failures.
83. Add inquiry threads anchored to stars, workers, missions, collisions, and review bundles.
84. Add trace replay for mission timelines.
85. Add configurable `ContextPolicy` per runtime, project, mission type, and role.
86. Add settable auto-compaction prompts.
87. Add compaction preview before long missions.
88. Store original context, compacted context, retrieval hits, and model-facing prompt as auditable artifacts.
89. Add retrieval evaluation harness.
90. Add memory quality metrics: hit usefulness, stale memory, contradiction detection.
91. Add manual memory pin/unpin.
92. Add memory deletion/redaction tools.

## Acceptance Criteria

Long missions can compact context using configurable prompts and link outputs back to project memory. The retrieval evaluation harness reports hit rate ≥ 0.7 on a 50-pair gold corpus.

## Package ownership

`packages/memory` owns:
- `graph/memoryGraph.ts` — `MemoryGraph` interface; `InMemoryMemoryGraph` and `Sqljs MemoryGraph` impls.
- `graph/nodes.ts` — node kinds (`project`, `file`, `mission`, `agent`, `prompt`, `review`, `concept`, `failure`).
- `graph/edges.ts` — edge kinds (`derivedFrom`, `references`, `contradicts`, `pins`).
- `embeddings/embeddingProvider.ts` — `EmbeddingProvider` interface; `DeterministicHashEmbedder` (no model needed) and a stub `OpenAIEmbeddingProvider` (throws when no key set).
- `embeddings/vectorStore.ts` — flat L2 store with cosine search.
- `freshness/freshnessTracker.ts` — last-touched timestamps per node; stale > 30 days.
- `context/contextPolicy.ts` — `ContextPolicy` resolver per (runtime, project, missionType, role).
- `context/compactor.ts` — `Compactor` interface; `LlmCompactor` calls runtime adapter; `HeuristicCompactor` for tests.
- `context/compactionSnapshot.ts` — `(originalContext, compactedContext, retrievalHits, modelFacingPrompt, inputNodeIds)` audit record.
- `eval/retrievalEval.ts` — runs query/expected-hit pairs from `eval/corpus.json` (50 pairs).
- `eval/corpus.ts` — gold corpus generator from real catalog data.

## Embedding strategy

Default is `DeterministicHashEmbedder`: a stable 256-dim vector derived from token bag-of-words hashes. Adequate for retrieval evals at the scale of one user's project history. The `OpenAIEmbeddingProvider` is wired in as a setting but throws when `OPENAI_API_KEY` is unset — enabling it is a Phase 7 polish item, not a launch dependency.

## Compaction flow

`Compactor.compact(input: CompactionInput): Promise<CompactionResult>`:
1. Resolve `ContextPolicy` for (runtime, project, missionType, role).
2. Retrieve top-k candidate nodes from `MemoryGraph` filtered by policy.
3. Build prompt from `policy.compactionPromptTemplate` + retrieved nodes + recent events.
4. Call runtime adapter with prompt; collect compacted output.
5. Persist `CompactionSnapshot` with audit fields.
6. Return `(modelFacingPrompt, retrievalHits, compactedContext)`.

`HeuristicCompactor` skips step 4 and uses a deterministic summarizer for tests.

## Retrieval eval

`runRetrievalEval(corpus, graph, embedder)` reports:
- Hit rate at k=5.
- Mean reciprocal rank.
- Stale-hit rate (hits whose freshness > 30 days).
- Contradiction signals (hits with `contradicts` edges to each other).
