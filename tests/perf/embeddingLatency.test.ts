import { describe, expect, it } from "vitest";

import { LocalDeterministicEmbeddingProvider } from "@andromeda/memory";
import { findBudget } from "@andromeda/shared/performance";

import { graceCeiling, measureTotalMs } from "./measureMs";

/**
 * Phase 7 sub-task 105 — memory regression slice.
 *
 * Embeds 100 synthetic strings via `LocalDeterministicEmbeddingProvider` and
 * asserts the MEAN per-input latency fits inside `memory.embedLatencyMs`
 * with the 2x CI grace factor. Mean (rather than median) is appropriate
 * here because the provider is deterministic and trivial — the worry is
 * not "does one input spike?" but "does the steady-state cost regress?".
 */

const INPUT_COUNT = 100;

function buildSyntheticInputs(): readonly string[] {
  const out: string[] = [];
  for (let i = 0; i < INPUT_COUNT; i += 1) {
    out.push(
      `Phase 7 perf input #${i}: regression suite checking deterministic embedding latency. ` +
        "Lorem ipsum dolor sit amet, consectetur adipiscing elit, sed do eiusmod tempor incididunt."
    );
  }
  return out;
}

describe("perf: deterministic embedding latency", () => {
  it("means under memory.embedLatencyMs per input over a 100-string batch", async () => {
    const budget = findBudget("memory.embedLatencyMs");
    expect(budget).toBeDefined();
    if (budget === undefined) {
      throw new Error("missing budget memory.embedLatencyMs");
    }

    const provider = new LocalDeterministicEmbeddingProvider();
    const inputs = buildSyntheticInputs();

    // Warm up: first call may bear V8 baseline-compile cost.
    await provider.embed(inputs.slice(0, 4));

    const totalMs = await measureTotalMs(async () => {
      const vectors = await provider.embed(inputs);
      expect(vectors.length).toBe(INPUT_COUNT);
    });
    const meanPerInput = totalMs / INPUT_COUNT;

    console.log(
      `[perf] embedding: ${INPUT_COUNT} inputs in ${totalMs.toFixed(2)}ms ` +
        `(${meanPerInput.toFixed(3)}ms/input, target ${budget.targetMs}ms)`
    );

    expect(meanPerInput).toBeLessThan(graceCeiling(budget));
  }, 30_000);
});
