import { describe, expect, it } from "vitest";

import { InMemoryRuntimeRegistry } from "@andromeda/runtime";
import { DEFAULT_MODEL_SELECTION } from "@andromeda/shared/domain/types";
import type {
  AndromedaEvent,
  ExecutionRun,
  ExecutionRunNode,
  Mission,
  RuntimeAdapter,
  RuntimeCapabilities,
  WorkerUnit
} from "@andromeda/shared/domain/types";

import { RuntimeRegistryExecutionNodeSessionPort } from "./executionRunSessionPort";

const capabilities: RuntimeCapabilities = {
  supportsStreaming: true,
  supportsWorktrees: true,
  supportsArtifactCollection: true,
  supportsCostEstimation: false
};

const run: ExecutionRun = {
  id: "run-1",
  kind: "fleet",
  status: "running",
  title: "Execution run",
  target: { kind: "project", starId: "star-1" },
  topology: {
    kind: "fleet",
    rootNodeIds: ["node-1"],
    waves: [{ index: 2, nodeIds: ["node-1"], dependsOnWaveIndexes: [1] }]
  },
  legacyFleetRunId: "fleet-1",
  createdAt: "2026-04-28T10:00:00.000Z",
  updatedAt: "2026-04-28T10:00:00.000Z"
};

const node: ExecutionRunNode = {
  id: "node-1",
  executionRunId: "run-1",
  kind: "fleet-lane",
  status: "running",
  targetStarId: "star-1",
  prompt: "Do work",
  runtime: "andromeda-agent",
  role: "implementer",
  modelSelection: DEFAULT_MODEL_SELECTION,
  sandboxMode: "workspace-write",
  worktreePath: "/tmp/execution-node",
  waveIndex: 2,
  laneId: "lane-a",
  dependsOnNodeIds: [],
  legacyMissionId: "mission-legacy",
  createdAt: "2026-04-28T10:00:00.000Z",
  updatedAt: "2026-04-28T10:00:00.000Z"
};

class FakeRuntimeAdapter implements RuntimeAdapter {
  public readonly id = "andromeda-agent" as const;
  public readonly spawnCalls: Mission[] = [];
  public readonly streamCalls: string[] = [];
  public readonly sendPromptCalls: Array<{ readonly workerId: string; readonly prompt: string }> =
    [];
  public readonly stopCalls: string[] = [];

  public constructor(private readonly events: readonly AndromedaEvent[] = []) {}

  public async detect(): Promise<RuntimeCapabilities | null> {
    return capabilities;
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
      safetyPolicyId: mission.sandboxMode
    };
  }

  public async stop(workerId: string): Promise<void> {
    this.stopCalls.push(workerId);
  }

  public streamEvents(workerId: string): AsyncIterable<AndromedaEvent> {
    this.streamCalls.push(workerId);
    return stream(this.events);
  }

  public async sendPrompt(workerId: string, prompt: string): Promise<void> {
    this.sendPromptCalls.push({ workerId, prompt });
  }

  public async collectArtifacts(): Promise<readonly string[]> {
    return [];
  }

  public async estimateCost(): Promise<number | null> {
    return null;
  }

  public describeCapabilities(): RuntimeCapabilities {
    return capabilities;
  }
}

describe("RuntimeRegistryExecutionNodeSessionPort", () => {
  it("starts runtime sessions with a mission-shaped execution node input", async () => {
    const event = telemetryEvent("event-1");
    const adapter = new FakeRuntimeAdapter([event]);
    const port = new RuntimeRegistryExecutionNodeSessionPort({
      runtimeRegistry: registryWith(adapter)
    });

    const started = await port.start({ run, node });
    const streamed = await collect(started.stream);

    expect(started.workerId).toBe("worker-mission-legacy");
    expect(adapter.streamCalls).toEqual(["worker-mission-legacy"]);
    expect(adapter.spawnCalls[0]).toMatchObject({
      id: "mission-legacy",
      targetStarId: "star-1",
      prompt: "Do work",
      runtime: "andromeda-agent",
      role: "implementer",
      modelSelection: DEFAULT_MODEL_SELECTION,
      sandboxMode: "workspace-write",
      worktreePath: "/tmp/execution-node",
      status: "running",
      eventStreamId: "execution:run-1:node:node-1",
      fleetRunId: "fleet-1",
      laneId: "lane-a",
      waveIndex: 2
    });
    expect(streamed).toEqual([event]);
  });

  it("delegates follow-up and completion to the node runtime adapter", async () => {
    const adapter = new FakeRuntimeAdapter();
    const port = new RuntimeRegistryExecutionNodeSessionPort({
      runtimeRegistry: registryWith(adapter)
    });

    await port.followUp({
      run,
      node,
      workerId: "worker-1",
      prompt: "next turn"
    });
    await port.complete({
      run,
      node,
      workerId: "worker-1"
    });

    expect(adapter.sendPromptCalls).toEqual([
      { workerId: "worker-1", prompt: "next turn" }
    ]);
    expect(adapter.stopCalls).toEqual(["worker-1"]);
  });
});

function registryWith(adapter: RuntimeAdapter): InMemoryRuntimeRegistry {
  const registry = new InMemoryRuntimeRegistry();
  registry.register(adapter);
  return registry;
}

function telemetryEvent(id: string): AndromedaEvent {
  return {
    id,
    kind: "telemetry",
    occurredAt: "2026-04-28T10:00:00.000Z",
    projectId: "star-1",
    missionId: "mission-legacy",
    workerId: "worker-mission-legacy",
    payload: { ok: true }
  };
}

function stream(events: readonly AndromedaEvent[]): AsyncIterable<AndromedaEvent> {
  return {
    [Symbol.asyncIterator]: async function* (): AsyncGenerator<AndromedaEvent> {
      yield* events;
    }
  };
}

async function collect(streamed: AsyncIterable<AndromedaEvent>): Promise<AndromedaEvent[]> {
  const events: AndromedaEvent[] = [];
  for await (const event of streamed) {
    events.push(event);
  }
  return events;
}
