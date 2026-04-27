import { describe, expect, it } from "vitest";

import { SqliteUsageStore } from "./usageStore";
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

describe("SqliteUsageStore.query", () => {
  it("filters by missionId, projectId, runtime, provider, and model independently", () => {
    const store = new SqliteUsageStore();
    store.addBatch([
      buildEvent({ id: "a", missionId: "m1", projectId: "p1", runtime: "claude-code-cli", provider: "anthropic", model: "claude-opus-4-7" }),
      buildEvent({ id: "b", missionId: "m2", projectId: "p1", runtime: "codex-cli", provider: "openai", model: "gpt-4o" }),
      buildEvent({ id: "c", missionId: "m1", projectId: "p2", runtime: "openai-api", provider: "openai", model: "o1" })
    ]);

    expect(store.query({ missionId: "m1" }).map((e) => e.id)).toEqual(["a", "c"]);
    expect(store.query({ projectId: "p1" }).map((e) => e.id)).toEqual(["a", "b"]);
    expect(store.query({ runtime: "codex-cli" }).map((e) => e.id)).toEqual(["b"]);
    expect(store.query({ provider: "openai" }).map((e) => e.id)).toEqual(["b", "c"]);
    expect(store.query({ model: "claude-opus-4-7" }).map((e) => e.id)).toEqual(["a"]);
  });

  it("filters by inclusive dateRange", () => {
    const store = new SqliteUsageStore();
    store.addBatch([
      buildEvent({ id: "early", occurredAt: "2026-04-20T00:00:00.000Z" }),
      buildEvent({ id: "mid", occurredAt: "2026-04-25T00:00:00.000Z" }),
      buildEvent({ id: "late", occurredAt: "2026-05-01T00:00:00.000Z" })
    ]);

    const result = store.query({
      dateRange: { start: "2026-04-22T00:00:00.000Z", end: "2026-04-30T00:00:00.000Z" }
    });

    expect(result.map((e) => e.id)).toEqual(["mid"]);
  });

  it("composes multiple filters with AND semantics", () => {
    const store = new SqliteUsageStore();
    store.addBatch([
      buildEvent({ id: "x", missionId: "m1", projectId: "p1", model: "claude-opus-4-7" }),
      buildEvent({ id: "y", missionId: "m1", projectId: "p2", model: "claude-opus-4-7" }),
      buildEvent({ id: "z", missionId: "m2", projectId: "p1", model: "claude-opus-4-7" })
    ]);

    const result = store.query({ missionId: "m1", projectId: "p1" });

    expect(result.map((e) => e.id)).toEqual(["x"]);
  });

  it("returns events sorted by occurredAt and is idempotent on re-add", () => {
    const store = new SqliteUsageStore();
    store.add(buildEvent({ id: "later", occurredAt: "2026-04-26T13:00:00.000Z" }));
    store.add(buildEvent({ id: "earlier", occurredAt: "2026-04-26T12:00:00.000Z" }));
    // Re-adding the same id must not duplicate.
    store.add(buildEvent({ id: "earlier", occurredAt: "2026-04-26T12:00:00.000Z" }));

    const result = store.query({});

    expect(result.map((e) => e.id)).toEqual(["earlier", "later"]);
  });
});
