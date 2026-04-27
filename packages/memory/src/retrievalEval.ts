import type { EmbeddingProvider } from "./embeddingProvider";
import { defaultRetrievalEvalCorpus } from "./evalCorpus";
import type { VectorStore } from "./vectorStore";

export interface RetrievalEvalEntry {
  readonly query: string;
  readonly expectedNodeIds: readonly string[];
}

export interface RetrievalEvalPerQuery {
  readonly query: string;
  readonly expectedNodeIds: readonly string[];
  readonly returnedNodeIds: readonly string[];
  readonly precision: number;
  readonly recall: number;
  readonly reciprocalRank: number;
}

export interface RetrievalEvalResult {
  readonly precisionAtK: number;
  readonly recallAtK: number;
  readonly meanReciprocalRank: number;
  readonly perQuery: readonly RetrievalEvalPerQuery[];
}

export interface RetrievalEvalInput {
  readonly vectorStore: VectorStore;
  readonly embeddingProvider: EmbeddingProvider;
  readonly corpus?: readonly RetrievalEvalEntry[];
  readonly topK?: number;
}

export interface RetrievalEvalHarness {
  evaluate(input: RetrievalEvalInput): Promise<RetrievalEvalResult>;
}

const DEFAULT_TOP_K = 5;

/**
 * Compute precision@k for a single query. Precision = (# of returned ids
 * that appear in the expected set) / k_effective, where k_effective is the
 * actual number of returned ids (capped at `topK`). If nothing was returned,
 * precision is 0.
 */
function computePrecision(
  returnedIds: readonly string[],
  expectedIds: ReadonlySet<string>
): number {
  if (returnedIds.length === 0) {
    return 0;
  }
  let hits = 0;
  for (const id of returnedIds) {
    if (expectedIds.has(id)) {
      hits += 1;
    }
  }
  return hits / returnedIds.length;
}

/**
 * Compute recall@k for a single query. Recall = (# of expected ids found
 * in returned ids) / |expected|. If the expected set is empty, recall is 1
 * (vacuous truth — the query had no required hits and we satisfied them).
 */
function computeRecall(
  returnedIds: readonly string[],
  expectedIds: ReadonlySet<string>
): number {
  if (expectedIds.size === 0) {
    return 1;
  }
  const returnedSet = new Set(returnedIds);
  let hits = 0;
  for (const id of expectedIds) {
    if (returnedSet.has(id)) {
      hits += 1;
    }
  }
  return hits / expectedIds.size;
}

/**
 * Compute reciprocal rank for a single query: 1 / (rank of first expected
 * hit, 1-indexed). Returns 0 if no expected id was found.
 */
function computeReciprocalRank(
  returnedIds: readonly string[],
  expectedIds: ReadonlySet<string>
): number {
  for (let i = 0; i < returnedIds.length; i += 1) {
    const id = returnedIds[i];
    if (id !== undefined && expectedIds.has(id)) {
      return 1 / (i + 1);
    }
  }
  return 0;
}

/**
 * Default retrieval evaluation harness.
 *
 * For each corpus entry:
 *   1. Embed the query string via the supplied `EmbeddingProvider`. We do
 *      this (rather than letting `VectorStore.query` embed internally) so
 *      provider failures are observable here and so future providers that
 *      batch embeddings can be slotted in without changing the harness.
 *   2. Run `vectorStore.query(query, topK)` to get the top-K candidate ids.
 *      The interface uses `query` rather than `search`; semantically
 *      equivalent — the store does the cosine scan and returns hits sorted
 *      by descending score.
 *   3. Compute precision@k, recall@k, and reciprocal rank for that query
 *      against the entry's `expectedNodeIds`.
 *
 * Aggregate metrics are simple arithmetic means across the per-query
 * results. Throws if the corpus is empty (defensive — averaging over zero
 * would silently return NaN).
 */
export class DefaultRetrievalEvalHarness implements RetrievalEvalHarness {
  public async evaluate(input: RetrievalEvalInput): Promise<RetrievalEvalResult> {
    try {
      const corpus = input.corpus ?? defaultRetrievalEvalCorpus;
      const topK = input.topK ?? DEFAULT_TOP_K;

      if (corpus.length === 0) {
        throw new Error(
          "RetrievalEvalHarness.evaluate: corpus is empty; cannot compute metrics over zero queries"
        );
      }
      if (!Number.isInteger(topK) || topK <= 0) {
        throw new Error(
          `RetrievalEvalHarness.evaluate: topK must be a positive integer, got ${topK}`
        );
      }

      const perQuery: RetrievalEvalPerQuery[] = [];
      let precisionSum = 0;
      let recallSum = 0;
      let reciprocalRankSum = 0;

      for (const entry of corpus) {
        // Step 1: embed the query (surface provider failures here).
        await input.embeddingProvider.embed([entry.query]);

        // Step 2: run vector store search.
        const hits = await input.vectorStore.query(entry.query, topK);
        const returnedNodeIds: readonly string[] = hits.map((hit) => hit.id);

        // Step 3: per-query metrics.
        const expectedSet = new Set(entry.expectedNodeIds);
        const precision = computePrecision(returnedNodeIds, expectedSet);
        const recall = computeRecall(returnedNodeIds, expectedSet);
        const reciprocalRank = computeReciprocalRank(returnedNodeIds, expectedSet);

        perQuery.push({
          query: entry.query,
          expectedNodeIds: entry.expectedNodeIds,
          returnedNodeIds,
          precision,
          recall,
          reciprocalRank
        });

        precisionSum += precision;
        recallSum += recall;
        reciprocalRankSum += reciprocalRank;
      }

      const denom = perQuery.length;
      return {
        precisionAtK: precisionSum / denom,
        recallAtK: recallSum / denom,
        meanReciprocalRank: reciprocalRankSum / denom,
        perQuery
      };
    } catch (error) {
      console.error(
        "DefaultRetrievalEvalHarness.evaluate failed",
        error instanceof Error ? error.stack ?? error.message : error
      );
      throw error;
    }
  }
}
