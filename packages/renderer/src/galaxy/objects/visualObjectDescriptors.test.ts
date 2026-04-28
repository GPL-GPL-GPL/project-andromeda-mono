import { describe, expect, it } from "vitest";

import { getColorDesignToken } from "@andromeda/shared/design/tokens";
import type { ProjectStar } from "@andromeda/shared/domain/types";

import {
  assertTokenMaterialReference,
  buildActiveAgentShipDescriptor,
  buildHomeAnchorDescriptor,
  buildMissionTrailDescriptor,
  buildProjectPlanetDescriptor,
  buildSelectionHaloDescriptor,
  buildSkyboxDescriptor,
  runtimeIdentityTokenPath
} from "./visualObjectDescriptors";

function star(
  lifecycle: ProjectStar["catalogEntry"]["lifecycle"],
  overrides: {
    readonly id?: string;
    readonly position?: ProjectStar["position"];
    readonly radius?: number;
  } = {}
): ProjectStar {
  return {
    catalogEntry: {
      id: overrides.id ?? `project-${lifecycle}`,
      name: "Project",
      absolutePath: "C:/tmp/project",
      stack: {
        languages: ["TypeScript"],
        frameworks: [],
        packageManagers: ["npm"],
        runtimes: ["node"]
      },
      gitState: {
        branch: "main",
        remoteUrl: null,
        hasUncommittedChanges: false,
        aheadBy: 0,
        behindBy: 0
      },
      metrics: {
        linesOfCode: 1,
        fileCount: 1,
        lastScannedAt: new Date(0).toISOString(),
        linesByLanguage: {}
      },
      readmeSummary: null,
      devActions: [],
      localUrls: [],
      lifecycle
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

describe("visual object descriptors", () => {
  it("builds active agent and trail descriptors from runtime identity tokens", () => {
    const ship = buildActiveAgentShipDescriptor({
      missionId: "mission-1",
      targetStarId: "star-1",
      runtime: "andromeda-agent",
      fleetRunId: "fleet-1"
    });
    const trail = buildMissionTrailDescriptor({
      missionId: "mission-1",
      runtime: "andromeda-agent"
    });

    expect(ship).toMatchObject({
      id: "active-agent-ship:mission-1",
      kind: "active-agent-ship",
      state: {
        missionId: "mission-1",
        targetStarId: "star-1",
        fleetRunId: "fleet-1",
        material: {
          baseColorToken: "runtimeIdentity.andromedaAgent",
          opacity: 0.92
        }
      }
    });
    expect(trail.state.material.baseColorToken).toBe(runtimeIdentityTokenPath("andromeda-agent"));
    expect(getColorDesignToken(ship.state.material.baseColorToken).kind).toBe("color");
    assertTokenMaterialReference(trail.state.material);
  });

  it("preserves the home target sentinel for active agent descriptors", () => {
    const ship = buildActiveAgentShipDescriptor({
      missionId: "mission-home",
      targetStarId: "andromeda-home",
      runtime: "andromeda-agent"
    });

    expect(ship.id).toBe("active-agent-ship:mission-home");
    expect(ship.state.targetStarId).toBe("andromeda-home");
    expect(ship.state.material.baseColorToken).toBe("runtimeIdentity.andromedaAgent");
  });

  it("builds token-only descriptors for planets, home, halo, and skybox", () => {
    const selectedPlanet = buildProjectPlanetDescriptor(star("selected"));
    const dormantPlanet = buildProjectPlanetDescriptor(star("dormant"));
    const home = buildHomeAnchorDescriptor();
    const descriptors = [
      selectedPlanet,
      dormantPlanet,
      home,
      buildSelectionHaloDescriptor("star-1"),
      buildSkyboxDescriptor()
    ];

    expect(descriptors.map((descriptor) => descriptor.kind)).toEqual([
      "project-planet",
      "project-planet",
      "home-anchor",
      "selection-halo",
      "skybox"
    ]);
    expect(selectedPlanet.state.material.baseColorToken).toBe(
      "mechanicalWorlds.selectedProjectCore"
    );
    expect(dormantPlanet.state.material.baseColorToken).toBe(
      "mechanicalWorlds.dormantProjectShell"
    );
    expect(home.state.coreMaterial.baseColorToken).toBe("galaxyRealms.agentHomeCore");
  });

  it("keeps project planet identity stable while reflecting star updates", () => {
    const initial = buildProjectPlanetDescriptor(star("selected", { id: "project-alpha" }));
    const updated = buildProjectPlanetDescriptor(
      star("dormant", {
        id: "project-alpha",
        position: { x: 9, y: 8, z: 7 },
        radius: 11
      })
    );

    expect(updated.id).toBe(initial.id);
    expect(updated.kind).toBe("project-planet");
    expect(updated.state.projectId).toBe("project-alpha");
    expect(updated.state.position).toEqual({ x: 9, y: 8, z: 7 });
    expect(updated.state.radius).toBe(11);
    expect(updated.state.material.baseColorToken).toBe("mechanicalWorlds.dormantProjectShell");
  });

  it("builds star-scoped selection halo descriptors from token materials", () => {
    const alpha = buildSelectionHaloDescriptor("alpha");
    const beta = buildSelectionHaloDescriptor("beta");

    expect(alpha).toMatchObject({
      id: "selection-halo:alpha",
      kind: "selection-halo",
      state: {
        starId: "alpha",
        shellMaterial: {
          baseColorToken: "mechanicalWorlds.selectedProjectAtmosphere",
          opacity: 0.32
        },
        ringMaterial: {
          baseColorToken: "missionRoutes.activePath",
          opacity: 0.55
        }
      }
    });
    expect(beta.id).toBe("selection-halo:beta");
    assertTokenMaterialReference(alpha.state.shellMaterial);
    assertTokenMaterialReference(alpha.state.ringMaterial);
  });
});
