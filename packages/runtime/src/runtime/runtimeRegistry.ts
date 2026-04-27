import type { RuntimeAdapter, RuntimeCapabilities, WorkerRuntime } from "@andromeda/shared/domain/types";

export interface RuntimeRegistryDetectionEntry {
  readonly id: WorkerRuntime;
  readonly capabilities: RuntimeCapabilities | null;
}

export interface RuntimeRegistry {
  register(adapter: RuntimeAdapter): void;
  get(id: WorkerRuntime): RuntimeAdapter;
  list(): readonly RuntimeAdapter[];
  detectAvailable(): Promise<readonly RuntimeRegistryDetectionEntry[]>;
}

export class InMemoryRuntimeRegistry implements RuntimeRegistry {
  private readonly adapters = new Map<WorkerRuntime, RuntimeAdapter>();

  public register(adapter: RuntimeAdapter): void {
    if (this.adapters.has(adapter.id)) {
      throw new Error(`Runtime adapter already registered for id "${adapter.id}".`);
    }
    this.adapters.set(adapter.id, adapter);
  }

  public get(id: WorkerRuntime): RuntimeAdapter {
    const adapter = this.adapters.get(id);
    if (adapter === undefined) {
      throw new Error(`No runtime adapter registered for id "${id}".`);
    }
    return adapter;
  }

  public list(): readonly RuntimeAdapter[] {
    return Array.from(this.adapters.values());
  }

  public async detectAvailable(): Promise<readonly RuntimeRegistryDetectionEntry[]> {
    const adapters = this.list();

    const entries = await Promise.all(
      adapters.map(async (adapter): Promise<RuntimeRegistryDetectionEntry> => {
        const capabilities = await safeDetect(adapter);
        return { id: adapter.id, capabilities };
      })
    );

    return entries;
  }
}

async function safeDetect(adapter: RuntimeAdapter): Promise<RuntimeCapabilities | null> {
  try {
    return await adapter.detect();
  } catch (error) {
    console.error(`[runtime-registry] detect() threw for adapter "${adapter.id}"`, error);
    return null;
  }
}
