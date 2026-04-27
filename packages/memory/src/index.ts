// Phase 5 memory package — public surface barrel.

export type {
  VectorStore,
  VectorStoreQueryHit,
  VectorStoreQueryOptions
} from "./vectorStore";
export { InMemoryVectorStore, cosineSimilarity } from "./vectorStore";

export type { SqlJsVectorStoreOptions } from "./persistedVectorStore";
export { SqlJsVectorStore } from "./persistedVectorStore";

export type { EmbeddingProvider } from "./embeddingProvider";
export {
  LocalDeterministicEmbeddingProvider,
  LocalEmbeddingProvider,
  OpenAIEmbeddingProvider
} from "./embeddingProvider";

export type { MemoryGraph, MemoryGraphSnapshot } from "./memoryGraph";
export { LocalMemoryGraph } from "./memoryGraph";

export { SqlJsMemoryGraph } from "./persistedMemoryGraph";

export {
  MEMORY_DB_SCHEMA_VERSION,
  MEMORY_DB_MIGRATIONS,
  MEMORY_DB_SCHEMA_META_UPSERT,
  MEMORY_DB_SCHEMA_META_SELECT,
  applyMemoryMigrations
} from "./memorySchema";

export type {
  AssembledContext,
  AssembledContextMessage,
  ContextPolicyApplyInput,
  ContextPolicyApplyResult,
  ContextPolicyEngine
} from "./contextPolicyEngine";
export {
  DefaultContextPolicyEngine,
  defaultCompactionTrigger,
  matchesGlob
} from "./contextPolicyEngine";

export type {
  Compactor,
  CompactionInput,
  CompactionPromptTemplate,
  DefaultCompactorOptions
} from "./compaction";
export {
  DefaultCompactor,
  defaultCompactionPromptTemplate,
  estimateTokens,
  renderCompactionPrompt
} from "./compaction";

export type {
  RetrievalEvalEntry,
  RetrievalEvalHarness,
  RetrievalEvalInput,
  RetrievalEvalPerQuery,
  RetrievalEvalResult
} from "./retrievalEval";
export { DefaultRetrievalEvalHarness } from "./retrievalEval";

export { defaultRetrievalEvalCorpus } from "./evalCorpus";

export type { FreshnessTracker } from "./freshnessTracker";
export { DefaultFreshnessTracker, freshnessThresholds } from "./freshnessTracker";
