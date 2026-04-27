import { describe, expect, it } from "vitest";

import type { EmbeddingVector } from "@andromeda/shared/memory/types";

import type { EmbeddingProvider } from "./embeddingProvider";
import {
  DefaultRetrievalEvalHarness,
  type RetrievalEvalEntry
} from "./retrievalEval";
import type { VectorStore, VectorStoreQueryHit } from "./vectorStore";

/**
 * Stub provider — embedding values don't matter for the harness; we only
 * need `.embed` to resolve so the harness reaches the vector store call.
 */
class StubEmbeddingProvider implements EmbeddingProvider {
  public readonly id: string = "stub-embedding-provider";
  public callCount = 0;

  public async embed(texts: readonly string[]): Promise<readonly EmbeddingVector[]> {
    this.callCount += texts.length;
    return texts.map((_, i) => ({
      id: `emb-${i}`,
      model: "stub-model",
      dimensions: 1,
      values: [1],
      sourceNodeId: `src-${i}`
    }));
  }
}

/**
 * Stub vector store keyed by query string -> ordered list of node ids.
 * The store returns the configured ids (capped at topK) with descending
 * synthetic scores so the harness can compute rank-sensitive metrics.
 */
class StubVectorStore implements VectorStore {
  public constructor(private readonly responses: ReadonlyMap<string, readonly string[]>) {}

  public upsert(): Promise<void> {
    return Promise.resolve();
  }
  public delete(): Promise<void> {
    return Promise.resolve();
  }
  public query(text: string, topK: number): Promise<readonly VectorStoreQueryHit[]> {
    const ids = this.responses.get(text) ?? [];
    const sliced = ids.slice(0, topK);
    return Promise.resolve(
      sliced.map((id, i) => ({ id, score: 1 - i * 0.01 }))
    );
  }
}

describe("DefaultRetrievalEvalHarness.evaluate", () => {
  it("computes precision@k, recall@k, and MRR from a deterministic stub store", async () => {
    const corpus: readonly RetrievalEvalEntry[] = [
      // q1: expected n1; returned [n1, n9, n8, n7, n6] => precision 1/5, recall 1/1, RR 1
      { query: "q1", expectedNodeIds: ["n1"] },
      // q2: expected [n2, n3]; returned [n9, n2, n8, n3, n7] => precision 2/5, recall 2/2, RR 1/2
      { query: "q2", expectedNodeIds: ["n2", "n3"] },
      // q3: expected [n4]; returned [n9, n8, n7] => precision 0/3, recall 0/1, RR 0
      { query: "q3", expectedNodeIds: ["n4"] }
    ];
    const responses = new Map<string, readonly string[]>([
      ["q1", ["n1", "n9", "n8", "n7", "n6"]],
      ["q2", ["n9", "n2", "n8", "n3", "n7"]],
      ["q3", ["n9", "n8", "n7"]]
    ]);
    const harness = new DefaultRetrievalEvalHarness();
    const result = await harness.evaluate({
      vectorStore: new StubVectorStore(responses),
      embeddingProvider: new StubEmbeddingProvider(),
      corpus,
      topK: 5
    });

    expect(result.perQuery).toHaveLength(3);

    const q1 = result.perQuery[0];
    expect(q1?.precision).toBeCloseTo(1 / 5, 6);
    expect(q1?.recall).toBeCloseTo(1, 6);
    expect(q1?.reciprocalRank).toBeCloseTo(1, 6);

    const q2 = result.perQuery[1];
    expect(q2?.precision).toBeCloseTo(2 / 5, 6);
    expect(q2?.recall).toBeCloseTo(1, 6);
    expect(q2?.reciprocalRank).toBeCloseTo(1 / 2, 6);

    const q3 = result.perQuery[2];
    expect(q3?.precision).toBe(0);
    expect(q3?.recall).toBe(0);
    expect(q3?.reciprocalRank).toBe(0);

    // Aggregates = arithmetic mean across the three queries.
    expect(result.precisionAtK).toBeCloseTo((1 / 5 + 2 / 5 + 0) / 3, 6);
    expect(result.recallAtK).toBeCloseTo((1 + 1 + 0) / 3, 6);
    expect(result.meanReciprocalRank).toBeCloseTo((1 + 1 / 2 + 0) / 3, 6);
  });

  it("respects the topK parameter when slicing returned ids", async () => {
    const corpus: readonly RetrievalEvalEntry[] = [
      { query: "q1", expectedNodeIds: ["n5"] }
    ];
    // Returned [n1..n5]; with topK=3 the harness should not see n5 -> RR 0, recall 0.
    const responses = new Map<string, readonly string[]>([
      ["q1", ["n1", "n2", "n3", "n4", "n5"]]
    ]);
    const harness = new DefaultRetrievalEvalHarness();
    const result = await harness.evaluate({
      vectorStore: new StubVectorStore(responses),
      embeddingProvider: new StubEmbeddingProvider(),
      corpus,
      topK: 3
    });

    expect(result.perQuery[0]?.returnedNodeIds).toEqual(["n1", "n2", "n3"]);
    expect(result.perQuery[0]?.recall).toBe(0);
    expect(result.perQuery[0]?.reciprocalRank).toBe(0);
  });

  it("calls the embedding provider once per corpus entry", async () => {
    const corpus: readonly RetrievalEvalEntry[] = [
      { query: "a", expectedNodeIds: ["n-a"] },
      { query: "b", expectedNodeIds: ["n-b"] },
      { query: "c", expectedNodeIds: ["n-c"] }
    ];
    const provider = new StubEmbeddingProvider();
    const harness = new DefaultRetrievalEvalHarness();

    await harness.evaluate({
      vectorStore: new StubVectorStore(new Map()),
      embeddingProvider: provider,
      corpus,
      topK: 5
    });

    expect(provider.callCount).toBe(3);
  });

  it("throws on empty corpus", async () => {
    const harness = new DefaultRetrievalEvalHarness();
    await expect(
      harness.evaluate({
        vectorStore: new StubVectorStore(new Map()),
        embeddingProvider: new StubEmbeddingProvider(),
        corpus: [],
        topK: 5
      })
    ).rejects.toThrow(/empty/);
  });
});
