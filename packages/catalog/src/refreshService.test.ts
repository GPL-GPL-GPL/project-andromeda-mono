import { describe, expect, it } from "vitest";

import type {
  CatalogListOptions,
  CatalogRepository,
  ScanEntrySnapshot,
  ScanRecord,
  ScanRepository
} from "@andromeda/shared/db/repository";
import type {
  ProjectCatalogEntry,
  ProjectLifecycleState
} from "@andromeda/shared/domain/types";

import { createCatalogRefreshService, type CatalogRefreshProgress } from "./refreshService";
import type { ProjectScanner, ScannerOptions } from "./scanner";

function makeEntry(
  id: string,
  lifecycle: ProjectLifecycleState,
  overrides: Partial<ProjectCatalogEntry> = {}
): ProjectCatalogEntry {
  return {
    id,
    name: overrides.name ?? id,
    absolutePath: overrides.absolutePath ?? `/tmp/${id}`,
    stack: overrides.stack ?? { languages: [], frameworks: [], packageManagers: [], runtimes: [] },
    gitState: overrides.gitState ?? {
      branch: null,
      remoteUrl: null,
      hasUncommittedChanges: false,
      aheadBy: 0,
      behindBy: 0
    },
    metrics: overrides.metrics ?? {
      linesOfCode: 0,
      fileCount: 0,
      lastScannedAt: "1970-01-01T00:00:00.000Z",
      linesByLanguage: {}
    },
    readmeSummary: overrides.readmeSummary ?? null,
    devActions: overrides.devActions ?? [],
    localUrls: overrides.localUrls ?? [],
    lifecycle
  };
}

class StaticProjectScanner implements ProjectScanner {
  public constructor(private readonly entries: readonly ProjectCatalogEntry[]) {}

  public async scan(root: string, options?: ScannerOptions): Promise<readonly ProjectCatalogEntry[]> {
    void root;
    void options;
    return this.entries;
  }
}

class InMemoryCatalogRepository implements CatalogRepository {
  private readonly entries = new Map<string, ProjectCatalogEntry>();

  public constructor(entries: readonly ProjectCatalogEntry[] = []) {
    for (const entry of entries) {
      this.entries.set(entry.id, entry);
    }
  }

  public async upsert(entry: ProjectCatalogEntry): Promise<void> {
    this.entries.set(entry.id, entry);
  }

  public async getById(projectId: string): Promise<ProjectCatalogEntry | null> {
    return this.entries.get(projectId) ?? null;
  }

  public async getByPath(absolutePath: string): Promise<ProjectCatalogEntry | null> {
    for (const entry of this.entries.values()) {
      if (entry.absolutePath === absolutePath) {
        return entry;
      }
    }
    return null;
  }

  public async list(options?: CatalogListOptions): Promise<readonly ProjectCatalogEntry[]> {
    const entries = Array.from(this.entries.values());
    return options?.lifecycle === undefined
      ? entries
      : entries.filter((entry) => entry.lifecycle === options.lifecycle);
  }

  public async delete(projectId: string): Promise<void> {
    this.entries.delete(projectId);
  }

  public async setLifecycle(
    projectId: string,
    lifecycle: ProjectLifecycleState
  ): Promise<void> {
    const current = this.entries.get(projectId);
    if (current !== undefined) {
      this.entries.set(projectId, { ...current, lifecycle });
    }
  }
}

class RecordingScanRepository implements ScanRepository {
  public readonly snapshots: ScanEntrySnapshot[] = [];
  private readonly scans: ScanRecord[] = [];

  public async recordScanStart(
    record: Omit<ScanRecord, "completedAt" | "durationMs" | "entryCount">
  ): Promise<void> {
    this.scans.push({ ...record, completedAt: null, durationMs: null, entryCount: null });
  }

  public async recordScanComplete(
    scanId: string,
    completedAt: string,
    durationMs: number,
    entryCount: number
  ): Promise<void> {
    const index = this.scans.findIndex((scan) => scan.id === scanId);
    if (index >= 0) {
      this.scans[index] = {
        ...(this.scans[index] as ScanRecord),
        completedAt,
        durationMs,
        entryCount,
        status: "complete"
      };
    }
  }

  public async recordScanEntry(snapshot: ScanEntrySnapshot): Promise<void> {
    this.snapshots.push(snapshot);
  }

  public async listScans(limit?: number): Promise<readonly ScanRecord[]> {
    return limit === undefined ? this.scans : this.scans.slice(0, limit);
  }

  public async listScanEntries(scanId: string): Promise<readonly ScanEntrySnapshot[]> {
    return this.snapshots.filter((snapshot) => snapshot.scanId === scanId);
  }
}

async function collect<T>(iterable: AsyncIterable<T>): Promise<T[]> {
  const items: T[] = [];
  for await (const item of iterable) {
    items.push(item);
  }
  return items;
}

function completeEvent(
  progress: readonly CatalogRefreshProgress[]
): Extract<CatalogRefreshProgress, { readonly kind: "complete" }> {
  const complete = progress.find((event) => event.kind === "complete");
  if (complete === undefined || complete.kind !== "complete") {
    throw new Error("expected complete refresh event");
  }
  return complete;
}

describe("CatalogRefreshService", () => {
  it("preserves stored lifecycle while refreshing scanned metadata", async () => {
    const catalog = new InMemoryCatalogRepository([
      makeEntry("selected-project", "selected", { name: "Selected old" }),
      makeEntry("pinned-project", "pinned", { name: "Pinned old" }),
      makeEntry("dormant-project", "dormant", { name: "Dormant old" })
    ]);
    const scanRepository = new RecordingScanRepository();
    const service = createCatalogRefreshService({
      scanner: new StaticProjectScanner([
        makeEntry("selected-project", "dormant", { name: "Selected new" }),
        makeEntry("pinned-project", "dormant", { name: "Pinned new" }),
        makeEntry("dormant-project", "selected", { name: "Dormant new" }),
        makeEntry("new-project", "dormant", { name: "New project" })
      ]),
      catalogRepository: catalog,
      scanRepository
    });

    const progress = await collect(service.refresh("/tmp/projects", { scanId: "scan-1" }));
    const complete = completeEvent(progress);

    expect(complete.entries.map((entry) => [entry.id, entry.lifecycle])).toEqual([
      ["selected-project", "selected"],
      ["pinned-project", "pinned"],
      ["dormant-project", "dormant"],
      ["new-project", "dormant"]
    ]);
    expect((await catalog.getById("selected-project"))?.name).toBe("Selected new");
    expect((await catalog.getById("selected-project"))?.lifecycle).toBe("selected");
    expect((await catalog.getById("new-project"))?.lifecycle).toBe("dormant");
    expect(scanRepository.snapshots.map((snapshot) => [
      snapshot.projectId,
      snapshot.entrySnapshot.lifecycle
    ])).toEqual([
      ["selected-project", "selected"],
      ["pinned-project", "pinned"],
      ["dormant-project", "dormant"],
      ["new-project", "dormant"]
    ]);
  });
});
