import { describe, expect, it } from "vitest";

import type { ProjectStar } from "@andromeda/shared/domain/types";

import {
  DefaultLevelOfDetailController,
  defaultInstanceBudget,
  type InstanceBudget
} from "./lod";

function makeStar(id: string, lifecycle: ProjectStar["catalogEntry"]["lifecycle"]): ProjectStar {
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
      lifecycle
    },
    position: { x: 0, y: 0, z: 0 },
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

describe("DefaultLevelOfDetailController", () => {
  it("uses distance/coverage to pick a tier", () => {
    const controller = new DefaultLevelOfDetailController();
    const star = makeStar("alpha", "selected");

    const inspection = controller.classify({ star, cameraDistance: 30, viewportCoverage: 0.5 });
    expect(inspection.tier).toBe("inspection");

    const distant = controller.classify({ star, cameraDistance: 800, viewportCoverage: 0.001 });
    expect(distant.tier).toBe("distant");

    const catalog = controller.classify({ star, cameraDistance: 5000, viewportCoverage: 0 });
    expect(catalog.tier).toBe("catalog-only");
  });

  it("forces dormant projects to catalog-only regardless of distance", () => {
    const controller = new DefaultLevelOfDetailController();
    const star = makeStar("dormant-1", "dormant");
    const result = controller.classify({ star, cameraDistance: 1, viewportCoverage: 1 });
    expect(result.tier).toBe("catalog-only");
    expect(result.recommendedInstanceCount).toBe(0);
  });

  it("clamps recommended instances to the per-tier budget", () => {
    const controller = new DefaultLevelOfDetailController();
    const tightBudget: InstanceBudget = {
      ...defaultInstanceBudget,
      maxInstances: {
        "catalog-only": 0,
        distant: 4,
        standard: 16,
        inspection: 8
      }
    };

    const classifications = [
      { starId: "a", tier: "inspection" as const, recommendedInstanceCount: 128 },
      { starId: "b", tier: "inspection" as const, recommendedInstanceCount: 128 },
      { starId: "c", tier: "standard" as const, recommendedInstanceCount: 32 }
    ];

    const enforced = controller.enforceBudget(classifications, tightBudget);
    const totalInspection = enforced
      .filter((entry) => entry.tier === "inspection")
      .reduce((sum, entry) => sum + entry.recommendedInstanceCount, 0);
    expect(totalInspection).toBeLessThanOrEqual(tightBudget.maxInstances.inspection);

    const totalStandard = enforced
      .filter((entry) => entry.tier === "standard")
      .reduce((sum, entry) => sum + entry.recommendedInstanceCount, 0);
    expect(totalStandard).toBeLessThanOrEqual(tightBudget.maxInstances.standard);
  });
});
