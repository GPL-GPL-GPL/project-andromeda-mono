import { randomUUID } from "node:crypto";

import { createProjectScanner, type ProjectScanner } from "./scanner";
import type {
  CatalogRepository,
  ScanRepository
} from "@andromeda/shared/db/repository";
import type { ProjectCatalogEntry } from "@andromeda/shared/domain/types";

export type CatalogRefreshProgress =
  | {
      readonly kind: "started";
      readonly root: string;
      readonly scanId: string;
      readonly startedAt: string;
    }
  | {
      readonly kind: "project-scanned";
      readonly entry: ProjectCatalogEntry;
      readonly index: number;
      readonly total: number;
    }
  | {
      readonly kind: "complete";
      readonly scanId: string;
      readonly durationMs: number;
      readonly projectCount: number;
      readonly completedAt: string;
      readonly entries: readonly ProjectCatalogEntry[];
    };

export interface CatalogRefreshOptions {
  readonly excludeRealmDirectories?: readonly string[];
  readonly maxDepth?: number;
  /**
   * Override the scan id (test seam). When unset, a UUID is generated so the
   * scan/scan_entries rows can be correlated.
   */
  readonly scanId?: string;
}

export interface CatalogRefreshService {
  refresh(
    root: string,
    options?: CatalogRefreshOptions
  ): AsyncIterable<CatalogRefreshProgress>;
}

export interface CatalogRefreshDependencies {
  readonly scanner: ProjectScanner;
  readonly catalogRepository: CatalogRepository;
  readonly scanRepository: ScanRepository;
}

class DefaultCatalogRefreshService implements CatalogRefreshService {
  public constructor(private readonly dependencies: CatalogRefreshDependencies) {}

  public refresh(
    root: string,
    options?: CatalogRefreshOptions
  ): AsyncIterable<CatalogRefreshProgress> {
    const generator = this.run(root, options);
    return {
      [Symbol.asyncIterator](): AsyncIterator<CatalogRefreshProgress> {
        return generator;
      }
    };
  }

  private async *run(
    root: string,
    options?: CatalogRefreshOptions
  ): AsyncGenerator<CatalogRefreshProgress, void, void> {
    const scanId = options?.scanId ?? randomUUID();
    const startedAtIso = new Date().toISOString();
    const startedAtMs = Date.now();

    yield {
      kind: "started",
      root,
      scanId,
      startedAt: startedAtIso
    };

    try {
      await this.dependencies.scanRepository.recordScanStart({
        id: scanId,
        root,
        startedAt: startedAtIso,
        status: "running"
      });
    } catch (error) {
      console.error(
        `catalogRefreshService: failed to record scan start for scanId=${scanId} root=${root}`,
        error
      );
      throw error;
    }

    let scannedEntries: readonly ProjectCatalogEntry[];
    try {
      const scannerOptions =
        options?.excludeRealmDirectories !== undefined || options?.maxDepth !== undefined
          ? {
              root,
              excludeRealmDirectories: options.excludeRealmDirectories ?? [],
              ...(options?.maxDepth !== undefined ? { maxDepth: options.maxDepth } : {})
            }
          : undefined;
      scannedEntries =
        scannerOptions !== undefined
          ? await this.dependencies.scanner.scan(root, scannerOptions)
          : await this.dependencies.scanner.scan(root);
    } catch (error) {
      console.error(
        `catalogRefreshService: scanner failed for scanId=${scanId} root=${root}`,
        error
      );
      throw error;
    }

    const total = scannedEntries.length;
    const effectiveEntries: ProjectCatalogEntry[] = [];
    for (let index = 0; index < total; index += 1) {
      const scannedEntry = scannedEntries[index] as ProjectCatalogEntry;
      const snapshotAtIso = new Date().toISOString();

      try {
        const existingEntry = await this.dependencies.catalogRepository.getById(scannedEntry.id);
        const entry: ProjectCatalogEntry =
          existingEntry === null
            ? scannedEntry
            : { ...scannedEntry, lifecycle: existingEntry.lifecycle };
        await this.dependencies.catalogRepository.upsert(entry);
        await this.dependencies.scanRepository.recordScanEntry({
          scanId,
          projectId: entry.id,
          entrySnapshot: entry,
          snapshotAt: snapshotAtIso
        });
        effectiveEntries.push(entry);
        yield {
          kind: "project-scanned",
          entry,
          index,
          total
        };
      } catch (error) {
        console.error(
          `catalogRefreshService: failed to persist entry ${scannedEntry.id} for scanId=${scanId}`,
          error
        );
        throw error;
      }
    }

    const completedAtIso = new Date().toISOString();
    const durationMs = Date.now() - startedAtMs;

    try {
      await this.dependencies.scanRepository.recordScanComplete(
        scanId,
        completedAtIso,
        durationMs,
        total
      );
    } catch (error) {
      console.error(
        `catalogRefreshService: failed to record scan completion for scanId=${scanId}`,
        error
      );
      throw error;
    }

    yield {
      kind: "complete",
      scanId,
      durationMs,
      projectCount: total,
      completedAt: completedAtIso,
      entries: effectiveEntries
    };
  }
}

export function createCatalogRefreshService(
  dependencies: CatalogRefreshDependencies
): CatalogRefreshService {
  return new DefaultCatalogRefreshService(dependencies);
}

export function createDefaultCatalogRefreshService(
  catalogRepository: CatalogRepository,
  scanRepository: ScanRepository
): CatalogRefreshService {
  return new DefaultCatalogRefreshService({
    scanner: createProjectScanner(),
    catalogRepository,
    scanRepository
  });
}
