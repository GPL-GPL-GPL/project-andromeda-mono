import { describe, expect, it } from "vitest";

import { InMemoryUsageRollupService } from "@andromeda/usage";
import type { UsageEvent } from "@andromeda/usage";
import { findBudget } from "@andromeda/shared/performance";

import { graceCeiling, measureMs } from "./measureMs";

/**
 * Phase 7 sub-task 105 — usage regression slice.
 *
 * Generates 1000 synthetic `UsageEvent`s and runs `rollup({ groupBy: "model" })`
 * ten times via `measureMs`. Asserts the median wall time is inside the
 * `usage.rolloutLatencyMs` budget (200ms) with a 2x CI grace ceiling.
 */

const EVENT_COUNT = 1_000;
const MODEL_BUCKETS = [
  "claude-sonnet-4-7",
  "claude-opus-4-7",
  "claude-haiku-4",
  "gpt-5-pro",
  "gpt-5-mini",
  "o3-mini"
] as const;

function buildSyntheticEvents(): readonly UsageEvent[] {
  const events: UsageEvent[] = [];
  for (let i = 0; i < EVENT_COUNT; i += 1) {
    const model = MODEL_BUCKETS[i % MODEL_BUCKETS.length] ?? "claude-sonnet-4-7";
    const occurredAt = new Date(Date.UTC(2026, 3, 26, 0, 0, 0, i)).toISOString();
    events.push({
      id: `usage-${String(i).padStart(6, "0")}`,
      kind: "claude-message",
      runtime: "claude-code-cli",
      provider: "anthropic",
      missionId: `mission-${i % 17}`,
      projectId: `proj-${i % 11}`,
      occurredAt,
      inputTokens: 1024 + (i % 256),
      outputTokens: 512 + (i % 128),
      cacheReadTokens: i % 32,
      cacheWriteTokens: i % 16,
      reasoningTokens: 0,
      costUsd: 0.001 + (i % 7) * 0.0005,
      model,
      payload: { perfBucket: "rolloutLatency" }
    });
  }
  return events;
}

describe("perf: usage rollup latency", () => {
  it("median rollup of 1000 events grouped by model fits within usage.rolloutLatencyMs", async () => {
    const budget = findBudget("usage.rolloutLatencyMs");
    expect(budget).toBeDefined();
    if (budget === undefined) {
      throw new Error("missing budget usage.rolloutLatencyMs");
    }

    const service = new InMemoryUsageRollupService();
    const events = buildSyntheticEvents();

    const result = await measureMs(() => {
      const rollups = service.rollup({ events, groupBy: "model" });
      // Sanity: every model bucket should appear (each model receives ~167 events).
      if (rollups.length !== MODEL_BUCKETS.length) {
        throw new Error(
          `rollup produced ${rollups.length} buckets; expected ${MODEL_BUCKETS.length}`
        );
      }
    });

    console.log(
      `[perf] rollup: median ${result.medianMs.toFixed(2)}ms ` +
        `(min ${result.minMs.toFixed(2)}, max ${result.maxMs.toFixed(2)}, ` +
        `mean ${result.meanMs.toFixed(2)}, target ${budget.targetMs}ms)`
    );

    expect(result.medianMs).toBeLessThan(graceCeiling(budget));
  }, 30_000);
});
