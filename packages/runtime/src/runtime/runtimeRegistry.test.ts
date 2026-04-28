import { describe, expect, it } from "vitest";

import type {
  AndromedaEvent,
  Mission,
  RuntimeAdapter,
  RuntimeCapabilities,
  WorkerRuntime,
  WorkerUnit
} from "@andromeda/shared/domain/types";

import { InMemoryRuntimeRegistry } from "./runtimeRegistry";

class FakeAdapter implements RuntimeAdapter {
  public constructor(
    public readonly id: WorkerRuntime,
    private readonly detectResult: RuntimeCapabilities | null | Error
  ) {}

  public async detect(): Promise<RuntimeCapabilities | null> {
    if (this.detectResult instanceof Error) {
      throw this.detectResult;
    }
    return this.detectResult;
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
    if (this.detectResult instanceof Error || this.detectResult === null) {
      return {
        supportsStreaming: false,
        supportsWorktrees: false,
        supportsArtifactCollection: false,
        supportsCostEstimation: false
      };
    }
    return this.detectResult;
  }
}

const agentCapabilities: RuntimeCapabilities = {
  supportsStreaming: true,
  supportsWorktrees: true,
  supportsArtifactCollection: true,
  supportsCostEstimation: false
};

describe("InMemoryRuntimeRegistry", () => {
  it("registers, retrieves, and lists the Andromeda agent adapter", () => {
    const registry = new InMemoryRuntimeRegistry();
    const adapter = new FakeAdapter("andromeda-agent", agentCapabilities);

    registry.register(adapter);

    expect(registry.get("andromeda-agent")).toBe(adapter);
    expect(registry.list()).toEqual([adapter]);
  });

  it("rejects duplicate registration for the runtime id", () => {
    const registry = new InMemoryRuntimeRegistry();
    registry.register(new FakeAdapter("andromeda-agent", agentCapabilities));

    expect(() => registry.register(new FakeAdapter("andromeda-agent", null))).toThrow(/already registered/);
  });

  it("throws when fetching an unregistered adapter", () => {
    const registry = new InMemoryRuntimeRegistry();
    expect(() => registry.get("missing-runtime" as WorkerRuntime)).toThrow(/No runtime adapter registered/);
  });

  it("surfaces null for an unavailable runtime", async () => {
    const registry = new InMemoryRuntimeRegistry();
    registry.register(new FakeAdapter("andromeda-agent", null));

    const entries = await registry.detectAvailable();

    expect(entries).toEqual([
      { id: "andromeda-agent", capabilities: null }
    ]);
  });

  it("treats a thrown detect() as unavailable rather than rejecting", async () => {
    const registry = new InMemoryRuntimeRegistry();
    registry.register(new FakeAdapter("andromeda-agent", new Error("boom")));

    const consoleSpy = vi_spy_console_error();

    try {
      const entries = await registry.detectAvailable();

      expect(entries).toEqual([
        { id: "andromeda-agent", capabilities: null }
      ]);
    } finally {
      consoleSpy.restore();
    }
  });
});

function vi_spy_console_error(): { restore: () => void } {
  const original = console.error;
  console.error = (): void => {
    /* swallow logs in tests */
  };
  return {
    restore: () => {
      console.error = original;
    }
  };
}
