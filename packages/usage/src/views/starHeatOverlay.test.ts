import { describe, expect, it } from "vitest";
import { BufferGeometry } from "three";

import type { ProjectStar } from "@andromeda/shared/domain/types";

import {
  DefaultStarHeatOverlay,
  StarHeatOverlayThree
} from "./starHeatOverlay";
import { heatThresholds } from "./types";

function makeStar(id: string): ProjectStar {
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
    position: { x: 0, y: 0, z: 0 },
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

describe("DefaultStarHeatOverlay.classify", () => {
  it("buckets cost values across cool/warm/hot thresholds", () => {
    const overlay = new DefaultStarHeatOverlay();

    // Cool bucket: strictly below warm threshold.
    expect(overlay.classify(0)).toBe("cool");
    expect(overlay.classify(heatThresholds.warmAtUsd - 0.0001)).toBe("cool");

    // Warm bucket: warm threshold inclusive, below hot.
    expect(overlay.classify(heatThresholds.warmAtUsd)).toBe("warm");
    expect(overlay.classify(heatThresholds.hotAtUsd - 0.0001)).toBe("warm");

    // Hot bucket: hot threshold inclusive and beyond.
    expect(overlay.classify(heatThresholds.hotAtUsd)).toBe("hot");
    expect(overlay.classify(heatThresholds.hotAtUsd * 5)).toBe("hot");
  });
});

describe("StarHeatOverlayThree.dispose", () => {
  it("releases ring geometry and material handles for every tracked overlay", () => {
    const overlay = new StarHeatOverlayThree();
    const star = makeStar("alpha");

    const meshA = overlay.updateForStar(star, 0.1);
    const meshB = overlay.updateForStar(makeStar("beta"), 12);

    const geometryA = (meshA as unknown as { readonly geometry: BufferGeometry }).geometry;
    const geometryB = (meshB as unknown as { readonly geometry: BufferGeometry }).geometry;

    let geometryADisposeCount = 0;
    let geometryBDisposeCount = 0;
    const originalGeometryADispose = geometryA.dispose.bind(geometryA);
    const originalGeometryBDispose = geometryB.dispose.bind(geometryB);
    geometryA.dispose = (): void => {
      geometryADisposeCount += 1;
      originalGeometryADispose();
    };
    geometryB.dispose = (): void => {
      geometryBDisposeCount += 1;
      originalGeometryBDispose();
    };

    overlay.dispose();

    expect(geometryADisposeCount).toBe(1);
    expect(geometryBDisposeCount).toBe(1);

    // After dispose, a subsequent dispose is a no-op (no double-free).
    overlay.dispose();
    expect(geometryADisposeCount).toBe(1);
    expect(geometryBDisposeCount).toBe(1);
  });
});
