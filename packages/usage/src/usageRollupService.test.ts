import { describe, expect, it } from "vitest";

import { InMemoryUsageRollupService } from "./usageRollupService";
import type { UsageEvent, UsageRollupKey } from "./types";

function buildEvent(overrides: Partial<UsageEvent> & Pick<UsageEvent, "id">): UsageEvent {
  return {
    kind: "claude-message",
    runtime: "claude-code-cli",
    provider: "anthropic",
    missionId: null,
    projectId: null,
    occurredAt: "2026-04-26T12:00:00.000Z",
    inputTokens: 0,
    outputTokens: 0,
    cacheReadTokens: 0,
    cacheWriteTokens: 0,
    reasoningTokens: 0,
    costUsd: null,
    model: null,
    payload: {},
    ...overrides
  };
}

describe("InMemoryUsageRollupService.rollup — group-by keys", () => {
  const service = new InMemoryUsageRollupService();
  const events: readonly UsageEvent[] = [
    buildEvent({
      id: "e1",
      missionId: "m1",
      projectId: "p1",
      runtime: "claude-code-cli",
      provider: "anthropic",
      model: "claude-opus-4-7",
      occurredAt: "2026-04-25T08:00:00.000Z",
      inputTokens: 100,
      outputTokens: 50,
      cacheReadTokens: 10,
      cacheWriteTokens: 5,
      costUsd: 1.25
    }),
    buildEvent({
      id: "e2",
      missionId: "m1",
      projectId: "p1",
      runtime: "claude-code-cli",
      provider: "anthropic",
      model: "claude-opus-4-7",
      occurredAt: "2026-04-25T18:00:00.000Z",
      inputTokens: 200,
      outputTokens: 80,
      cacheReadTokens: 20,
      cacheWriteTokens: 10,
      costUsd: 2.5
    }),
    buildEvent({
      id: "e3",
      missionId: "m2",
      projectId: "p2",
      runtime: "openai-api",
      provider: "openai",
      model: "gpt-5",
      occurredAt: "2026-04-26T09:30:00.000Z",
      inputTokens: 400,
      outputTokens: 100,
      costUsd: 0.5
    }),
    buildEvent({
      id: "e4",
      missionId: null, // unattributed — should be skipped by default
      projectId: null,
      runtime: "openai-api",
      provider: "openai",
      model: null,
      occurredAt: "2026-04-26T10:00:00.000Z",
      inputTokens: 50,
      outputTokens: 25,
      costUsd: null // null cost should sum as 0
    })
  ];

  it("groups by mission and skips null mission ids by default", () => {
    const result = service.rollup({ events, groupBy: "mission" });
    expect(result).toHaveLength(2);
    const m1 = result.find((r) => r.dimension === "m1");
    const m2 = result.find((r) => r.dimension === "m2");
    expect(m1).toBeDefined();
    expect(m2).toBeDefined();
    expect(m1?.eventCount).toBe(2);
    expect(m1?.inputTokens).toBe(300);
    expect(m1?.outputTokens).toBe(130);
    expect(m1?.costUsd).toBeCloseTo(3.75, 6);
    expect(m1?.windowStart).toBe("2026-04-25T08:00:00.000Z");
    expect(m1?.windowEnd).toBe("2026-04-25T18:00:00.000Z");
    expect(m2?.eventCount).toBe(1);
  });

  it("groups by project and respects includeUnattributed", () => {
    const filtered = service.rollup({ events, groupBy: "project" });
    expect(filtered.map((r) => r.dimension)).toEqual(["p1", "p2"]);

    const withUnattributed = service.rollup({
      events,
      groupBy: "project",
      includeUnattributed: true
    });
    expect(withUnattributed.map((r) => r.dimension).sort()).toEqual([
      "(unattributed)",
      "p1",
      "p2"
    ]);
  });

  it("groups by runtime", () => {
    const result = service.rollup({ events, groupBy: "runtime" });
    expect(result.map((r) => r.dimension)).toEqual(["claude-code-cli", "openai-api"]);
    const cli = result.find((r) => r.dimension === "claude-code-cli");
    const api = result.find((r) => r.dimension === "openai-api");
    expect(cli?.eventCount).toBe(2);
    expect(api?.eventCount).toBe(2);
    // null cost should sum as 0 alongside the 0.5 from e3.
    expect(api?.costUsd).toBeCloseTo(0.5, 6);
  });

  it("groups by provider", () => {
    const result = service.rollup({ events, groupBy: "provider" });
    expect(result.map((r) => r.dimension)).toEqual(["anthropic", "openai"]);
  });

  it("groups by model and skips null model by default", () => {
    const result = service.rollup({ events, groupBy: "model" });
    expect(result.map((r) => r.dimension)).toEqual(["claude-opus-4-7", "gpt-5"]);
    expect(result.find((r) => r.dimension === "claude-opus-4-7")?.eventCount).toBe(2);
  });

  it("groups by day with UTC truncation across timezone-shifted timestamps", () => {
    // 2026-04-25T23:00:00-04:00 == 2026-04-26T03:00:00Z -> bucket "2026-04-26"
    const tzEvents: readonly UsageEvent[] = [
      buildEvent({ id: "tz1", occurredAt: "2026-04-25T23:00:00-04:00", inputTokens: 1 }),
      // 2026-04-26T20:30:00+09:00 == 2026-04-26T11:30:00Z -> bucket "2026-04-26"
      buildEvent({ id: "tz2", occurredAt: "2026-04-26T20:30:00+09:00", inputTokens: 2 }),
      // Pure UTC the next day
      buildEvent({ id: "tz3", occurredAt: "2026-04-27T00:00:00.000Z", inputTokens: 4 })
    ];
    const result = service.rollup({ events: tzEvents, groupBy: "day" });
    expect(result.map((r) => r.dimension)).toEqual(["2026-04-26", "2026-04-27"]);
    const apr26 = result.find((r) => r.dimension === "2026-04-26");
    expect(apr26?.eventCount).toBe(2);
    expect(apr26?.inputTokens).toBe(3);
  });
});

describe("InMemoryUsageRollupService.rollup — window inclusivity", () => {
  const service = new InMemoryUsageRollupService();
  const events: readonly UsageEvent[] = [
    buildEvent({ id: "before", occurredAt: "2026-04-24T23:59:59.999Z", missionId: "m" }),
    buildEvent({ id: "lower-bound", occurredAt: "2026-04-25T00:00:00.000Z", missionId: "m" }),
    buildEvent({ id: "upper-bound", occurredAt: "2026-04-25T23:59:59.999Z", missionId: "m" }),
    buildEvent({ id: "after", occurredAt: "2026-04-26T00:00:00.000Z", missionId: "m" })
  ];

  it("includes events at the lower bound (inclusive)", () => {
    const result = service.rollup({
      events,
      groupBy: "mission",
      window: { start: "2026-04-25T00:00:00.000Z", end: "2026-04-25T12:00:00.000Z" }
    });
    expect(result).toHaveLength(1);
    expect(result[0]?.eventCount).toBe(1);
    expect(result[0]?.windowStart).toBe("2026-04-25T00:00:00.000Z");
  });

  it("includes events at the upper bound (inclusive) and excludes outside", () => {
    const result = service.rollup({
      events,
      groupBy: "mission",
      window: { start: "2026-04-25T00:00:00.000Z", end: "2026-04-25T23:59:59.999Z" }
    });
    expect(result).toHaveLength(1);
    expect(result[0]?.eventCount).toBe(2);
    expect(result[0]?.windowStart).toBe("2026-04-25T00:00:00.000Z");
    expect(result[0]?.windowEnd).toBe("2026-04-25T23:59:59.999Z");
  });
});

describe("InMemoryUsageRollupService.rollupAll", () => {
  it("returns rollups across all six group-by keys concatenated", () => {
    const service = new InMemoryUsageRollupService();
    const events: readonly UsageEvent[] = [
      buildEvent({
        id: "x",
        missionId: "m1",
        projectId: "p1",
        model: "claude-opus-4-7",
        costUsd: 1
      })
    ];
    const result = service.rollupAll(events);
    const keysSeen = new Set<UsageRollupKey>();
    for (const r of result) keysSeen.add(r.groupBy);
    expect(keysSeen).toEqual(
      new Set<UsageRollupKey>(["mission", "project", "runtime", "provider", "model", "day"])
    );
  });
});
