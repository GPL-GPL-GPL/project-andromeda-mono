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

const codexCapabilities: RuntimeCapabilities = {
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

describe("InMemoryRuntimeRegistry", () => {
  it("registers and retrieves adapters by id", () => {
    const registry = new InMemoryRuntimeRegistry();
    const codex = new FakeAdapter("codex-cli", codexCapabilities);
    const openai = new FakeAdapter("openai-api", apiCapabilities);

    registry.register(codex);
    registry.register(openai);

    expect(registry.get("codex-cli")).toBe(codex);
    expect(registry.get("openai-api")).toBe(openai);
  });

  it("rejects duplicate registration for the same id", () => {
    const registry = new InMemoryRuntimeRegistry();
    registry.register(new FakeAdapter("codex-cli", codexCapabilities));

    expect(() => registry.register(new FakeAdapter("codex-cli", null))).toThrow(/already registered/);
  });

  it("throws when fetching an unregistered adapter", () => {
    const registry = new InMemoryRuntimeRegistry();
    expect(() => registry.get("codex-cli")).toThrow(/No runtime adapter registered/);
  });

  it("lists adapters in registration order", () => {
    const registry = new InMemoryRuntimeRegistry();
    const codex = new FakeAdapter("codex-cli", codexCapabilities);
    const claude = new FakeAdapter("claude-code-cli", codexCapabilities);
    const openai = new FakeAdapter("openai-api", apiCapabilities);
    const anthropic = new FakeAdapter("anthropic-api", apiCapabilities);

    registry.register(codex);
    registry.register(claude);
    registry.register(openai);
    registry.register(anthropic);

    expect(registry.list().map((adapter) => adapter.id)).toEqual([
      "codex-cli",
      "claude-code-cli",
      "openai-api",
      "anthropic-api"
    ]);
  });

  it("runs detection in parallel and surfaces null for unavailable runtimes", async () => {
    const registry = new InMemoryRuntimeRegistry();
    registry.register(new FakeAdapter("codex-cli", codexCapabilities));
    registry.register(new FakeAdapter("claude-code-cli", null));
    registry.register(new FakeAdapter("openai-api", apiCapabilities));

    const entries = await registry.detectAvailable();

    expect(entries).toEqual([
      { id: "codex-cli", capabilities: codexCapabilities },
      { id: "claude-code-cli", capabilities: null },
      { id: "openai-api", capabilities: apiCapabilities }
    ]);
  });

  it("treats a thrown detect() as unavailable rather than rejecting", async () => {
    const registry = new InMemoryRuntimeRegistry();
    registry.register(new FakeAdapter("codex-cli", new Error("boom")));
    registry.register(new FakeAdapter("openai-api", apiCapabilities));

    const consoleSpy = vi_spy_console_error();

    try {
      const entries = await registry.detectAvailable();

      expect(entries).toEqual([
        { id: "codex-cli", capabilities: null },
        { id: "openai-api", capabilities: apiCapabilities }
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
