import { describe, expect, it } from "vitest";

import type { MemoryNode } from "@andromeda/shared/memory/types";

import { DefaultFreshnessTracker } from "./freshnessTracker";

function nodeAt(createdAt: string): MemoryNode {
  return {
    id: "n1",
    kind: "event",
    createdAt,
    freshness: "fresh",
    payload: {},
    embeddingId: null
  };
}

const reference = "2026-04-26T12:00:00.000Z";
const refMs = Date.parse(reference);
const HOUR = 1000 * 60 * 60;

function isoFromHoursAgo(hours: number): string {
  return new Date(refMs - hours * HOUR).toISOString();
}

describe("DefaultFreshnessTracker.tag", () => {
  const tracker = new DefaultFreshnessTracker();

  it("classifies nodes under 24h as fresh", () => {
    const node = nodeAt(isoFromHoursAgo(2));
    expect(tracker.tag(node, reference)).toBe("fresh");
  });

  it("classifies nodes between 1d and 7d as warm", () => {
    const node = nodeAt(isoFromHoursAgo(48));
    expect(tracker.tag(node, reference)).toBe("warm");
  });

  it("classifies nodes between 7d and 30d as cool", () => {
    const node = nodeAt(isoFromHoursAgo(24 * 14));
    expect(tracker.tag(node, reference)).toBe("cool");
  });

  it("classifies nodes 30d or older as stale", () => {
    const node = nodeAt(isoFromHoursAgo(24 * 60));
    expect(tracker.tag(node, reference)).toBe("stale");
  });
});
