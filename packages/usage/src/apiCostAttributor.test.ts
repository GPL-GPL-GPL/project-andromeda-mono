import { describe, expect, it } from "vitest";

import { DefaultApiCostAttributor, defaultModelPricing } from "./apiCostAttributor";
import type { UsageEvent } from "./types";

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

describe("DefaultApiCostAttributor.attribute", () => {
  it("prices a Claude Opus message across all four token axes", () => {
    const pricing = defaultModelPricing["claude-opus-4-7"];
    if (pricing === undefined) throw new Error("missing fixture pricing");

    const attributor = new DefaultApiCostAttributor();
    const event = buildEvent({
      id: "opus-1",
      model: "claude-opus-4-7",
      inputTokens: 1_000_000,
      outputTokens: 1_000_000,
      cacheReadTokens: 1_000_000,
      cacheWriteTokens: 1_000_000
    });

    const attributed = attributor.attribute(event);

    const expected =
      pricing.inputPerMillion +
      pricing.outputPerMillion +
      pricing.cacheReadPerMillion +
      pricing.cacheWritePerMillion;
    expect(attributed.costUsd).toBeCloseTo(expected, 6);
    // Original fields preserved.
    expect(attributed.id).toBe("opus-1");
    expect(attributed.model).toBe("claude-opus-4-7");
  });

  it("prices reasoning_output tokens at the output rate (OpenAI o1)", () => {
    const pricing = defaultModelPricing["o1"];
    if (pricing === undefined) throw new Error("missing fixture pricing");

    const attributor = new DefaultApiCostAttributor();
    const event = buildEvent({
      id: "o1-1",
      provider: "openai",
      runtime: "openai-api",
      model: "o1",
      inputTokens: 500_000,
      outputTokens: 0,
      reasoningTokens: 500_000
    });

    const attributed = attributor.attribute(event);

    const expected = (500_000 * pricing.inputPerMillion + 500_000 * pricing.outputPerMillion) / 1_000_000;
    expect(attributed.costUsd).toBeCloseTo(expected, 6);
  });

  it("returns null cost for unknown models and for events with no model", () => {
    const attributor = new DefaultApiCostAttributor();

    const unknown = attributor.attribute(
      buildEvent({ id: "u1", model: "nonexistent-model", inputTokens: 100, outputTokens: 100 })
    );
    expect(unknown.costUsd).toBeNull();

    const noModel = attributor.attribute(
      buildEvent({ id: "u2", model: null, inputTokens: 100, outputTokens: 100 })
    );
    expect(noModel.costUsd).toBeNull();
  });
});
