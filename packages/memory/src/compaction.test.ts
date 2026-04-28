import { describe, expect, it } from "vitest";

import type { ContextPolicy } from "@andromeda/shared/domain/types";

import {
  DefaultCompactor,
  defaultCompactionPromptTemplate,
  estimateTokens,
  renderCompactionPrompt
} from "./compaction";

function policyWithBudget(budget: number, id = "policy-test-001"): ContextPolicy {
  return {
    id,
    compactionTrigger: "token-budget",
    promptTemplateId: defaultCompactionPromptTemplate.id,
    tokenBudget: budget,
    memoryRetrievalRules: [],
    excludedPaths: [],
    missionOverrideIds: []
  };
}

describe("DefaultCompactor.compact", () => {
  it("emits a CompactionSnapshot with the expected local summary shape", async () => {
    const compactor = new DefaultCompactor();
    const context = "alpha bravo charlie ".repeat(50); // 1000 chars => 250 tokens
    const policy = policyWithBudget(2048, "policy-shape-001");

    const snapshot = await compactor.compact({ context, policy });

    expect(snapshot.policyId).toBe("policy-shape-001");
    expect(snapshot.inputNodeIds).toEqual([]);
    expect(snapshot.tokensBefore).toBe(estimateTokens(context));
    expect(snapshot.outputSummary).toContain("local heuristic summary pending SDK-backed compaction");
    expect(snapshot.outputSummary).toContain(`policy ${policy.id}`);
    expect(snapshot.outputSummary).toContain(`${snapshot.tokensBefore} -> targeted ${policy.tokenBudget}`);
    // id and createdAt should be well-formed.
    expect(snapshot.id).toMatch(/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/);
    expect(Number.isFinite(Date.parse(snapshot.createdAt))).toBe(true);
    // Local summary fits in budget here, so tokensAfter should be derived from the summary, not held.
    expect(snapshot.tokensAfter).toBeLessThanOrEqual(policy.tokenBudget);
    expect(snapshot.tokensAfter).toBe(estimateTokens(snapshot.outputSummary));
  });

  it("holds tokensAfter at tokensBefore when the local summary exceeds an extremely small budget", async () => {
    const compactor = new DefaultCompactor();
    // Force a budget so small that the local summary itself overruns it.
    const context = "x".repeat(40); // tokensBefore = 10
    const tinyBudget = 1;
    const policy = policyWithBudget(tinyBudget, "policy-tiny-001");

    const snapshot = await compactor.compact({ context, policy });

    expect(snapshot.tokensBefore).toBe(estimateTokens(context));
    // Local summary > tinyBudget => tokensAfter held at tokensBefore.
    expect(snapshot.tokensAfter).toBe(snapshot.tokensBefore);
    expect(snapshot.outputSummary).toContain("WARN");
  });
});

describe("renderCompactionPrompt", () => {
  it("substitutes all template slots", () => {
    const rendered = renderCompactionPrompt(defaultCompactionPromptTemplate, {
      missionId: "mission-001",
      policyId: "policy-001",
      nodes: "node a\nnode b",
      tokenBudget: 1024
    });

    expect(rendered).toContain("Mission: mission-001");
    expect(rendered).toContain("Policy: policy-001");
    expect(rendered).toContain("node a\nnode b");
    expect(rendered).toContain("under 1024 tokens");
  });
});
