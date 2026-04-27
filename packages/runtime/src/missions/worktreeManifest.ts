import { mkdir, readFile, writeFile } from "node:fs/promises";
import path from "node:path";

import type { FilesystemRealm } from "@andromeda/shared/domain/types";

/**
 * On-disk shape for the `mission-worktree` manifest. Stored under app-data so the
 * actual git worktrees can live next to the project repo (where `git worktree add`
 * requires them) while the mapping mission -> worktree path remains durable.
 *
 * Manifest version is reserved for future migrations; readers must treat unknown
 * versions as empty rather than corrupt.
 */
export interface WorktreeManifestRecord {
  readonly missionId: string;
  readonly worktreePath: string;
  readonly projectRepoPath: string;
  readonly branch: string;
  readonly createdAt: string;
}

interface WorktreeManifestFile {
  readonly version: 1;
  readonly records: readonly WorktreeManifestRecord[];
}

const MANIFEST_FILENAME = "manifest.json";

export interface WorktreeManifestRootResolver {
  resolveRealmPath(realm: FilesystemRealm, ...segments: readonly string[]): string;
}

export class WorktreeManifest {
  public constructor(private readonly resolver: WorktreeManifestRootResolver) {}

  public async readAll(): Promise<readonly WorktreeManifestRecord[]> {
    const filePath = this.manifestPath();
    try {
      const raw = await readFile(filePath, "utf8");
      const parsed = JSON.parse(raw) as Partial<WorktreeManifestFile>;
      if (parsed.version !== 1 || !Array.isArray(parsed.records)) {
        return [];
      }
      return parsed.records;
    } catch (error) {
      if (isNodeFsErrorWithCode(error) && error.code === "ENOENT") {
        return [];
      }
      console.error(`worktreeManifest: failed to read manifest at ${filePath}`, error);
      return [];
    }
  }

  public async upsert(record: WorktreeManifestRecord): Promise<void> {
    const existing = await this.readAll();
    const filtered = existing.filter((entry) => entry.missionId !== record.missionId);
    const next = [...filtered, record];
    await this.writeAll(next);
  }

  public async remove(missionId: string): Promise<WorktreeManifestRecord | null> {
    const existing = await this.readAll();
    const target = existing.find((entry) => entry.missionId === missionId);
    if (target === undefined) {
      return null;
    }
    const next = existing.filter((entry) => entry.missionId !== missionId);
    await this.writeAll(next);
    return target;
  }

  public async find(missionId: string): Promise<WorktreeManifestRecord | null> {
    const all = await this.readAll();
    return all.find((entry) => entry.missionId === missionId) ?? null;
  }

  private manifestPath(): string {
    return this.resolver.resolveRealmPath("mission-worktree", MANIFEST_FILENAME);
  }

  private async writeAll(records: readonly WorktreeManifestRecord[]): Promise<void> {
    const filePath = this.manifestPath();
    await mkdir(path.dirname(filePath), { recursive: true });
    const file: WorktreeManifestFile = { version: 1, records };
    await writeFile(filePath, JSON.stringify(file, null, 2), "utf8");
  }
}

interface NodeFsError extends Error {
  readonly code: string;
}

function isNodeFsErrorWithCode(error: unknown): error is NodeFsError {
  return (
    error instanceof Error &&
    typeof (error as { code?: unknown }).code === "string"
  );
}
