import { describe, expect, it } from "vitest";

import type { MissionStore } from "./missionStore";
import {
  CompositeProjectPathResolver,
  ExecutionRunProjectPathResolver,
  MissionStoreProjectPathResolver
} from "./projectPathResolver";
import { InMemoryExecutionRunStore } from "../runs/executionRunStore";
import { executionRunNodeWorktreeKey } from "../runs/executionRunWorktreeIdentity";
import type { CatalogRepository } from "@andromeda/shared/db/repository";
import type { Mission, ProjectCatalogEntry } from "@andromeda/shared/domain/types";

function fakeMission(overrides: Partial<Mission> = {}): Mission {
  return {
    id: "mission-1",
    targetStarId: "star-1",
    prompt: "do work",
    runtime: "andromeda-agent",
    role: "implementer",
    sandboxMode: "workspace-write",
    worktreePath: null,
    status: "draft",
    eventStreamId: "es-1",
    reviewBundleId: null,
    memoryLinkIds: [],
    lastTurnAt: null,
    ...overrides
  };
}

function fakeEntry(overrides: Partial<ProjectCatalogEntry> = {}): ProjectCatalogEntry {
  return {
    id: "star-1",
    name: "andromeda",
    absolutePath: "/abs/path/to/andromeda",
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
      lastScannedAt: "2026-04-26T00:00:00.000Z",
      linesByLanguage: {}
    },
    readmeSummary: null,
    devActions: [],
    localUrls: [],
    lifecycle: "selected",
    ...overrides
  };
}

class FakeMissionStore implements MissionStore {
  public constructor(private readonly missions: ReadonlyMap<string, Mission>) {}
  public async create(): Promise<Mission> {
    throw new Error("not used in test");
  }
  public async get(id: string): Promise<Mission | null> {
    return this.missions.get(id) ?? null;
  }
  public async list(): Promise<readonly Mission[]> {
    return Array.from(this.missions.values());
  }
  public async transition(): Promise<Mission> {
    throw new Error("not used in test");
  }
  public async setWorktreePath(): Promise<Mission> {
    throw new Error("not used in test");
  }
  public onTransition(): () => void {
    return () => {};
  }
}

class FakeCatalogRepository implements CatalogRepository {
  public constructor(private readonly entries: ReadonlyMap<string, ProjectCatalogEntry>) {}
  public async upsert(): Promise<void> {
    throw new Error("not used in test");
  }
  public async getById(id: string): Promise<ProjectCatalogEntry | null> {
    return this.entries.get(id) ?? null;
  }
  public async getByPath(): Promise<ProjectCatalogEntry | null> {
    return null;
  }
  public async list(): Promise<readonly ProjectCatalogEntry[]> {
    return Array.from(this.entries.values());
  }
  public async delete(): Promise<void> {
    throw new Error("not used in test");
  }
  public async setLifecycle(): Promise<void> {
    throw new Error("not used in test");
  }
}

describe("MissionStoreProjectPathResolver", () => {
  it("resolves a mission's project path via missionId", async () => {
    const mission = fakeMission({ id: "mission-1", targetStarId: "star-1" });
    const entry = fakeEntry({ id: "star-1", absolutePath: "/abs/path/A" });
    const resolver = new MissionStoreProjectPathResolver({
      missionStore: new FakeMissionStore(new Map([[mission.id, mission]])),
      catalogRepository: new FakeCatalogRepository(new Map([[entry.id, entry]]))
    });

    const resolved = await resolver.resolveProjectPath("mission-1");
    expect(resolved).not.toBeNull();
    expect(resolved?.absolutePath).toBe("/abs/path/A");
    expect(resolved?.projectId).toBe("star-1");
    expect(resolved?.projectName).toBe("andromeda");
  });

  it("falls back to direct star id lookup via resolveAbsolutePath", async () => {
    const entry = fakeEntry({ id: "star-direct", absolutePath: "/abs/star/direct" });
    const resolver = new MissionStoreProjectPathResolver({
      missionStore: new FakeMissionStore(new Map()),
      catalogRepository: new FakeCatalogRepository(new Map([[entry.id, entry]]))
    });

    const path = await resolver.resolveAbsolutePath("star-direct");
    expect(path).toBe("/abs/star/direct");
  });

  it("returns null from resolveProjectPath when the mission is found but the catalog entry is missing", async () => {
    const mission = fakeMission({ id: "mission-x", targetStarId: "missing-star" });
    const resolver = new MissionStoreProjectPathResolver({
      missionStore: new FakeMissionStore(new Map([[mission.id, mission]])),
      catalogRepository: new FakeCatalogRepository(new Map())
    });

    expect(await resolver.resolveProjectPath("mission-x")).toBeNull();
    await expect(resolver.resolveAbsolutePath("mission-x")).rejects.toThrow(
      /no catalog entry/
    );
  });

  it("returns null / throws when both mission and catalog entry are missing", async () => {
    const resolver = new MissionStoreProjectPathResolver({
      missionStore: new FakeMissionStore(new Map()),
      catalogRepository: new FakeCatalogRepository(new Map())
    });

    expect(await resolver.resolveProjectPath("nope")).toBeNull();
    await expect(resolver.resolveAbsolutePath("nope")).rejects.toThrow(/no catalog entry/);
  });

  it("resolves native ExecutionRun worktree keys via node target star", async () => {
    const entry = fakeEntry({ id: "star-native", absolutePath: "/abs/native/project" });
    const executionRunStore = new InMemoryExecutionRunStore();
    const run = await executionRunStore.createRun({
      kind: "single",
      title: "Native run",
      target: { kind: "project", starId: entry.id },
      topology: {
        kind: "single",
        rootNodeIds: [],
        waves: [{ index: 0, nodeIds: [], dependsOnWaveIndexes: [] }]
      }
    });
    const node = await executionRunStore.createNode({
      executionRunId: run.id,
      kind: "mission",
      targetStarId: entry.id,
      prompt: "Do work",
      runtime: "andromeda-agent",
      role: "implementer",
      sandboxMode: "workspace-write",
      worktreePath: null,
      waveIndex: 0,
      laneId: null,
      dependsOnNodeIds: []
    });
    const resolver = new ExecutionRunProjectPathResolver({
      executionRunStore,
      catalogRepository: new FakeCatalogRepository(new Map([[entry.id, entry]]))
    });

    const resolved = await resolver.resolveProjectPath(
      executionRunNodeWorktreeKey(run.id, node.id)
    );

    expect(resolved).toEqual({
      projectId: entry.id,
      projectName: entry.name,
      absolutePath: entry.absolutePath
    });
    expect(await resolver.resolveProjectPath("mission-1")).toBeNull();
  });

  it("falls through composite resolvers from native ExecutionRun to legacy mission ids", async () => {
    const legacyEntry = fakeEntry({ id: "star-legacy", absolutePath: "/abs/legacy" });
    const mission = fakeMission({ id: "mission-legacy", targetStarId: legacyEntry.id });
    const nativeResolver = new ExecutionRunProjectPathResolver({
      executionRunStore: new InMemoryExecutionRunStore(),
      catalogRepository: new FakeCatalogRepository(new Map())
    });
    const legacyResolver = new MissionStoreProjectPathResolver({
      missionStore: new FakeMissionStore(new Map([[mission.id, mission]])),
      catalogRepository: new FakeCatalogRepository(new Map([[legacyEntry.id, legacyEntry]]))
    });
    const composite = new CompositeProjectPathResolver({
      resolvers: [nativeResolver, legacyResolver]
    });

    await expect(composite.resolveProjectPath("mission-legacy")).resolves.toMatchObject({
      projectId: legacyEntry.id,
      absolutePath: legacyEntry.absolutePath
    });
  });
});
