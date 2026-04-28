import { describe, expect, it } from "vitest";

import {
  InMemoryMissionAuditLog,
  InMemoryMissionStore,
  type WorktreeManager
} from "@andromeda/runtime";
import type { OrphanedWorktreeDetector } from "@andromeda/runtime/missions/worktreeManager";
import type { RuntimeRegistry } from "@andromeda/runtime";
import type { EventLedger } from "@andromeda/shared/db";
import type {
  AndromedaEvent,
  Mission,
  ProjectCatalogEntry,
  RuntimeAdapter,
  WorkerUnit
} from "@andromeda/shared/domain/types";

import { MissionCrashRecoveryService } from "./missionCrashRecovery";

function fakeCatalogEntry(overrides: Partial<ProjectCatalogEntry> = {}): ProjectCatalogEntry {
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

class StubEventLedger implements EventLedger {
  private readonly events: AndromedaEvent[] = [];
  public async append(event: AndromedaEvent): Promise<void> {
    this.events.push(event);
  }
  public query(): AsyncIterable<AndromedaEvent> {
    const snapshot = [...this.events];
    return {
      [Symbol.asyncIterator]: async function* (): AsyncGenerator<AndromedaEvent> {
        for (const event of snapshot) yield event;
      }
    };
  }
}

class StubAdapter implements RuntimeAdapter {
  public readonly id = "andromeda-agent" as const;
  public spawnCalls: Mission[] = [];
  public async detect(): Promise<null> {
    return null;
  }
  public async spawn(mission: Mission): Promise<WorkerUnit> {
    this.spawnCalls.push(mission);
    return {
      id: `worker-${mission.id}`,
      runtime: mission.runtime,
      provider: "anthropic",
      role: mission.role,
      status: "running",
      currentMissionId: mission.id,
      currentStarId: mission.targetStarId,
      route: [],
      invokedSkills: [],
      controlGroupId: null,
      safetyPolicyId: "default"
    };
  }
  public async stop(): Promise<void> {}
  public streamEvents(): AsyncIterable<AndromedaEvent> {
    return {
      [Symbol.asyncIterator]: async function* (): AsyncGenerator<AndromedaEvent> {}
    };
  }
  public async sendPrompt(): Promise<void> {}
  public async collectArtifacts(): Promise<readonly string[]> {
    return [];
  }
  public async estimateCost(): Promise<number | null> {
    return null;
  }
  public describeCapabilities() {
    return {
      supportsStreaming: true,
      supportsWorktrees: true,
      supportsArtifactCollection: true,
      supportsCostEstimation: false
    };
  }
}

class StubRuntimeRegistry implements RuntimeRegistry {
  public constructor(private readonly adapter: RuntimeAdapter) {}
  public register(): void {}
  public get(): RuntimeAdapter {
    return this.adapter;
  }
  public list(): readonly RuntimeAdapter[] {
    return [this.adapter];
  }
  public async detectAvailable() {
    return [];
  }
}

class StubWorktreeManager implements WorktreeManager, OrphanedWorktreeDetector {
  public releaseCalls: string[] = [];
  public orphans: string[] = [];
  public async allocate() {
    return { path: "/tmp/wt", branch: "andromeda/mission/x" };
  }
  public async release(missionId: string): Promise<void> {
    this.releaseCalls.push(missionId);
  }
  public async list() {
    return [];
  }
  public async listOrphans(): Promise<readonly string[]> {
    return this.orphans;
  }
}

describe("MissionCrashRecoveryService", () => {
  it("detects missions whose last status is running", async () => {
    const missionStore = new InMemoryMissionStore();
    const auditLog = new InMemoryMissionAuditLog();
    const adapter = new StubAdapter();
    const registry = new StubRuntimeRegistry(adapter);
    const worktreeManager = new StubWorktreeManager();
    const ledger = new StubEventLedger();

    const mission = await missionStore.create({
      targetStarId: "star-1",
      prompt: "do work",
      runtime: "andromeda-agent",
      role: "implementer",
      sandboxMode: "workspace-write",
      worktreePath: "/tmp/wt-1"
    });
    await missionStore.transition(mission.id, "planned");
    await missionStore.transition(mission.id, "running");

    const service = new MissionCrashRecoveryService({
      missionStore,
      runtimeRegistry: registry,
      worktreeManager,
      auditLog,
      eventLedger: ledger
    });

    const interrupted = await service.detectCrashes();
    expect(interrupted).toHaveLength(1);
    expect(interrupted[0]?.mission.id).toBe(mission.id);
    expect(interrupted[0]?.defaultDecision.action).toBe("block");
    expect(interrupted[0]?.defaultDecision.reason).toBe("crashed: app restarted");
  });

  it("default-blocks a crashed running mission via recover", async () => {
    const missionStore = new InMemoryMissionStore();
    const auditLog = new InMemoryMissionAuditLog();
    const adapter = new StubAdapter();
    const registry = new StubRuntimeRegistry(adapter);
    const worktreeManager = new StubWorktreeManager();
    const ledger = new StubEventLedger();

    const mission = await missionStore.create({
      targetStarId: "star-1",
      prompt: "do work",
      runtime: "andromeda-agent",
      role: "implementer",
      sandboxMode: "workspace-write",
      worktreePath: "/tmp/wt-1"
    });
    await missionStore.transition(mission.id, "planned");
    await missionStore.transition(mission.id, "running");

    const service = new MissionCrashRecoveryService({
      missionStore,
      runtimeRegistry: registry,
      worktreeManager,
      auditLog,
      eventLedger: ledger
    });

    const interrupted = await service.detectCrashes();
    const decision = interrupted[0]?.defaultDecision;
    expect(decision).not.toBeUndefined();
    if (decision === undefined) return;

    const result = await service.recover(decision);
    expect(result.action).toBe("block");
    expect(result.nextStatus).toBe("blocked");
    expect(adapter.spawnCalls).toHaveLength(0);

    const refreshed = await missionStore.get(mission.id);
    expect(refreshed?.status).toBe("blocked");

    const auditEntries: Array<{ actionKind: string }> = [];
    for await (const entry of auditLog.query({ missionId: mission.id })) {
      auditEntries.push({ actionKind: entry.actionKind });
    }
    expect(auditEntries).toContainEqual({ actionKind: "mission.recovery.blocked" });
  });

  it("default-blocks a crashed planned mission via recover", async () => {
    const missionStore = new InMemoryMissionStore();
    const auditLog = new InMemoryMissionAuditLog();
    const adapter = new StubAdapter();
    const registry = new StubRuntimeRegistry(adapter);
    const worktreeManager = new StubWorktreeManager();
    const ledger = new StubEventLedger();

    const mission = await missionStore.create({
      targetStarId: "star-1",
      prompt: "do work",
      runtime: "andromeda-agent",
      role: "implementer",
      sandboxMode: "workspace-write",
      worktreePath: "/tmp/wt-1"
    });
    await missionStore.transition(mission.id, "planned");

    const service = new MissionCrashRecoveryService({
      missionStore,
      runtimeRegistry: registry,
      worktreeManager,
      auditLog,
      eventLedger: ledger
    });

    const interrupted = await service.detectCrashes();
    const decision = interrupted[0]?.defaultDecision;
    expect(decision).not.toBeUndefined();
    if (decision === undefined) return;

    const result = await service.recover(decision);
    expect(result.action).toBe("block");
    expect(result.nextStatus).toBe("blocked");

    const refreshed = await missionStore.get(mission.id);
    expect(refreshed?.status).toBe("blocked");

    const auditEntries: Array<{ actionKind: string }> = [];
    for await (const entry of auditLog.query({ missionId: mission.id })) {
      auditEntries.push({ actionKind: entry.actionKind });
    }
    expect(auditEntries).toContainEqual({ actionKind: "mission.recovery.blocked" });
  });

  it("respawn path uses existing worktree and calls runtime.spawn", async () => {
    const missionStore = new InMemoryMissionStore();
    const auditLog = new InMemoryMissionAuditLog();
    const adapter = new StubAdapter();
    const registry = new StubRuntimeRegistry(adapter);
    const worktreeManager = new StubWorktreeManager();
    const ledger = new StubEventLedger();

    const mission = await missionStore.create({
      targetStarId: "star-1",
      prompt: "do work",
      runtime: "andromeda-agent",
      role: "implementer",
      sandboxMode: "workspace-write",
      worktreePath: "/abs/wt/existing"
    });
    await missionStore.transition(mission.id, "planned");
    await missionStore.transition(mission.id, "running");

    const service = new MissionCrashRecoveryService({
      missionStore,
      runtimeRegistry: registry,
      worktreeManager,
      auditLog,
      eventLedger: ledger
    });

    const result = await service.recover({
      missionId: mission.id,
      action: "respawn",
      reason: "user resumed"
    });

    expect(result.action).toBe("respawn");
    expect(result.worker).not.toBeNull();
    expect(adapter.spawnCalls).toHaveLength(1);
    expect(adapter.spawnCalls[0]?.worktreePath).toBe("/abs/wt/existing");

    // Mission status should remain `running` (respawn does not transition).
    const refreshed = await missionStore.get(mission.id);
    expect(refreshed?.status).toBe("running");
  });

  it("orphan worktree detected via worktree manager", async () => {
    const missionStore = new InMemoryMissionStore();
    const auditLog = new InMemoryMissionAuditLog();
    const adapter = new StubAdapter();
    const registry = new StubRuntimeRegistry(adapter);
    const worktreeManager = new StubWorktreeManager();
    worktreeManager.orphans = ["/wt/abandoned/mission-orphan-1"];
    const ledger = new StubEventLedger();

    const service = new MissionCrashRecoveryService({
      missionStore,
      runtimeRegistry: registry,
      worktreeManager,
      auditLog,
      eventLedger: ledger
    });

    const orphans = await service.cleanupOrphanedWorktrees(
      [fakeCatalogEntry()],
      { dryRun: true }
    );
    expect(orphans).toEqual(["/wt/abandoned/mission-orphan-1"]);
    expect(worktreeManager.releaseCalls).toHaveLength(0);
  });

  it("cleanup releases each orphan via worktreeManager.release", async () => {
    const missionStore = new InMemoryMissionStore();
    const auditLog = new InMemoryMissionAuditLog();
    const adapter = new StubAdapter();
    const registry = new StubRuntimeRegistry(adapter);
    const worktreeManager = new StubWorktreeManager();
    worktreeManager.orphans = [
      "/wt/abandoned/mission-orphan-1",
      "/wt/abandoned/mission-orphan-2"
    ];
    const ledger = new StubEventLedger();

    const service = new MissionCrashRecoveryService({
      missionStore,
      runtimeRegistry: registry,
      worktreeManager,
      auditLog,
      eventLedger: ledger
    });

    const cleaned = await service.cleanupOrphanedWorktrees([fakeCatalogEntry()]);
    expect(cleaned).toHaveLength(2);
    expect(worktreeManager.releaseCalls).toEqual([
      "mission-orphan-1",
      "mission-orphan-2"
    ]);
  });
});
