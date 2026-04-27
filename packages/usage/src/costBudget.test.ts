import { describe, expect, it } from "vitest";

import {
  DefaultCostBudgetService,
  type Budget,
  type UsageBudgetEvent
} from "./costBudget";
import type { UsageRollup } from "./types";

function buildRollup(overrides: Partial<UsageRollup> = {}): UsageRollup {
  return {
    groupBy: "mission",
    dimension: "m1",
    inputTokens: 0,
    outputTokens: 0,
    cacheReadTokens: 0,
    cacheWriteTokens: 0,
    costUsd: 0,
    eventCount: 0,
    windowStart: "2026-04-26T00:00:00.000Z",
    windowEnd: "2026-04-26T23:59:59.999Z",
    ...overrides
  };
}

const fixedBudget: Budget = {
  id: "b1",
  scope: { kind: "mission", dimension: "m1" },
  thresholdUsd: 100,
  window: { start: "2026-04-26T00:00:00.000Z", end: "2026-04-26T23:59:59.999Z" }
};

function buildService(): DefaultCostBudgetService {
  let counter = 0;
  return new DefaultCostBudgetService(
    () => "2026-04-26T12:00:00.000Z",
    () => `evt-${++counter}`
  );
}

describe("DefaultCostBudgetService.evaluate — status thresholds", () => {
  it("returns ok below 80% of threshold", () => {
    const service = buildService();
    const event = service.evaluate(fixedBudget, buildRollup({ costUsd: 79.999 }));
    expect(event.status).toBe("ok");
    expect(event.spentUsd).toBeCloseTo(79.999, 6);
    expect(event.thresholdUsd).toBe(100);
    expect(event.budgetId).toBe("b1");
    expect(event.observedAt).toBe("2026-04-26T12:00:00.000Z");
  });

  it("returns warning between 80% (inclusive) and 100% (exclusive)", () => {
    const service = buildService();
    const at80: UsageBudgetEvent = service.evaluate(fixedBudget, buildRollup({ costUsd: 80 }));
    expect(at80.status).toBe("warning");

    const at99: UsageBudgetEvent = service.evaluate(fixedBudget, buildRollup({ costUsd: 99.99 }));
    expect(at99.status).toBe("warning");
  });

  it("returns exceeded at or above 100% of threshold", () => {
    const service = buildService();
    const exact: UsageBudgetEvent = service.evaluate(fixedBudget, buildRollup({ costUsd: 100 }));
    expect(exact.status).toBe("exceeded");

    const over: UsageBudgetEvent = service.evaluate(fixedBudget, buildRollup({ costUsd: 250 }));
    expect(over.status).toBe("exceeded");
    expect(over.spentUsd).toBe(250);
  });
});

describe("DefaultCostBudgetService.evaluateAll", () => {
  it("matches each budget against the rollup with the same scope and emits one event each", () => {
    const service = buildService();
    const budgets: readonly Budget[] = [
      fixedBudget,
      {
        id: "b2",
        scope: { kind: "project", dimension: "p1" },
        thresholdUsd: 50,
        window: { start: "2026-04-26T00:00:00.000Z", end: "2026-04-26T23:59:59.999Z" }
      }
    ];
    const rollups: readonly UsageRollup[] = [
      buildRollup({ groupBy: "mission", dimension: "m1", costUsd: 10 }),
      buildRollup({ groupBy: "project", dimension: "p1", costUsd: 60 }),
      buildRollup({ groupBy: "project", dimension: "p2", costUsd: 999 }) // unrelated
    ];
    const events = service.evaluateAll({ budgets, rollups });
    expect(events).toHaveLength(2);
    expect(events[0]?.status).toBe("ok");
    expect(events[1]?.status).toBe("exceeded");
    expect(events[1]?.spentUsd).toBe(60);
  });

  it("emits a zero-spend ok event when no rollup matches the budget scope", () => {
    const service = buildService();
    const events = service.evaluateAll({ budgets: [fixedBudget], rollups: [] });
    expect(events).toHaveLength(1);
    expect(events[0]?.status).toBe("ok");
    expect(events[0]?.spentUsd).toBe(0);
  });
});
