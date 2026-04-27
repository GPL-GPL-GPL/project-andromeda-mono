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

const cliCapabilities: RuntimeCapabilities = {
  supportsStreaming: true,
  supportsWorktrees: true,
  supportsArtifactCollection: true,
  supportsCostEstimation: true
};

const apiCapabilities: RuntimeCapabilities = {
  supportsStreaming: true,
  supportsWorktrees: false,
  supportsArtifactCollection: true,
  supportsCostEstimation: true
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
  it("returns one record per registered adapter with a single ISO timestamp", async () => {
    const registry = new InMemoryRuntimeRegistry();
    registry.register(new StaticAdapter("codex-cli", cliCapabilities));
    registry.register(new StaticAdapter("claude-code-cli", null));
    registry.register(new StaticAdapter("openai-api", apiCapabilities));
    registry.register(new StaticAdapter("anthropic-api", apiCapabilities));

    const detector = new ParallelRuntimeDetector();
    const records = await detector.detectAll(registry);

    expect(records).toHaveLength(4);

    const ids = records.map((record) => record.id);
    expect(ids).toEqual(["codex-cli", "claude-code-cli", "openai-api", "anthropic-api"]);

    const timestamps = new Set(records.map((record) => record.detectedAt));
    expect(timestamps.size).toBe(1);

    const onlyTimestamp = records[0]?.detectedAt ?? "";
    expect(() => new Date(onlyTimestamp).toISOString()).not.toThrow();
    expect(new Date(onlyTimestamp).toISOString()).toBe(onlyTimestamp);
  });

  it("returns an empty array when no adapters are registered", async () => {
    const registry = new InMemoryRuntimeRegistry();
    const detector = new ParallelRuntimeDetector();

    expect(await detector.detectAll(registry)).toEqual([]);
  });
});
