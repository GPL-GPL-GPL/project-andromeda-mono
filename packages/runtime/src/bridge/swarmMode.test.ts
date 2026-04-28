import { describe, expect, it } from "vitest";

import type {
  AndromedaEvent,
  Mission,
  RuntimeAdapter,
  RuntimeCapabilities,
  WorkerRuntime,
  WorkerUnit
} from "@andromeda/shared/domain/types";

import { InMemoryMissionStore } from "../missions";
import { InMemoryRuntimeRegistry } from "../runtime";
import type { WorktreeAllocation, WorktreeListing, WorktreeManager } from "../missions";

import { SwarmModeOrchestrator } from "./swarmMode";

class FakeWorktreeManager implements WorktreeManager {
  private counter = 0;
  public async allocate(missionId: string): Promise<WorktreeAllocation> {
    this.counter += 1;
    return { path: `/tmp/worktree/${missionId}`, branch: `andromeda/mission/${missionId}` };
  }
  public async release(_missionId: string): Promise<void> {}
  public async list(): Promise<readonly WorktreeListing[]> {
    return [];
  }
}

class NoopAdapter implements RuntimeAdapter {
  public readonly id: WorkerRuntime = "andromeda-agent";
  private nextId = 0;
  public async detect(): Promise<RuntimeCapabilities | null> {
    return this.describeCapabilities();
  }
  public async spawn(_mission: Mission): Promise<WorkerUnit> {
    return {
      id: `w-${++this.nextId}`,
      runtime: this.id,
      provider: "anthropic",
      role: "implementer",
      status: "running",
      currentMissionId: null,
      currentStarId: null,
      route: [],
      invokedSkills: [],
      controlGroupId: null,
      safetyPolicyId: "default"
    };
  }
  public async stop(_workerId: string): Promise<void> {}
  public streamEvents(_workerId: string): AsyncIterable<AndromedaEvent> {
    return {
      [Symbol.asyncIterator]: async function* (): AsyncGenerator<AndromedaEvent> {}
    };
  }
  public async sendPrompt(_workerId: string, _prompt: string): Promise<void> {}
  public async collectArtifacts(_missionId: string): Promise<readonly string[]> {
    return [];
  }
  public async estimateCost(_mission: Mission): Promise<number | null> {
    return null;
  }
  public describeCapabilities(): RuntimeCapabilities {
    return {
      supportsStreaming: true,
      supportsWorktrees: true,
      supportsArtifactCollection: false,
      supportsCostEstimation: false
    };
  }
}

function makeOrch(): SwarmModeOrchestrator {
  const store = new InMemoryMissionStore();
  const registry = new InMemoryRuntimeRegistry();
  registry.register(new NoopAdapter());
  const wt = new FakeWorktreeManager();
  return new SwarmModeOrchestrator({
    missionStore: store,
    runtimeRegistry: registry,
    worktreeManager: wt
  });
}

describe("SwarmModeOrchestrator (SwarmCoordinator)", () => {
  it("registers per-path ownership", async () => {
    const orch = makeOrch();
    await orch.registerOwnership("m1", { "src/a.ts": "w1", "src/b.ts": "w1" });

    const list = await orch.listOwnership("m1");
    expect(list).toEqual({ "src/a.ts": "w1", "src/b.ts": "w1" });
  });

  it("denies non-owner writes via evaluateWrite", async () => {
    const orch = makeOrch();
    await orch.registerOwnership("m1", { "src/a.ts": "w1" });

    const decision = await orch.evaluateWrite("w-other", "src/a.ts");
    expect(decision.outcome).toBe("denied");
    if (decision.outcome === "denied") {
      expect(decision.ownerWorkerId).toBe("w1");
    }
  });

  it("permits owner writes via evaluateWrite", async () => {
    const orch = makeOrch();
    await orch.registerOwnership("m1", { "src/a.ts": "w1" });

    const decision = await orch.evaluateWrite("w1", "src/a.ts");
    expect(decision.outcome).toBe("permitted");
  });

  it("releases ownership and re-permits all writes after release", async () => {
    const orch = makeOrch();
    await orch.registerOwnership("m1", { "src/a.ts": "w1" });
    expect((await orch.evaluateWrite("w-other", "src/a.ts")).outcome).toBe("denied");

    await orch.releaseOwnership("m1");
    const decision = await orch.evaluateWrite("w-other", "src/a.ts");
    expect(decision.outcome).toBe("permitted");

    const list = await orch.listOwnership("m1");
    expect(list).toEqual({});
  });
});
