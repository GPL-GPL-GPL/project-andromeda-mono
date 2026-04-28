import { describe, expect, it } from "vitest";

import {
  DagCycleError,
  planWaves
} from "../../packages/runtime/src/fleets/dagPlanner";
import type { Lane } from "../../packages/runtime/src/fleets/types";

function makeLane(id: string, hard: readonly string[]): Lane {
  return {
    id,
    title: `Lane ${id}`,
    dependsOn: hard,
    softDeps: [],
    ownedPaths: [`src/${id}/`],
    agentBrief: "stub",
    rawScope: "",
    sourceLine: 1
  };
}

describe("dagPlanner.planWaves", () => {
  it("matches the real visuals spec wave layout: [[0,1,2,3a],[3b]]", () => {
    const lanes: readonly Lane[] = [
      makeLane("0", []),
      makeLane("1", []),
      makeLane("2", []),
      makeLane("3a", []),
      makeLane("3b", ["3a"])
    ];
    const waves = planWaves(lanes);
    expect(waves).toHaveLength(2);
    expect(waves[0]?.laneIds).toEqual(["0", "1", "2", "3a"]);
    expect(waves[1]?.laneIds).toEqual(["3b"]);
  });

  it("groups zero-indegree lanes into the same wave per pass", () => {
    const lanes: readonly Lane[] = [
      makeLane("A", []),
      makeLane("B", ["A"]),
      makeLane("C", ["A"]),
      makeLane("D", ["B", "C"])
    ];
    const waves = planWaves(lanes);
    expect(waves.map((w) => w.laneIds)).toEqual([["A"], ["B", "C"], ["D"]]);
  });

  it("throws DagCycleError on a 2-cycle", () => {
    const lanes: readonly Lane[] = [makeLane("X", ["Y"]), makeLane("Y", ["X"])];
    expect(() => planWaves(lanes)).toThrow(DagCycleError);
  });
});
