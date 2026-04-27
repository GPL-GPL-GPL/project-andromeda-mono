import { describe, expect, it } from "vitest";

import type { ProjectStar } from "@andromeda/shared/domain/types";
import { findBudget } from "@andromeda/shared/performance";

import { DefaultGalaxyScene } from "@andromeda/renderer/galaxy/scene";
import { measureMs, graceCeiling } from "./measureMs";

/**
 * Phase 7 sub-task 105 — renderer regression slice.
 *
 * The mono build uses `three`'s `WebGLRenderer` (not WebGPU). The perf test
 * never calls `mount()` so `setStars` operates on the in-memory record map
 * and short-circuits its mesh write when the scene is unmounted.
 */

const STAR_COUNT = 50;

function makeStar(id: string, index: number): ProjectStar {
  // Spread along the x axis so positions are deterministic and visually
  // sensible (mirrors the production `toProjectStar` layout that the
  // existing scene.test.ts uses).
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
    position: { x: index * 10, y: 0, z: 0 },
    radius: 4,
    surfaceDensity: 1,
    lodState: "standard",
    overlays: [],
    activeMissionIds: [],
    activeWorkerIds: [],
    collisionZoneIds: [],
    memoryNodeIds: [],
    usageLedgerIds: []
  };
}

function buildStars(prefix: string): readonly ProjectStar[] {
  return Array.from({ length: STAR_COUNT }, (_, i) =>
    makeStar(`${prefix}-${String(i).padStart(3, "0")}`, i)
  );
}

describe("perf: scene setStars diff latency", () => {
  it("setStars(50) median wall time fits within renderer.frameMs", async () => {
    const budget = findBudget("renderer.frameMs");
    expect(budget).toBeDefined();
    if (budget === undefined) {
      throw new Error("missing budget renderer.frameMs");
    }

    const scene = new DefaultGalaxyScene();
    const initial = buildStars("initial");
    const churn = buildStars("churn");

    // Warm: seed the scene once so subsequent samples measure the steady-state
    // diff path (mix of "existing -> updated" + "removed -> retired" + "new -> assigned").
    scene.setStars(initial);

    let toggle = false;
    const result = await measureMs(() => {
      // Alternate between two equal-sized star sets so each iteration hits
      // the full diff path: half the records turn over, half stay.
      toggle = !toggle;
      scene.setStars(toggle ? churn : initial);
    });

    console.log(
      `[perf] scene.setStars(${STAR_COUNT}): median ${result.medianMs.toFixed(3)}ms ` +
        `(min ${result.minMs.toFixed(3)}, max ${result.maxMs.toFixed(3)}, ` +
        `mean ${result.meanMs.toFixed(3)}, target ${budget.targetMs.toFixed(2)}ms)`
    );

    expect(result.medianMs).toBeLessThan(graceCeiling(budget));
  }, 30_000);
});
