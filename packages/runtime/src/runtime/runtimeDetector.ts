import type { RuntimeCapabilities, WorkerRuntime } from "@andromeda/shared/domain/types";

import type { RuntimeRegistry } from "./runtimeRegistry";

export interface RuntimeDetectionRecord {
  readonly id: WorkerRuntime;
  readonly capabilities: RuntimeCapabilities | null;
  readonly detectedAt: string;
}

export interface RuntimeDetector {
  detectAll(registry: RuntimeRegistry): Promise<readonly RuntimeDetectionRecord[]>;
}

export class ParallelRuntimeDetector implements RuntimeDetector {
  public async detectAll(registry: RuntimeRegistry): Promise<readonly RuntimeDetectionRecord[]> {
    const entries = await registry.detectAvailable();
    const detectedAt = new Date().toISOString();

    return entries.map((entry) => ({
      id: entry.id,
      capabilities: entry.capabilities,
      detectedAt
    }));
  }
}
