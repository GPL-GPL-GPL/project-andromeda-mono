import type { EmbeddingVector } from "@andromeda/shared/memory/types";

import {
  LocalDeterministicEmbeddingProvider,
  type EmbeddingProvider
} from "./embeddingProvider";

export interface VectorStoreQueryHit {
  readonly id: string;
  readonly score: number;
}

/**
 * Vector backend decision (Round 2): use sql.js + an in-process cosine
 * similarity scan. Reasoning:
 *
 *   - sql.js is already a dependency (catalog DB), so no new native build.
 *   - hnswlib-node would force a Windows native rebuild for ~10k vectors of
 *     headroom we don't need yet.
 *   - At ~10k vectors x 384 dims, a single linear scan in TS is well under a
 *     frame budget; we'll swap to a real ANN library when usage proves we
 *     need one.
 *
 * Persistence column shape (deferred to Round 3 sql.js wiring):
 *
 *   CREATE TABLE embedding (
 *     id TEXT PRIMARY KEY,
 *     model TEXT NOT NULL,
 *     dimensions INTEGER NOT NULL,
 *     source_node_id TEXT NOT NULL,
 *     values_json TEXT NOT NULL
 *   );
 *
 * Until that lands, we keep a `Map<id, EmbeddingVector>` in memory and stub
 * `flush()` so the persistence call site is established.
 */
export interface VectorStore {
  upsert(vector: EmbeddingVector): Promise<void>;
  query(text: string, topK: number): Promise<readonly VectorStoreQueryHit[]>;
  delete(id: string): Promise<void>;
}

export interface VectorStoreQueryOptions {
  readonly model?: string;
}

export interface InMemoryVectorStoreOptions {
  readonly embeddingProvider?: EmbeddingProvider;
  readonly defaultModel?: string;
}

export class InMemoryVectorStore implements VectorStore {
  private readonly vectors: Map<string, EmbeddingVector> = new Map();
  private readonly provider: EmbeddingProvider;
  private readonly defaultModel: string | null;

  public constructor(options: InMemoryVectorStoreOptions = {}) {
    this.provider = options.embeddingProvider ?? new LocalDeterministicEmbeddingProvider();
    this.defaultModel = options.defaultModel ?? null;
  }

  public upsert(vector: EmbeddingVector): Promise<void> {
    if (vector.values.length !== vector.dimensions) {
      const err = new Error(
        `VectorStore.upsert: vector dimensions ${vector.dimensions} does not match values length ${vector.values.length}`
      );
      console.error("VectorStore.upsert dimension mismatch", err.stack ?? err.message);
      return Promise.reject(err);
    }
    this.vectors.set(vector.id, vector);
    // Persistence stub: Round 3 will write through to sql.js here.
    return Promise.resolve();
  }

  public delete(id: string): Promise<void> {
    this.vectors.delete(id);
    return Promise.resolve();
  }

  public async query(
    text: string,
    topK: number,
    options: VectorStoreQueryOptions = {}
  ): Promise<readonly VectorStoreQueryHit[]> {
    if (topK <= 0) {
      return [];
    }
    let queryVector: EmbeddingVector;
    try {
      const [embedded] = await this.provider.embed([text]);
      if (!embedded) {
        return [];
      }
      queryVector = embedded;
    } catch (error) {
      console.error(
        "VectorStore.query: embedding provider failed",
        error instanceof Error ? error.stack ?? error.message : error
      );
      return [];
    }

    const requestedModel = options.model ?? this.defaultModel ?? queryVector.model;
    const hits: VectorStoreQueryHit[] = [];
    for (const stored of this.vectors.values()) {
      if (stored.model !== requestedModel) {
        continue;
      }
      if (stored.dimensions !== queryVector.dimensions) {
        // Defensive: same model name should imply same dimensions, but skip
        // mismatched rows rather than corrupt the score list.
        continue;
      }
      const score = cosineSimilarity(queryVector.values, stored.values);
      hits.push({ id: stored.id, score });
    }

    hits.sort((a, b) => b.score - a.score);
    return hits.slice(0, topK);
  }

  /** Test/inspection helper. Not part of the `VectorStore` interface. */
  public size(): number {
    return this.vectors.size;
  }
}

/**
 * Cosine similarity = dot(a, b) / (|a| * |b|). Returns 0 for zero-norm
 * vectors so callers don't divide by zero.
 */
export function cosineSimilarity(
  a: readonly number[],
  b: readonly number[]
): number {
  if (a.length !== b.length || a.length === 0) {
    return 0;
  }
  let dot = 0;
  let normA = 0;
  let normB = 0;
  for (let i = 0; i < a.length; i += 1) {
    const ai = a[i] ?? 0;
    const bi = b[i] ?? 0;
    dot += ai * bi;
    normA += ai * ai;
    normB += bi * bi;
  }
  if (normA === 0 || normB === 0) {
    return 0;
  }
  return dot / (Math.sqrt(normA) * Math.sqrt(normB));
}
