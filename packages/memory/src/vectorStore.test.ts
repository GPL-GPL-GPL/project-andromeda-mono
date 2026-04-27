import { describe, expect, it } from "vitest";

import type { EmbeddingVector } from "@andromeda/shared/memory/types";

import { LocalDeterministicEmbeddingProvider } from "./embeddingProvider";
import { InMemoryVectorStore, cosineSimilarity } from "./vectorStore";

async function buildVector(
  provider: LocalDeterministicEmbeddingProvider,
  text: string,
  sourceNodeId: string,
  modelOverride?: string
): Promise<EmbeddingVector> {
  const base = await provider.embedForNode(text, sourceNodeId);
  if (modelOverride === undefined) {
    return base;
  }
  return {
    id: base.id,
    model: modelOverride,
    dimensions: base.dimensions,
    values: base.values,
    sourceNodeId: base.sourceNodeId
  };
}

describe("cosineSimilarity", () => {
  it("returns 1 for identical vectors and 0 for zero-norm", () => {
    expect(cosineSimilarity([1, 0, 0], [1, 0, 0])).toBeCloseTo(1, 6);
    expect(cosineSimilarity([0, 0, 0], [1, 0, 0])).toBe(0);
  });
});

describe("InMemoryVectorStore", () => {
  it("returns hits sorted by descending cosine score", async () => {
    const provider = new LocalDeterministicEmbeddingProvider(64);
    const store = new InMemoryVectorStore({ embeddingProvider: provider });

    await store.upsert(await buildVector(provider, "alpha bravo charlie", "node-a"));
    await store.upsert(await buildVector(provider, "delta echo foxtrot", "node-b"));
    await store.upsert(await buildVector(provider, "golf hotel india", "node-c"));

    const hits = await store.query("alpha bravo charlie", 3);
    expect(hits).toHaveLength(3);
    // The exact-match query should rank node-a first with score ~1.
    expect(hits[0]?.score).toBeGreaterThan(0.999);
    const stored = await provider.embedForNode("alpha bravo charlie", "node-a");
    expect(hits[0]?.id).toBe(stored.id);
    // Scores must be non-increasing.
    for (let i = 1; i < hits.length; i += 1) {
      const prev = hits[i - 1]?.score ?? Number.POSITIVE_INFINITY;
      const curr = hits[i]?.score ?? Number.NEGATIVE_INFINITY;
      expect(curr).toBeLessThanOrEqual(prev);
    }
  });

  it("filters by model so cross-model vectors do not pollute results", async () => {
    const provider = new LocalDeterministicEmbeddingProvider(32);
    const store = new InMemoryVectorStore({ embeddingProvider: provider });

    await store.upsert(await buildVector(provider, "alpha", "node-a"));
    await store.upsert(
      await buildVector(provider, "alpha", "node-a-other", "some-other-model")
    );

    const hits = await store.query("alpha", 5);
    // Only the vector tagged with the provider's default model should appear.
    expect(hits).toHaveLength(1);
    expect(hits[0]?.score).toBeGreaterThan(0.999);
  });

  it("rejects upserts whose values length disagrees with declared dimensions", async () => {
    const store = new InMemoryVectorStore({
      embeddingProvider: new LocalDeterministicEmbeddingProvider(8)
    });
    const bogus: EmbeddingVector = {
      id: "v-bogus",
      model: "local-deterministic-sha256-v1",
      dimensions: 8,
      values: [1, 0, 0],
      sourceNodeId: "node-x"
    };
    await expect(store.upsert(bogus)).rejects.toThrow(/dimensions/);
  });
});
