import { Group } from "three";
import { describe, expect, it } from "vitest";

import type { ProjectStar } from "@andromeda/shared/domain/types";

import { DefaultAgentHomeRealm } from "./agentHomeRealm";
import * as realmsBarrel from "./index";
import { DefaultProjectStarRealm } from "./projectStarRealm";

interface DisposeCounter {
  geometries: number;
  materials: number;
}

function instrumentDisposeCounter(counter: DisposeCounter): void {
  counter.geometries = 0;
  counter.materials = 0;
}

function trackDisposeCalls<T extends { dispose: () => void }>(
  collected: T[],
  counter: { count: number }
): void {
  for (const item of collected) {
    const original = item.dispose.bind(item) as () => void;
    item.dispose = (): void => {
      counter.count += 1;
      original();
    };
  }
}

function makeStar(id: string, density: number): ProjectStar {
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
    surfaceDensity: density,
    lodState: "standard",
    overlays: [],
    activeMissionIds: [],
    activeWorkerIds: [],
    collisionZoneIds: [],
    memoryNodeIds: [],
    usageLedgerIds: []
  };
}

describe("DefaultAgentHomeRealm.dispose", () => {
  it("disposes every geometry and material exactly once", () => {
    const realm = new DefaultAgentHomeRealm();
    const internals = realm as unknown as {
      coreGeometry: { dispose: () => void };
      haloGeometry: { dispose: () => void };
      distantHaloGeometry: { dispose: () => void };
      mistGeometry: { dispose: () => void };
      coreMaterial: { dispose: () => void };
      haloMaterial: { dispose: () => void };
      mistMaterial: { dispose: () => void };
    };

    const geometryCounter = { count: 0 };
    const materialCounter = { count: 0 };

    trackDisposeCalls(
      [
        internals.coreGeometry,
        internals.haloGeometry,
        internals.distantHaloGeometry,
        internals.mistGeometry
      ],
      geometryCounter
    );
    trackDisposeCalls(
      [internals.coreMaterial, internals.haloMaterial, internals.mistMaterial],
      materialCounter
    );

    // Sanity: instrumentDisposeCounter is referenced so vitest doesn't flag dead helper.
    const sanity: DisposeCounter = { geometries: 0, materials: 0 };
    instrumentDisposeCounter(sanity);

    realm.dispose();
    expect(geometryCounter.count).toBe(4);
    expect(materialCounter.count).toBe(3);

    // Idempotent.
    realm.dispose();
    expect(geometryCounter.count).toBe(4);
    expect(materialCounter.count).toBe(3);
  });

  it("removes the realm group from its parent on detach via dispose", () => {
    const realm = new DefaultAgentHomeRealm();
    const parent = new Group();
    realm.attach(parent);
    expect(parent.children).toContain(realm.getGroup());
    realm.dispose();
    expect(parent.children).not.toContain(realm.getGroup());
  });
});

describe("DefaultProjectStarRealm.dispose", () => {
  it("disposes every per-star geometry and material on dispose", () => {
    const realm = new DefaultProjectStarRealm();
    const stars = [makeStar("alpha", 0.4), makeStar("beta", 0.8)];
    realm.render({ stars, layoutSeed: { seedHash: "x", version: 1 }, selectedStarId: "alpha" });

    const internals = realm as unknown as {
      stars: Map<
        string,
        {
          build: {
            geometries: readonly { dispose: () => void }[];
            materials: readonly { dispose: () => void }[];
          };
        }
      >;
    };

    let totalGeometries = 0;
    let totalMaterials = 0;
    const geometryCounter = { count: 0 };
    const materialCounter = { count: 0 };
    for (const entry of internals.stars.values()) {
      totalGeometries += entry.build.geometries.length;
      totalMaterials += entry.build.materials.length;
      trackDisposeCalls(entry.build.geometries.slice(), geometryCounter);
      trackDisposeCalls(entry.build.materials.slice(), materialCounter);
    }

    expect(totalGeometries).toBeGreaterThan(0);
    expect(totalMaterials).toBeGreaterThan(0);

    realm.dispose();
    expect(geometryCounter.count).toBe(totalGeometries);
    expect(materialCounter.count).toBe(totalMaterials);
    expect(internals.stars.size).toBe(0);
  });

  it("retires removed stars and disposes their geometry on subsequent renders", () => {
    const realm = new DefaultProjectStarRealm();
    const seed = { seedHash: "x", version: 1 };
    realm.render({
      stars: [makeStar("alpha", 0.5), makeStar("beta", 0.5)],
      layoutSeed: seed,
      selectedStarId: null
    });

    const internals = realm as unknown as {
      stars: Map<
        string,
        {
          build: {
            geometries: readonly { dispose: () => void }[];
            materials: readonly { dispose: () => void }[];
          };
        }
      >;
    };

    const geometryCounter = { count: 0 };
    const materialCounter = { count: 0 };
    const betaEntry = internals.stars.get("beta");
    expect(betaEntry).toBeDefined();
    if (betaEntry === undefined) {
      return;
    }
    const betaGeoms = betaEntry.build.geometries.length;
    const betaMats = betaEntry.build.materials.length;
    trackDisposeCalls(betaEntry.build.geometries.slice(), geometryCounter);
    trackDisposeCalls(betaEntry.build.materials.slice(), materialCounter);

    realm.render({ stars: [makeStar("alpha", 0.5)], layoutSeed: seed, selectedStarId: null });

    expect(internals.stars.has("beta")).toBe(false);
    expect(geometryCounter.count).toBe(betaGeoms);
    expect(materialCounter.count).toBe(betaMats);
  });
});

describe("realms barrel exports", () => {
  it("does not re-export the deleted *NotImplemented realm shells", () => {
    // Round 5 Track J deleted these legacy shells once Default* implementations
    // landed; guard against accidental reintroduction via re-export.
    const exported = Object.keys(realmsBarrel);
    expect(exported).not.toContain("AgentHomeRealmNotImplemented");
    expect(exported).not.toContain("ProjectStarRealmNotImplemented");
  });
});
