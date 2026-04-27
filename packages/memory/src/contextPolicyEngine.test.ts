import { describe, expect, it } from "vitest";

import type { ContextPolicy } from "@andromeda/shared/domain/types";
import type { MemoryNode, MemoryNodeKind } from "@andromeda/shared/memory/types";

import {
  DefaultContextPolicyEngine,
  matchesGlob
} from "./contextPolicyEngine";

function node(
  id: string,
  kind: MemoryNodeKind,
  payload: Readonly<Record<string, unknown>> = {}
): MemoryNode {
  return {
    id,
    kind,
    createdAt: "2026-04-26T00:00:00.000Z",
    freshness: "fresh",
    payload,
    embeddingId: null
  };
}

function policy(overrides: Partial<ContextPolicy> = {}): ContextPolicy {
  return {
    id: "policy-test-001",
    compactionTrigger: "token-budget",
    promptTemplateId: "tmpl-001",
    tokenBudget: 2048,
    memoryRetrievalRules: [],
    excludedPaths: [],
    missionOverrideIds: [],
    ...overrides
  };
}

describe("matchesGlob", () => {
  it("matches simple wildcard patterns and double-star prefixes", () => {
    expect(matchesGlob("src/main/index.ts", "src/main/*.ts")).toBe(true);
    expect(matchesGlob("src/main/sub/index.ts", "src/main/*.ts")).toBe(false);
    expect(matchesGlob("src/main/sub/index.ts", "src/**/*.ts")).toBe(true);
    expect(matchesGlob("node_modules/foo/index.js", "node_modules/**")).toBe(true);
    expect(matchesGlob("docs/README.md", "**/README.md")).toBe(true);
  });

  it("normalizes backslash paths to forward slashes for windows compatibility", () => {
    expect(matchesGlob("src\\main\\index.ts", "src/main/*.ts")).toBe(true);
  });
});

describe("DefaultContextPolicyEngine.applyPolicy", () => {
  const engine = new DefaultContextPolicyEngine();

  it("drops nodes whose payload path matches an excluded glob", async () => {
    const candidates: readonly MemoryNode[] = [
      node("n1", "file-touch", { path: "src/main/index.ts" }),
      node("n2", "file-touch", { path: "node_modules/foo/index.js" }),
      node("n3", "event")
    ];
    const result = await engine.applyPolicy({
      policy: policy({ excludedPaths: ["node_modules/**"] }),
      candidateNodes: candidates
    });

    expect(result.kept.map((n) => n.id)).toEqual(["n1", "n3"]);
    expect(result.dropped.map((n) => n.id)).toEqual(["n2"]);
    expect(result.reasons["n2"]).toContain("node_modules/**");
    expect(result.reasons["n1"]).toContain("kept");
  });

  it("honors kind:<kind>:exclude rules", async () => {
    const candidates: readonly MemoryNode[] = [
      node("n1", "file-touch"),
      node("n2", "review"),
      node("n3", "mission")
    ];
    const result = await engine.applyPolicy({
      policy: policy({ memoryRetrievalRules: ["kind:file-touch:exclude"] }),
      candidateNodes: candidates
    });

    expect(result.kept.map((n) => n.id).sort()).toEqual(["n2", "n3"]);
    expect(result.dropped.map((n) => n.id)).toEqual(["n1"]);
    expect(result.reasons["n1"]).toContain("excluded by retrieval rule");
  });

  it("honors kind:<kind>:include rules and drops everything else", async () => {
    const candidates: readonly MemoryNode[] = [
      node("n1", "mission"),
      node("n2", "event"),
      node("n3", "review")
    ];
    const result = await engine.applyPolicy({
      policy: policy({ memoryRetrievalRules: ["kind:mission:include", "kind:review:include"] }),
      candidateNodes: candidates
    });

    expect(result.kept.map((n) => n.id).sort()).toEqual(["n1", "n3"]);
    expect(result.dropped.map((n) => n.id)).toEqual(["n2"]);
    expect(result.reasons["n2"]).toContain("not in include set");
  });

  it("bypasses all filters when missionId matches missionOverrideIds", async () => {
    const candidates: readonly MemoryNode[] = [
      node("n1", "file-touch", { path: "node_modules/foo/index.js" }),
      node("n2", "event"),
      node("n3", "mission")
    ];
    const result = await engine.applyPolicy({
      policy: policy({
        excludedPaths: ["node_modules/**"],
        memoryRetrievalRules: ["kind:event:exclude"],
        missionOverrideIds: ["mission-override-001"]
      }),
      candidateNodes: candidates,
      missionId: "mission-override-001"
    });

    expect(result.kept.map((n) => n.id)).toEqual(["n1", "n2", "n3"]);
    expect(result.dropped).toEqual([]);
    expect(result.reasons["n1"]).toContain("overrides policy");
  });

  it("ignores malformed retrieval rules without throwing", async () => {
    const candidates: readonly MemoryNode[] = [
      node("n1", "file-touch"),
      node("n2", "event")
    ];
    const result = await engine.applyPolicy({
      policy: policy({
        memoryRetrievalRules: [
          "kind:nonsense:exclude", // unknown kind
          "kind::exclude",         // empty kind
          "kind:event",            // missing mode
          "kind:event:weird"       // bad mode
        ]
      }),
      candidateNodes: candidates
    });

    // No valid rules -> nothing dropped on rule grounds.
    expect(result.kept).toHaveLength(2);
    expect(result.dropped).toEqual([]);
  });

  it("records reason entries for both kept and dropped nodes", async () => {
    const candidates: readonly MemoryNode[] = [
      node("n1", "file-touch", { path: "build/output.js" }),
      node("n2", "mission")
    ];
    const result = await engine.applyPolicy({
      policy: policy({ excludedPaths: ["build/**"] }),
      candidateNodes: candidates
    });

    expect(Object.keys(result.reasons).sort()).toEqual(["n1", "n2"]);
    expect(result.reasons["n1"]).toContain("dropped");
    expect(result.reasons["n2"]).toContain("kept");
  });
});
