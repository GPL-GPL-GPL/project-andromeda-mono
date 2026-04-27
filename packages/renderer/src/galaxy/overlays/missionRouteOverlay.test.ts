import { Color, Group, Mesh, type Material } from "three";
import { describe, expect, it } from "vitest";

import { readDesignTokenValue } from "@andromeda/shared/design/tokens";

import {
  DefaultCollisionOverlayRenderer,
  DefaultMemoryOverlayRenderer,
  DefaultMissionRouteOverlayRenderer,
  DefaultReviewOverlayRenderer,
  DefaultUsageOverlayRenderer,
  DefaultWorkerOverlayRenderer,
  type CollisionOverlayPayload,
  type MemoryOverlayPayload,
  type MissionOverlayPayload,
  type ReviewOverlayPayload,
  type UsageOverlayPayload,
  type WorkerOverlayPayload
} from "./missionRouteOverlay";

interface MaterialWithColor {
  readonly color: Color;
}

function expectMaterialColorMatchesToken(material: Material | undefined, tokenPath: string): void {
  expect(material).toBeDefined();
  if (material === undefined) {
    return;
  }
  const expected = new Color(readDesignTokenValue(tokenPath));
  const actual = (material as unknown as MaterialWithColor).color;
  expect(actual.getHexString()).toBe(expected.getHexString());
}

function firstMeshMaterial(group: Group): Material | undefined {
  for (const child of group.children) {
    if (child instanceof Mesh) {
      return child.material as Material;
    }
    if (child instanceof Group) {
      const nested = firstMeshMaterial(child);
      if (nested !== undefined) {
        return nested;
      }
    }
  }
  return undefined;
}

describe("DefaultMissionRouteOverlayRenderer", () => {
  it("renders an active path with the activePath token color", () => {
    const renderer = new DefaultMissionRouteOverlayRenderer();
    const payload: MissionOverlayPayload = {
      overlay: { id: "mission-1", kind: "mission", severity: "info" },
      originPosition: { x: 0, y: 0, z: 0 },
      destinationPosition: { x: 50, y: 0, z: 0 },
      routeColorTokenPath: "missionRoutes.activePath",
      routeStatus: "active"
    };
    renderer.render(payload);
    const overlayGroup = renderer.getGroup().children[0] as Group | undefined;
    expect(overlayGroup).toBeDefined();
    if (overlayGroup === undefined) {
      return;
    }
    expectMaterialColorMatchesToken(firstMeshMaterial(overlayGroup), "missionRoutes.activePath");
    renderer.dispose();
  });

  it("renders a planning path with the planningPath token color", () => {
    const renderer = new DefaultMissionRouteOverlayRenderer();
    const payload: MissionOverlayPayload = {
      overlay: { id: "mission-2", kind: "mission", severity: "info" },
      originPosition: { x: 0, y: 0, z: 0 },
      destinationPosition: { x: -25, y: 0, z: 25 },
      routeColorTokenPath: "missionRoutes.planningPath",
      routeStatus: "planning"
    };
    renderer.render(payload);
    const overlayGroup = renderer.getGroup().children[0] as Group | undefined;
    expect(overlayGroup).toBeDefined();
    if (overlayGroup === undefined) {
      return;
    }
    expectMaterialColorMatchesToken(firstMeshMaterial(overlayGroup), "missionRoutes.planningPath");
    renderer.dispose();
  });
});

describe("DefaultWorkerOverlayRenderer", () => {
  it("uses the codex worker token when runtime token path matches codexWorker", () => {
    const renderer = new DefaultWorkerOverlayRenderer();
    const payload: WorkerOverlayPayload = {
      overlay: { id: "worker-codex", kind: "worker", severity: "info" },
      anchorPosition: { x: 1, y: 0, z: 1 },
      runtimeColorTokenPath: "runtimeIdentity.codexWorker",
      runtime: "codex-cli",
      status: "running"
    };
    renderer.render(payload);
    const mesh = renderer.getGroup().children[0];
    expect(mesh).toBeInstanceOf(Mesh);
    expectMaterialColorMatchesToken((mesh as Mesh).material as Material, "runtimeIdentity.codexWorker");
    // Cone geometry is selected for "running".
    expect((mesh as Mesh).geometry.type).toBe("ConeGeometry");
    renderer.dispose();
  });

  it("renders an idle Claude worker with the claudeWorker token color and a sphere glyph", () => {
    const renderer = new DefaultWorkerOverlayRenderer();
    const payload: WorkerOverlayPayload = {
      overlay: { id: "worker-claude", kind: "worker", severity: "info" },
      anchorPosition: { x: 0, y: 0, z: 0 },
      runtimeColorTokenPath: "runtimeIdentity.claudeWorker",
      runtime: "claude-code-cli",
      status: "idle"
    };
    renderer.render(payload);
    const mesh = renderer.getGroup().children[0];
    expect(mesh).toBeInstanceOf(Mesh);
    expectMaterialColorMatchesToken(
      (mesh as Mesh).material as Material,
      "runtimeIdentity.claudeWorker"
    );
    expect((mesh as Mesh).geometry.type).toBe("SphereGeometry");
    renderer.dispose();
  });
});

describe("DefaultCollisionOverlayRenderer", () => {
  it("uses the safetyStates.denied token for the collision sphere color", () => {
    const renderer = new DefaultCollisionOverlayRenderer();
    const payload: CollisionOverlayPayload = {
      overlay: { id: "collision-1", kind: "collision", severity: "blocked" },
      anchorPosition: { x: 0, y: 0, z: 0 },
      deniedColorTokenPath: "safetyStates.denied",
      severityScale: 1
    };
    renderer.render(payload);
    const mesh = renderer.getGroup().children[0];
    expect(mesh).toBeInstanceOf(Mesh);
    expectMaterialColorMatchesToken((mesh as Mesh).material as Material, "safetyStates.denied");
    renderer.dispose();
  });

  it("scales the collision sphere with severity", () => {
    const renderer = new DefaultCollisionOverlayRenderer();
    const lowSeverity: CollisionOverlayPayload = {
      overlay: { id: "collision-low", kind: "collision", severity: "info" },
      anchorPosition: { x: 0, y: 0, z: 0 },
      deniedColorTokenPath: "safetyStates.denied",
      severityScale: 0.5
    };
    const highSeverity: CollisionOverlayPayload = {
      overlay: { id: "collision-high", kind: "collision", severity: "blocked" },
      anchorPosition: { x: 0, y: 0, z: 0 },
      deniedColorTokenPath: "safetyStates.denied",
      severityScale: 2.5
    };
    renderer.render(lowSeverity);
    renderer.render(highSeverity);
    const meshes = renderer.getGroup().children.filter((child) => child instanceof Mesh) as Mesh[];
    expect(meshes).toHaveLength(2);
    const params = meshes.map((m) => (m.geometry as unknown as { parameters?: { radius?: number } }).parameters?.radius ?? 0);
    expect(params[1] !== undefined && params[0] !== undefined ? params[1] > params[0] : false).toBe(true);
    renderer.dispose();
  });
});

describe("DefaultMemoryOverlayRenderer", () => {
  it("uses memoryGraphMist token for the dust ring color", () => {
    const renderer = new DefaultMemoryOverlayRenderer();
    const payload: MemoryOverlayPayload = {
      overlay: { id: "memory-1", kind: "memory", severity: "info" },
      anchorPosition: { x: 0, y: 0, z: 0 },
      mistColorTokenPath: "galaxyRealms.memoryGraphMist",
      memoryNodeCount: 12
    };
    renderer.render(payload);
    const points = renderer.getGroup().children[0];
    expect(points).toBeDefined();
    if (points === undefined) {
      return;
    }
    const material = (points as unknown as { material: Material }).material;
    expectMaterialColorMatchesToken(material, "galaxyRealms.memoryGraphMist");
    renderer.dispose();
  });

  it("emits more particles when memoryNodeCount is large", () => {
    const renderer = new DefaultMemoryOverlayRenderer();
    const small: MemoryOverlayPayload = {
      overlay: { id: "memory-small", kind: "memory", severity: "info" },
      anchorPosition: { x: 0, y: 0, z: 0 },
      mistColorTokenPath: "galaxyRealms.memoryGraphMist",
      memoryNodeCount: 0
    };
    const big: MemoryOverlayPayload = {
      overlay: { id: "memory-big", kind: "memory", severity: "info" },
      anchorPosition: { x: 0, y: 0, z: 0 },
      mistColorTokenPath: "galaxyRealms.memoryGraphMist",
      memoryNodeCount: 200
    };
    renderer.render(small);
    renderer.render(big);
    const allPoints = renderer.getGroup().children.filter(
      (c) => (c as unknown as { isPoints?: boolean }).isPoints === true
    );
    expect(allPoints).toHaveLength(2);
    const counts = allPoints.map(
      (p) =>
        (p as unknown as { geometry: { attributes: { position: { count: number } } } }).geometry
          .attributes.position.count
    );
    const first = counts[0];
    const second = counts[1];
    expect(first !== undefined && second !== undefined ? second > first : false).toBe(true);
    renderer.dispose();
  });
});

describe("DefaultUsageOverlayRenderer", () => {
  it("uses the hot token color when heatLevel is hot", () => {
    const renderer = new DefaultUsageOverlayRenderer();
    const payload: UsageOverlayPayload = {
      overlay: { id: "usage-hot", kind: "usage", severity: "attention" },
      anchorPosition: { x: 0, y: 0, z: 0 },
      heatColorTokenPath: "usageHeat.hotTrace",
      heatLevel: "hot"
    };
    renderer.render(payload);
    const mesh = renderer.getGroup().children[0];
    expect(mesh).toBeInstanceOf(Mesh);
    expectMaterialColorMatchesToken((mesh as Mesh).material as Material, "usageHeat.hotTrace");
    renderer.dispose();
  });

  it("uses the cool token color when heatLevel is cool", () => {
    const renderer = new DefaultUsageOverlayRenderer();
    const payload: UsageOverlayPayload = {
      overlay: { id: "usage-cool", kind: "usage", severity: "info" },
      anchorPosition: { x: 0, y: 0, z: 0 },
      heatColorTokenPath: "usageHeat.coolTrace",
      heatLevel: "cool"
    };
    renderer.render(payload);
    const mesh = renderer.getGroup().children[0];
    expect(mesh).toBeInstanceOf(Mesh);
    expectMaterialColorMatchesToken((mesh as Mesh).material as Material, "usageHeat.coolTrace");
    renderer.dispose();
  });
});

describe("DefaultReviewOverlayRenderer", () => {
  it("uses reviewStates.ready token color for ready state", () => {
    const renderer = new DefaultReviewOverlayRenderer();
    const payload: ReviewOverlayPayload = {
      overlay: { id: "review-1", kind: "review", severity: "info" },
      anchorPosition: { x: 0, y: 0, z: 0 },
      reviewColorTokenPath: "reviewStates.ready",
      reviewState: "ready"
    };
    renderer.render(payload);
    const overlayGroup = renderer.getGroup().children[0] as Group | undefined;
    expect(overlayGroup).toBeDefined();
    if (overlayGroup === undefined) {
      return;
    }
    expectMaterialColorMatchesToken(firstMeshMaterial(overlayGroup), "reviewStates.ready");
    renderer.dispose();
  });

  it("uses reviewStates.blocked token color for blocked state", () => {
    const renderer = new DefaultReviewOverlayRenderer();
    const payload: ReviewOverlayPayload = {
      overlay: { id: "review-2", kind: "review", severity: "blocked" },
      anchorPosition: { x: 0, y: 0, z: 0 },
      reviewColorTokenPath: "reviewStates.blocked",
      reviewState: "blocked"
    };
    renderer.render(payload);
    const overlayGroup = renderer.getGroup().children[0] as Group | undefined;
    expect(overlayGroup).toBeDefined();
    if (overlayGroup === undefined) {
      return;
    }
    expectMaterialColorMatchesToken(firstMeshMaterial(overlayGroup), "reviewStates.blocked");
    renderer.dispose();
  });
});

describe("Overlay renderer dispose lifecycle", () => {
  it("clears all entries on dispose", () => {
    const renderer = new DefaultMemoryOverlayRenderer();
    const payload: MemoryOverlayPayload = {
      overlay: { id: "memory-disp", kind: "memory", severity: "info" },
      anchorPosition: { x: 0, y: 0, z: 0 },
      mistColorTokenPath: "galaxyRealms.memoryGraphMist",
      memoryNodeCount: 8
    };
    renderer.render(payload);
    expect(renderer.getGroup().children.length).toBe(1);
    renderer.dispose();
    expect(renderer.getGroup().children.length).toBe(0);
  });
});

describe("overlays barrel exports", () => {
  it("does not re-export the deleted *NotImplemented overlay shells", async () => {
    // Round 5 Track J deleted these legacy shells once Default* implementations
    // landed; guard against accidental reintroduction via re-export.
    const overlaysBarrel = await import("./index");
    const exported = Object.keys(overlaysBarrel);
    expect(exported).not.toContain("MissionRouteOverlayRendererNotImplemented");
    expect(exported).not.toContain("WorkerOverlayRendererNotImplemented");
    expect(exported).not.toContain("CollisionOverlayRendererNotImplemented");
    expect(exported).not.toContain("MemoryOverlayRendererNotImplemented");
    expect(exported).not.toContain("UsageOverlayRendererNotImplemented");
    expect(exported).not.toContain("ReviewOverlayRendererNotImplemented");
  });
});
