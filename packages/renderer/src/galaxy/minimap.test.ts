import { describe, expect, it } from "vitest";

import type { ProjectStar } from "@andromeda/shared/domain/types";

import { DefaultMinimap } from "./minimap";

function makeStar(id: string, x: number, z: number): ProjectStar {
  return {
    catalogEntry: {
      id,
      name: id,
      absolutePath: `/tmp/${id}`,
      stack: { languages: [], frameworks: [], packageManagers: [], runtimes: [] },
      gitState: {
        branch: null,
        remoteUrl: null,
        hasUncommittedChanges: false,
        aheadBy: 0,
        behindBy: 0
      },
      metrics: {
        linesOfCode: 0,
        fileCount: 0,
        lastScannedAt: "1970-01-01T00:00:00.000Z",
        linesByLanguage: {}
      },
      readmeSummary: null,
      devActions: [],
      localUrls: [],
      lifecycle: "selected"
    },
    position: { x, y: 0, z },
    radius: 1,
    surfaceDensity: 0,
    lodState: "standard",
    overlays: [],
    activeMissionIds: [],
    activeWorkerIds: [],
    collisionZoneIds: [],
    memoryNodeIds: [],
    usageLedgerIds: []
  };
}

describe("DefaultMinimap", () => {
  it("projects origin to the panel center", () => {
    const minimap = new DefaultMinimap({ halfWidth: 100, halfDepth: 100 });
    const projected = minimap.projectToPlane({ x: 0, y: 0, z: 0 });
    expect(projected.u).toBeCloseTo(0.5);
    expect(projected.v).toBeCloseTo(0.5);
  });

  it("clamps out-of-bounds positions into [0,1]", () => {
    const minimap = new DefaultMinimap({ halfWidth: 10, halfDepth: 10 });
    const projected = minimap.projectToPlane({ x: 9999, y: 0, z: -9999 });
    expect(projected.u).toBe(1);
    expect(projected.v).toBe(1);
  });

  it("builds a state with one pin per star and respects an explicit focus", () => {
    const minimap = new DefaultMinimap();
    const stars = [makeStar("alpha", 5, 5), makeStar("beta", -5, 0)];

    const state = minimap.buildState(stars, "beta");
    expect(state.pins).toHaveLength(2);
    expect(state.focusedStarId).toBe("beta");
    const beta = state.pins.find((pin) => pin.starId === "beta");
    expect(beta?.isSelected).toBe(true);
    const alpha = state.pins.find((pin) => pin.starId === "alpha");
    expect(alpha?.isSelected).toBe(false);
  });
});
