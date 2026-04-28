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

import {
  ADVERSARIAL_CRITIC_SATISFIED_KEY,
  AdversarialReviewModeOrchestrator,
  defaultAdversarialAlternation
} from "./adversarialReviewMode";
import type { CollaborationSessionId } from "./collaborationMode";

interface FakeTurnPlan {
  readonly events: readonly AndromedaEvent[];
}

class FakeAdapter implements RuntimeAdapter {
  public readonly id: WorkerRuntime;
  private nextWorkerCounter = 0;
  private readonly perWorkerEvents = new Map<string, readonly AndromedaEvent[]>();
  public spawnCount = 0;
  public stopCount = 0;
  private readonly turnQueue: FakeTurnPlan[];

  public constructor(id: WorkerRuntime, turns: readonly FakeTurnPlan[]) {
    this.id = id;
    this.turnQueue = [...turns];
  }

  public async detect(): Promise<RuntimeCapabilities | null> {
    return this.describeCapabilities();
  }

  public async spawn(_mission: Mission): Promise<WorkerUnit> {
    const id = `w-${++this.nextWorkerCounter}`;
    const next = this.turnQueue.shift();
    this.perWorkerEvents.set(id, next?.events ?? []);
    this.spawnCount += 1;
    return {
      id,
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

  public async stop(_workerId: string): Promise<void> {
    this.stopCount += 1;
  }

  public streamEvents(workerId: string): AsyncIterable<AndromedaEvent> {
    const events = this.perWorkerEvents.get(workerId) ?? [];
    return {
      [Symbol.asyncIterator]: async function* (): AsyncGenerator<AndromedaEvent> {
        for (const ev of events) yield ev;
      }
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

const baseInput = {
  targetStarId: "star-1",
  prompt: "do the thing",
  runtime: "andromeda-agent" as const,
  sandboxMode: "workspace-write" as const,
  worktreePath: null,
  role: "implementer" as const
};

function event(payload: Record<string, unknown> = {}): AndromedaEvent {
  return {
    id: `e-${Math.random()}`,
    kind: "telemetry",
    occurredAt: new Date().toISOString(),
    projectId: null,
    missionId: null,
    workerId: null,
    payload
  };
}

async function drain(iter: AsyncIterable<AndromedaEvent>, limit = 200): Promise<AndromedaEvent[]> {
  const out: AndromedaEvent[] = [];
  for await (const ev of iter) {
    out.push(ev);
    if (out.length >= limit) break;
  }
  return out;
}

describe("AdversarialReviewModeOrchestrator", () => {
  it("alternates proposer and critic up to maxRounds", async () => {
    const store = new InMemoryMissionStore();
    const proposer = await store.create(baseInput);
    const critic = await store.create(baseInput);

    // Build turn plans for maxRounds * 2 turns total (no early termination).
    const totalTurns = defaultAdversarialAlternation.maxRounds * 2;
    const turns: FakeTurnPlan[] = [];
    for (let i = 0; i < totalTurns; i++) {
      turns.push({ events: [event({ turn: i })] });
    }
    const adapter = new FakeAdapter("andromeda-agent", turns);
    const registry = new InMemoryRuntimeRegistry();
    registry.register(adapter);

    const orch = new AdversarialReviewModeOrchestrator({
      missionStore: store,
      runtimeRegistry: registry
    });
    const sessionId = await orch.start("adversarial-review", [proposer, critic]);
    await drain(orch.streamEvents(sessionId));

    expect(adapter.spawnCount).toBe(totalTurns);
    await orch.stop(sessionId as CollaborationSessionId);
  });

  it("tags emitted events with the active mode role", async () => {
    const store = new InMemoryMissionStore();
    const proposer = await store.create(baseInput);
    const critic = await store.create(baseInput);

    // Set up tiny alternation: 2 rounds * 2 turns = 4 turns.
    const turns: FakeTurnPlan[] = [
      { events: [event({ source: "proposer-1" })] },
      { events: [event({ source: "critic-1" })] },
      { events: [event({ source: "proposer-2" })] },
      { events: [event({ source: "critic-2" })] }
    ];
    const adapter = new FakeAdapter("andromeda-agent", turns);
    const registry = new InMemoryRuntimeRegistry();
    registry.register(adapter);

    const orch = new AdversarialReviewModeOrchestrator({
      missionStore: store,
      runtimeRegistry: registry,
      alternation: { maxRounds: 2, roundOrder: ["proposer", "critic"] }
    });
    const sessionId = await orch.start("adversarial-review", [proposer, critic]);
    const events = await drain(orch.streamEvents(sessionId));

    const tagged = events.filter((e) => {
      const p = e.payload as Record<string, unknown>;
      return p["mode"] === "adversarial-review" && typeof p["modeRole"] === "string";
    });
    const proposerTagged = tagged.filter((e) => (e.payload as Record<string, unknown>)["modeRole"] === "proposer");
    const criticTagged = tagged.filter((e) => (e.payload as Record<string, unknown>)["modeRole"] === "critic");
    expect(proposerTagged.length).toBeGreaterThan(0);
    expect(criticTagged.length).toBeGreaterThan(0);

    await orch.stop(sessionId as CollaborationSessionId);
  });

  it("terminates early when the critic signals satisfaction", async () => {
    const store = new InMemoryMissionStore();
    const proposer = await store.create(baseInput);
    const critic = await store.create(baseInput);

    // Round 1: proposer ok, critic signals satisfaction → loop should exit before round 2.
    const turns: FakeTurnPlan[] = [
      { events: [event({ note: "draft" })] },
      { events: [event({ [ADVERSARIAL_CRITIC_SATISFIED_KEY]: true })] },
      // These turns should never execute.
      { events: [event({ note: "should-not-run" })] },
      { events: [event({ note: "should-not-run" })] }
    ];
    const adapter = new FakeAdapter("andromeda-agent", turns);
    const registry = new InMemoryRuntimeRegistry();
    registry.register(adapter);

    const orch = new AdversarialReviewModeOrchestrator({
      missionStore: store,
      runtimeRegistry: registry,
      alternation: { maxRounds: 4, roundOrder: ["proposer", "critic"] }
    });
    const sessionId = await orch.start("adversarial-review", [proposer, critic]);
    const events = await drain(orch.streamEvents(sessionId));

    const terminationEvent = events.find(
      (e) => (e.payload as Record<string, unknown>)["terminated"] === "critic-satisfied"
    );
    expect(terminationEvent).toBeDefined();
    // Only the first 2 turns should have run.
    expect(adapter.spawnCount).toBe(2);
  });
});
