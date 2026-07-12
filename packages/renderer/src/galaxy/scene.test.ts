import { describe, expect, it } from "vitest";

import type { ProjectStar } from "@andromeda/shared/domain/types";

import { DEFAULT_BACKDROP_SETTINGS } from "./backdropSettings";
import { DEFAULT_DECORATION_SETTINGS } from "./decorationSettings";
import { DefaultGalaxyScene } from "./scene";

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

interface ScenePeek {
  readonly starRecords: Map<string, { instanceIndex: number; star: ProjectStar }>;
  readonly retiredInstanceIndices: number[];
  starHighWaterMark: number;
  decorationSettings: typeof DEFAULT_DECORATION_SETTINGS;
  backdropSettings: typeof DEFAULT_BACKDROP_SETTINGS;
  getStarRecordForTarget: (targetStarId: string) => { star: ProjectStar } | undefined;
}

function peek(scene: DefaultGalaxyScene): ScenePeek {
  return scene as unknown as ScenePeek;
}

describe("DefaultGalaxyScene.setStars diffing", () => {
  it("reports safe renderer profiling defaults before mount", () => {
    const scene = new DefaultGalaxyScene();
    scene.setStars([makeStar("alpha", 0, 0), makeStar("beta", 10, 0)]);

    expect(scene.sampleDiagnostics()).toMatchObject({
      framesPerSecond: 0,
      lastFrameMs: 0,
      averageFrameMs: 0,
      frameCount: 0,
      drawCalls: 0,
      triangleCount: 0,
      devicePixelRatio: 1,
      starCount: 2,
      activeShipCount: 0,
      geometryCount: 0,
      textureCount: 0,
      materialCount: 0,
      shaderProgramCount: 0,
      geometryMemoryBytes: 0,
      textureMemoryBytes: 0,
      selectedObjectId: null
    });
  });

  it("assigns stable instance indices to stars across calls", () => {
    const scene = new DefaultGalaxyScene();
    const initial = [makeStar("alpha", 0, 0), makeStar("beta", 10, 0), makeStar("gamma", 20, 0)];

    scene.setStars(initial);
    const internals = peek(scene);

    const alphaIndex = internals.starRecords.get("alpha")?.instanceIndex;
    const betaIndex = internals.starRecords.get("beta")?.instanceIndex;
    const gammaIndex = internals.starRecords.get("gamma")?.instanceIndex;

    expect(alphaIndex).toBeDefined();
    expect(betaIndex).toBeDefined();
    expect(gammaIndex).toBeDefined();

    // Reorder + add a new one. Existing indices must stay put.
    scene.setStars([
      makeStar("gamma", 20, 0),
      makeStar("alpha", 0, 0),
      makeStar("beta", 10, 0),
      makeStar("delta", 30, 0)
    ]);

    expect(internals.starRecords.get("alpha")?.instanceIndex).toBe(alphaIndex);
    expect(internals.starRecords.get("beta")?.instanceIndex).toBe(betaIndex);
    expect(internals.starRecords.get("gamma")?.instanceIndex).toBe(gammaIndex);
    expect(internals.starRecords.get("delta")?.instanceIndex).toBeDefined();
    expect(internals.starRecords.size).toBe(4);
  });

  it("retires removed stars and reuses their slot for new arrivals without disturbing the rest", () => {
    const scene = new DefaultGalaxyScene();
    scene.setStars([makeStar("alpha", 0, 0), makeStar("beta", 10, 0), makeStar("gamma", 20, 0)]);
    const internals = peek(scene);
    const alphaIndex = internals.starRecords.get("alpha")?.instanceIndex;
    const gammaIndex = internals.starRecords.get("gamma")?.instanceIndex;
    const removedIndex = internals.starRecords.get("beta")?.instanceIndex;
    expect(removedIndex).toBeDefined();

    // Remove beta, add delta. delta should reuse beta's freed slot.
    scene.setStars([
      makeStar("alpha", 0, 0),
      makeStar("gamma", 20, 0),
      makeStar("delta", 30, 0)
    ]);

    expect(internals.starRecords.has("beta")).toBe(false);
    expect(internals.starRecords.get("alpha")?.instanceIndex).toBe(alphaIndex);
    expect(internals.starRecords.get("gamma")?.instanceIndex).toBe(gammaIndex);
    expect(internals.starRecords.get("delta")?.instanceIndex).toBe(removedIndex);
  });
});

describe("DefaultGalaxyScene.setDecorationSettings", () => {
  it("stores the provided decoration settings on the instance", () => {
    const scene = new DefaultGalaxyScene();
    const tweaked = {
      ...DEFAULT_DECORATION_SETTINGS,
      homePlanetRadiusMultiplier: 2.25,
      haloShellMultiplier: 3.0,
      shipOrbitBaseMultiplier: 4.0,
      focusTargetRadiusRatio: 0.30
    };

    scene.setDecorationSettings(tweaked);
    const internals = peek(scene);

    expect(internals.decorationSettings.haloShellMultiplier).toBe(3.0);
    expect(internals.decorationSettings.homePlanetRadiusMultiplier).toBe(2.25);
    expect(internals.decorationSettings.shipOrbitBaseMultiplier).toBe(4.0);
    expect(internals.decorationSettings.focusTargetRadiusRatio).toBe(0.30);
  });

  it("applies the home planet multiplier to the synthetic home target radius", () => {
    const scene = new DefaultGalaxyScene();
    const internals = peek(scene);

    scene.setDecorationSettings({
      ...DEFAULT_DECORATION_SETTINGS,
      homePlanetRadiusMultiplier: 2
    });
    const initialHome = internals.getStarRecordForTarget("andromeda-home");

    expect(initialHome?.star.radius).toBe(36);

    scene.setDecorationSettings({
      ...DEFAULT_DECORATION_SETTINGS,
      homePlanetRadiusMultiplier: 3
    });
    const updatedHome = internals.getStarRecordForTarget("andromeda-home");

    expect(updatedHome?.star.radius).toBe(54);
  });

  it("starts with the documented decoration defaults", () => {
    const scene = new DefaultGalaxyScene();
    const internals = peek(scene);
    expect(internals.decorationSettings).toEqual(DEFAULT_DECORATION_SETTINGS);
  });
});

describe("DefaultGalaxyScene.setBackdropSettings", () => {
  it("stores normalized backdrop settings on the instance", () => {
    const scene = new DefaultGalaxyScene();

    scene.setBackdropSettings({
      ...DEFAULT_BACKDROP_SETTINGS,
      starCount: 5000,
      parallaxStrength: 2
    });

    const internals = peek(scene);
    expect(internals.backdropSettings.starCount).toBe(3000);
    expect(internals.backdropSettings.parallaxStrength).toBe(1);
  });

  it("starts with the documented backdrop defaults", () => {
    const scene = new DefaultGalaxyScene();
    const internals = peek(scene);
    expect(internals.backdropSettings).toEqual(DEFAULT_BACKDROP_SETTINGS);
  });
});
