import { Scene } from "three";
import { describe, expect, it } from "vitest";

import type { ProjectStar } from "@andromeda/shared/domain/types";

import { DEFAULT_DECORATION_SETTINGS } from "../decorationSettings";
import { DefaultGalaxyObjectRegistry } from "./objectRegistry";
import {
  SelectionHaloObjectFactory,
  isSelectionHaloObjectHandle
} from "./selectionHaloObjectFactory";
import { buildSelectionHaloDescriptor } from "./visualObjectDescriptors";

function makeStar(
  id: string,
  overrides: {
    readonly position?: ProjectStar["position"];
    readonly radius?: number;
  } = {}
): ProjectStar {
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
    position: overrides.position ?? { x: 1, y: 2, z: 3 },
    radius: overrides.radius ?? 4,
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

describe("SelectionHaloObjectFactory", () => {
  it("creates, updates, and disposes halo scene objects through the registry", () => {
    const scene = new Scene();
    const stars = new Map<string, ProjectStar>([["alpha", makeStar("alpha")]]);
    let decorationSettings = DEFAULT_DECORATION_SETTINGS;
    const registry = new DefaultGalaxyObjectRegistry(
      new SelectionHaloObjectFactory({
        getScene: () => scene,
        getStar: (starId) => stars.get(starId),
        getDecorationSettings: () => decorationSettings
      })
    );

    const [created] = registry.reconcile([buildSelectionHaloDescriptor("alpha")]);
    if (!isSelectionHaloObjectHandle(created)) {
      throw new Error("Expected a selection halo handle.");
    }

    expect(scene.children).toEqual([created.shellMesh, created.ringMesh]);
    expect(created.shellMesh.position.toArray()).toEqual([1, 2, 3]);
    expect(created.shellMesh.scale.x).toBe(
      makeStar("alpha").radius * DEFAULT_DECORATION_SETTINGS.haloShellMultiplier
    );

    stars.set("alpha", makeStar("alpha", { position: { x: 8, y: 9, z: 10 }, radius: 7 }));
    decorationSettings = {
      ...DEFAULT_DECORATION_SETTINGS,
      haloShellMultiplier: 3,
      haloRingInnerMultiplier: 3.4,
      haloRingOuterMultiplier: 3.9
    };

    const [updated] = registry.reconcile([buildSelectionHaloDescriptor("alpha")]);
    if (!isSelectionHaloObjectHandle(updated)) {
      throw new Error("Expected an updated selection halo handle.");
    }

    expect(updated.shellMesh).toBe(created.shellMesh);
    expect(updated.ringMesh).toBe(created.ringMesh);
    expect(updated.shellMesh.position.toArray()).toEqual([8, 9, 10]);
    expect(updated.ringMesh.position.toArray()).toEqual([8, 9, 10]);
    expect(updated.shellMesh.scale.x).toBe(21);
    expect(updated.ringInnerRadius).toBeCloseTo(23.8);
    expect(updated.ringOuterRadius).toBeCloseTo(27.3);

    registry.disposeAll();
    expect(scene.children).toEqual([]);
    expect(registry.list()).toEqual([]);
  });
});
