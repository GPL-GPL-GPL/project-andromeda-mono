import { describe, expect, it } from "vitest";

import { LocalDeterministicEmbeddingProvider } from "./embeddingProvider";

describe("LocalDeterministicEmbeddingProvider", () => {
  it("produces vectors of the configured dimension", async () => {
    const provider = new LocalDeterministicEmbeddingProvider(384);
    const [vector] = await provider.embed(["alpha"]);
    expect(vector).toBeDefined();
    expect(vector?.dimensions).toBe(384);
    expect(vector?.values).toHaveLength(384);
    expect(vector?.model).toBe("local-deterministic-sha256-v1");
  });

  it("returns deterministic output for the same input", async () => {
    const provider = new LocalDeterministicEmbeddingProvider(64);
    const [first] = await provider.embed(["mission charter"]);
    const [second] = await provider.embed(["mission charter"]);
    expect(first).toBeDefined();
    expect(second).toBeDefined();
    expect(first?.values).toEqual(second?.values);
    expect(first?.id).toBe(second?.id);
  });

  it("differentiates distinct inputs and L2-normalizes output", async () => {
    const provider = new LocalDeterministicEmbeddingProvider(64);
    const [a] = await provider.embed(["alpha"]);
    const [b] = await provider.embed(["beta"]);
    expect(a).toBeDefined();
    expect(b).toBeDefined();
    expect(a?.values).not.toEqual(b?.values);

    const norm = Math.hypot(...(a?.values ?? []));
    // Normalized vectors should sit on the unit sphere within float epsilon.
    expect(norm).toBeGreaterThan(0.999);
    expect(norm).toBeLessThan(1.001);
  });
});
