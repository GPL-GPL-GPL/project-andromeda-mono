import { Scene } from "three";
import { describe, expect, it } from "vitest";

import type { ProjectStar } from "@andromeda/shared/domain/types";

import { DefaultGalaxyScene } from "../scene";
import type {
  ActiveAgentShipVisualDescriptor,
  GalaxyVisualObjectDescriptor,
  MissionTrailVisualDescriptor,
  ProjectPlanetVisualDescriptor,
  SelectionHaloVisualDescriptor
} from "./visualObjectDescriptors";

interface VisualRegistryPeek {
  list(): ReadonlyArray<{
    readonly id: string;
    readonly descriptor: GalaxyVisualObjectDescriptor;
  }>;
}

interface SceneRegistryPeek {
  scene: Scene | null;
  readonly visualObjectRegistry: VisualRegistryPeek;
}

function makeStar(
  id: string,
  overrides: {
    readonly lifecycle?: ProjectStar["catalogEntry"]["lifecycle"];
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
      lifecycle: overrides.lifecycle ?? "selected"
    },
    position: overrides.position ?? { x: 0, y: 0, z: 0 },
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

function prepareDescriptorHost(scene: DefaultGalaxyScene): void {
  const internals = scene as unknown as SceneRegistryPeek;
  internals.scene = new Scene();
}

function listDescriptors(scene: DefaultGalaxyScene): readonly GalaxyVisualObjectDescriptor[] {
  const internals = scene as unknown as SceneRegistryPeek;
  return internals.visualObjectRegistry.list().map((handle) => handle.descriptor);
}

function projectPlanetDescriptor(
  scene: DefaultGalaxyScene,
  id: string
): ProjectPlanetVisualDescriptor {
  const descriptor = listDescriptors(scene).find((entry) => entry.id === id);
  if (descriptor === undefined || descriptor.kind !== "project-planet") {
    throw new Error(`Missing project planet descriptor: ${id}`);
  }
  return descriptor;
}

function selectionHaloDescriptors(
  scene: DefaultGalaxyScene
): readonly SelectionHaloVisualDescriptor[] {
  return listDescriptors(scene).filter(
    (descriptor): descriptor is SelectionHaloVisualDescriptor =>
      descriptor.kind === "selection-halo"
  );
}

function activeAgentShipDescriptors(
  scene: DefaultGalaxyScene
): readonly ActiveAgentShipVisualDescriptor[] {
  return listDescriptors(scene).filter(
    (descriptor): descriptor is ActiveAgentShipVisualDescriptor =>
      descriptor.kind === "active-agent-ship"
  );
}

function missionTrailDescriptors(
  scene: DefaultGalaxyScene
): readonly MissionTrailVisualDescriptor[] {
  return listDescriptors(scene).filter(
    (descriptor): descriptor is MissionTrailVisualDescriptor =>
      descriptor.kind === "mission-trail"
  );
}

function expectUniqueDescriptorIds(
  descriptors: readonly GalaxyVisualObjectDescriptor[]
): void {
  const ids = descriptors.map((descriptor) => descriptor.id);
  expect(new Set(ids).size).toBe(ids.length);
}

describe("DefaultGalaxyScene visual object registry lifecycle", () => {
  it("reconciles project planet descriptors when star payloads update", () => {
    const scene = new DefaultGalaxyScene();
    prepareDescriptorHost(scene);

    scene.setStars([makeStar("alpha"), makeStar("beta", { position: { x: 3, y: 0, z: 0 } })]);

    expect(listDescriptors(scene).map((descriptor) => descriptor.id)).toEqual([
      "project-planet:alpha",
      "project-planet:beta"
    ]);

    scene.setStars([
      makeStar("alpha", {
        lifecycle: "dormant",
        position: { x: 9, y: 8, z: 7 },
        radius: 11
      }),
      makeStar("beta", { position: { x: 3, y: 0, z: 0 } }),
      makeStar("gamma", { position: { x: -3, y: 0, z: 0 } })
    ]);

    const descriptors = listDescriptors(scene);
    const alpha = projectPlanetDescriptor(scene, "project-planet:alpha");

    expectUniqueDescriptorIds(descriptors);
    expect(descriptors.map((descriptor) => descriptor.id)).toEqual([
      "project-planet:alpha",
      "project-planet:beta",
      "project-planet:gamma"
    ]);
    expect(alpha.state.position).toEqual({ x: 9, y: 8, z: 7 });
    expect(alpha.state.radius).toBe(11);
    expect(alpha.state.material.baseColorToken).toBe("mechanicalWorlds.dormantProjectShell");
  });

  it("reconciles selection halo descriptors on selection changes", () => {
    const scene = new DefaultGalaxyScene();
    prepareDescriptorHost(scene);
    scene.setStars([makeStar("alpha"), makeStar("beta")]);

    scene.setSelectedStarId("alpha");
    expect(selectionHaloDescriptors(scene).map((descriptor) => descriptor.id)).toEqual([
      "selection-halo:alpha"
    ]);
    expectUniqueDescriptorIds(listDescriptors(scene));

    scene.setSelectedStarId("beta");
    expect(selectionHaloDescriptors(scene).map((descriptor) => descriptor.id)).toEqual([
      "selection-halo:beta"
    ]);
    expectUniqueDescriptorIds(listDescriptors(scene));

    scene.setSelectedStarId("beta");
    expect(selectionHaloDescriptors(scene).map((descriptor) => descriptor.id)).toEqual([
      "selection-halo:beta"
    ]);
    expectUniqueDescriptorIds(listDescriptors(scene));

    scene.setSelectedStarId(null);
    expect(selectionHaloDescriptors(scene)).toEqual([]);
    expectUniqueDescriptorIds(listDescriptors(scene));
  });

  it("reconciles active agent ship and trail descriptors from mission records", () => {
    const scene = new DefaultGalaxyScene();
    prepareDescriptorHost(scene);
    scene.setStars([makeStar("alpha")]);

    scene.setActiveMissions([
      {
        missionId: "mission-1",
        targetStarId: "alpha",
        runtime: "andromeda-agent",
        fleetRunId: "fleet-1"
      }
    ]);

    const ships = activeAgentShipDescriptors(scene);
    const trails = missionTrailDescriptors(scene);

    expect(ships).toHaveLength(1);
    expect(trails).toHaveLength(1);
    expect(ships[0]).toMatchObject({
      id: "active-agent-ship:mission-1",
      state: {
        missionId: "mission-1",
        targetStarId: "alpha",
        runtime: "andromeda-agent",
        fleetRunId: "fleet-1",
        material: {
          baseColorToken: "runtimeIdentity.andromedaAgent",
          opacity: 0.92
        }
      }
    });
    expect(trails[0]).toMatchObject({
      id: "mission-trail:mission-1",
      state: {
        missionId: "mission-1",
        material: {
          baseColorToken: "runtimeIdentity.andromedaAgent",
          opacity: 0.7
        }
      }
    });
    expectUniqueDescriptorIds(listDescriptors(scene));
  });
});
