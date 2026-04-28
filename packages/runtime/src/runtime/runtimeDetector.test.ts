import { describe, expect, it } from "vitest";

import type {
  AndromedaEvent,
  Mission,
  RuntimeAdapter,
  RuntimeCapabilities,
  WorkerRuntime,
  WorkerUnit
} from "@andromeda/shared/domain/types";

import { ParallelRuntimeDetector } from "./runtimeDetector";
import { InMemoryRuntimeRegistry } from "./runtimeRegistry";

const agentCapabilities: RuntimeCapabilities = {
  supportsStreaming: true,
  supportsWorktrees: true,
  supportsArtifactCollection: true,
  supportsCostEstimation: false
};

class StaticAdapter implements RuntimeAdapter {
  public constructor(
    public readonly id: WorkerRuntime,
    private readonly capabilities: RuntimeCapabilities | null
  ) {}

  public async detect(): Promise<RuntimeCapabilities | null> {
    return this.capabilities;
  }

  public spawn(_mission: Mission): Promise<WorkerUnit> {
    throw new Error("not used");
  }

  public stop(_workerId: string): Promise<void> {
    throw new Error("not used");
  }

  public streamEvents(_workerId: string): AsyncIterable<AndromedaEvent> {
    throw new Error("not used");
  }

  public sendPrompt(_workerId: string, _prompt: string): Promise<void> {
    throw new Error("not used");
  }

  public collectArtifacts(_missionId: string): Promise<readonly string[]> {
    throw new Error("not used");
  }

  public estimateCost(_mission: Mission): Promise<number | null> {
    throw new Error("not used");
  }

  public describeCapabilities(): RuntimeCapabilities {
    return (
      this.capabilities ?? {
        supportsStreaming: false,
        supportsWorktrees: false,
        supportsArtifactCollection: false,
        supportsCostEstimation: false
      }
    );
  }
}

describe("ParallelRuntimeDetector", () => {
  it("returns one record for the registered Andromeda agent adapter", async () => {
    const registry = new InMemoryRuntimeRegistry();
    registry.register(new StaticAdapter("andromeda-agent", agentCapabilities));

    const detector = new ParallelRuntimeDetector();
    const records = await detector.detectAll(registry);

    expect(records).toHaveLength(1);
    expect(records[0]?.id).toBe("andromeda-agent");
    expect(records[0]?.capabilities).toEqual(agentCapabilities);

    const detectedAt = records[0]?.detectedAt ?? "";
    expect(() => new Date(detectedAt).toISOString()).not.toThrow();
    expect(new Date(detectedAt).toISOString()).toBe(detectedAt);
  });

  it("returns an empty array when no adapters are registered", async () => {
    const registry = new InMemoryRuntimeRegistry();
    const detector = new ParallelRuntimeDetector();

    expect(await detector.detectAll(registry)).toEqual([]);
  });
});
