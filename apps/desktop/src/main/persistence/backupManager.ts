import {
  copyFile,
  mkdir,
  readFile,
  rename,
  stat,
  writeFile
} from "node:fs/promises";
import path from "node:path";

import { CATALOG_DB_SCHEMA_VERSION } from "@andromeda/shared/db";
import { MEMORY_DB_SCHEMA_VERSION } from "@andromeda/memory";

/**
 * Schema-version metadata recorded into the backup manifest. We snapshot both
 * databases' schema versions at export time so importer can refuse to swap a
 * snapshot from a newer build into an older one (or vice versa).
 */
export interface BackupManifest {
  readonly createdAt: string;
  readonly catalog: BackupFileEntry;
  readonly memory: BackupFileEntry;
}

export interface BackupFileEntry {
  readonly fileName: string;
  readonly schemaVersion: number;
  readonly byteSize: number;
}

/** Concrete files written by `exportAll`. */
export interface BackupExportResult {
  readonly manifestPath: string;
  readonly catalogPath: string;
  readonly memoryPath: string;
  readonly catalogByteSize: number;
  readonly memoryByteSize: number;
  readonly durationMs: number;
}

/**
 * Outcome of a successful import: the live db files have been atomically
 * swapped and the previous live files preserved as `.pre-import.bak`.
 */
export interface BackupImportResult {
  readonly catalogPath: string;
  readonly memoryPath: string;
  readonly catalogByteSize: number;
  readonly memoryByteSize: number;
  readonly catalogPreImportBackup: string;
  readonly memoryPreImportBackup: string;
  readonly durationMs: number;
}

/**
 * Structured failure mode for `importAll`. The import is refused without
 * touching the live db files when the manifest is missing/invalid or its
 * recorded schema versions do not equal the current binary's versions.
 */
export type BackupImportFailureReason =
  | "manifest-missing"
  | "manifest-invalid"
  | "catalog-schema-mismatch"
  | "memory-schema-mismatch"
  | "source-file-missing";

export class BackupImportError extends Error {
  public constructor(
    public readonly reason: BackupImportFailureReason,
    message: string,
    public readonly detail?: Readonly<Record<string, string | number>>
  ) {
    super(message);
    this.name = "BackupImportError";
  }
}

/** Filename used inside the export directory for the manifest file. */
const MANIFEST_FILENAME = "manifest.json";

/**
 * Convert an arbitrary `Date` into the timestamp segment we embed into export
 * filenames. Replaces colons + dots so the result is path-safe on Windows
 * (which forbids `:` in filenames).
 */
function formatExportTimestamp(now: Date): string {
  return now.toISOString().replace(/[:.]/g, "-");
}

/**
 * Persist databases via export/import. The manager itself is stateless;
 * callers pass in the live db file paths via the constructor and invoke
 * `exportAll` / `importAll` with a target/source directory each time.
 *
 * `exportAll` writes timestamped copies of both files plus a `manifest.json`.
 * `importAll` validates the manifest's schema versions match the current
 * binary's versions, then atomically swaps the live files: each live file is
 * first written as `<live>.tmp`, then the existing live file is renamed to
 * `<live>.pre-import.bak`, then the tmp file is renamed to `<live>`. The
 * caller is responsible for closing and re-opening any sql.js handles.
 */
export class BackupManager {
  public constructor(
    private readonly catalogDbPath: string,
    private readonly memoryDbPath: string
  ) {}

  /**
   * Snapshot both live db files into `targetDir` along with a manifest file.
   * Files are named `catalog-<ISO>.db` / `memory-<ISO>.db` so multiple
   * snapshots can coexist in the same target directory. Returns rich result
   * metadata (file paths, byte sizes, duration) for diagnostics.
   */
  public async exportAll(targetDir: string): Promise<BackupExportResult> {
    const start = Date.now();
    try {
      await mkdir(targetDir, { recursive: true });

      const timestamp = formatExportTimestamp(new Date());
      const catalogFileName = `catalog-${timestamp}.db`;
      const memoryFileName = `memory-${timestamp}.db`;
      const catalogTargetPath = path.join(targetDir, catalogFileName);
      const memoryTargetPath = path.join(targetDir, memoryFileName);
      const manifestPath = path.join(targetDir, MANIFEST_FILENAME);

      await copyFile(this.catalogDbPath, catalogTargetPath);
      await copyFile(this.memoryDbPath, memoryTargetPath);

      const [catalogStat, memoryStat] = await Promise.all([
        stat(catalogTargetPath),
        stat(memoryTargetPath)
      ]);

      const manifest: BackupManifest = {
        createdAt: new Date().toISOString(),
        catalog: {
          fileName: catalogFileName,
          schemaVersion: CATALOG_DB_SCHEMA_VERSION,
          byteSize: catalogStat.size
        },
        memory: {
          fileName: memoryFileName,
          schemaVersion: MEMORY_DB_SCHEMA_VERSION,
          byteSize: memoryStat.size
        }
      };
      await writeFile(manifestPath, JSON.stringify(manifest, null, 2), "utf8");

      return {
        manifestPath,
        catalogPath: catalogTargetPath,
        memoryPath: memoryTargetPath,
        catalogByteSize: catalogStat.size,
        memoryByteSize: memoryStat.size,
        durationMs: Date.now() - start
      };
    } catch (error) {
      console.error(
        `BackupManager.exportAll: export to ${targetDir} failed`,
        error instanceof Error ? error.stack ?? error.message : error
      );
      throw error;
    }
  }

  /**
   * Validate the manifest at `sourceDir/manifest.json` and atomically swap
   * the snapshot files into place. Refuses on schema-version mismatch with a
   * structured error indicating which database is incompatible.
   *
   * Atomic swap protocol per file:
   *   1. Copy snapshot to `<live>.tmp`.
   *   2. Rename `<live>` to `<live>.pre-import.bak` (overwrites any prior).
   *   3. Rename `<live>.tmp` to `<live>`.
   *
   * Caller must close any open sql.js handles before invoking and re-open
   * them afterwards.
   */
  public async importAll(sourceDir: string): Promise<BackupImportResult> {
    const start = Date.now();
    const manifestPath = path.join(sourceDir, MANIFEST_FILENAME);

    let manifestText: string;
    try {
      manifestText = await readFile(manifestPath, "utf8");
    } catch (error) {
      const code =
        error !== null && typeof error === "object" && "code" in error
          ? (error as { code?: string }).code
          : undefined;
      if (code === "ENOENT") {
        throw new BackupImportError(
          "manifest-missing",
          `BackupManager.importAll: manifest not found at ${manifestPath}`,
          { manifestPath }
        );
      }
      console.error(
        `BackupManager.importAll: failed to read manifest at ${manifestPath}`,
        error instanceof Error ? error.stack ?? error.message : error
      );
      throw error;
    }

    let manifest: BackupManifest;
    try {
      manifest = parseManifest(manifestText);
    } catch (error) {
      throw new BackupImportError(
        "manifest-invalid",
        `BackupManager.importAll: manifest at ${manifestPath} is not valid: ` +
          (error instanceof Error ? error.message : String(error)),
        { manifestPath }
      );
    }

    if (manifest.catalog.schemaVersion !== CATALOG_DB_SCHEMA_VERSION) {
      throw new BackupImportError(
        "catalog-schema-mismatch",
        `BackupManager.importAll: catalog schema version mismatch ` +
          `(snapshot=${manifest.catalog.schemaVersion}, current=${CATALOG_DB_SCHEMA_VERSION})`,
        {
          snapshotVersion: manifest.catalog.schemaVersion,
          currentVersion: CATALOG_DB_SCHEMA_VERSION
        }
      );
    }
    if (manifest.memory.schemaVersion !== MEMORY_DB_SCHEMA_VERSION) {
      throw new BackupImportError(
        "memory-schema-mismatch",
        `BackupManager.importAll: memory schema version mismatch ` +
          `(snapshot=${manifest.memory.schemaVersion}, current=${MEMORY_DB_SCHEMA_VERSION})`,
        {
          snapshotVersion: manifest.memory.schemaVersion,
          currentVersion: MEMORY_DB_SCHEMA_VERSION
        }
      );
    }

    const catalogSourcePath = path.join(sourceDir, manifest.catalog.fileName);
    const memorySourcePath = path.join(sourceDir, manifest.memory.fileName);

    try {
      await Promise.all([stat(catalogSourcePath), stat(memorySourcePath)]);
    } catch (error) {
      throw new BackupImportError(
        "source-file-missing",
        `BackupManager.importAll: snapshot file referenced by manifest not found in ${sourceDir}`,
        { catalogSourcePath, memorySourcePath }
      );
    }

    try {
      await mkdir(path.dirname(this.catalogDbPath), { recursive: true });
      await mkdir(path.dirname(this.memoryDbPath), { recursive: true });

      const catalogPreImportBackup = `${this.catalogDbPath}.pre-import.bak`;
      const memoryPreImportBackup = `${this.memoryDbPath}.pre-import.bak`;

      await this.atomicSwap(
        catalogSourcePath,
        this.catalogDbPath,
        catalogPreImportBackup
      );
      await this.atomicSwap(
        memorySourcePath,
        this.memoryDbPath,
        memoryPreImportBackup
      );

      const [catalogStat, memoryStat] = await Promise.all([
        stat(this.catalogDbPath),
        stat(this.memoryDbPath)
      ]);

      return {
        catalogPath: this.catalogDbPath,
        memoryPath: this.memoryDbPath,
        catalogByteSize: catalogStat.size,
        memoryByteSize: memoryStat.size,
        catalogPreImportBackup,
        memoryPreImportBackup,
        durationMs: Date.now() - start
      };
    } catch (error) {
      console.error(
        `BackupManager.importAll: failed to swap files from ${sourceDir}`,
        error instanceof Error ? error.stack ?? error.message : error
      );
      throw error;
    }
  }

  /**
   * Atomic-swap one file: copy `source` to `<target>.tmp`, rename existing
   * `target` to `preImportBackup` (if it exists), rename `<target>.tmp` to
   * `target`. The temp file lives in the same directory as the live target
   * so the final rename is a same-volume operation (atomic on POSIX, near-
   * atomic on NTFS).
   */
  private async atomicSwap(
    source: string,
    target: string,
    preImportBackup: string
  ): Promise<void> {
    const tempPath = `${target}.tmp`;
    await copyFile(source, tempPath);

    try {
      await rename(target, preImportBackup);
    } catch (error) {
      const code =
        error !== null && typeof error === "object" && "code" in error
          ? (error as { code?: string }).code
          : undefined;
      // ENOENT means there was no live target yet — first import is fine.
      if (code !== "ENOENT") {
        // Clean up the staged tmp file before propagating so we don't leak it.
        try {
          await rename(tempPath, `${tempPath}.cleanup`);
        } catch {
          // best effort
        }
        throw error;
      }
    }

    await rename(tempPath, target);
  }
}

function parseManifest(raw: string): BackupManifest {
  const decoded = JSON.parse(raw) as unknown;
  if (decoded === null || typeof decoded !== "object") {
    throw new Error("manifest is not an object");
  }
  const candidate = decoded as Record<string, unknown>;

  const createdAt = candidate["createdAt"];
  if (typeof createdAt !== "string") {
    throw new Error("manifest.createdAt missing or not a string");
  }
  const catalog = parseFileEntry(candidate["catalog"], "catalog");
  const memory = parseFileEntry(candidate["memory"], "memory");

  return { createdAt, catalog, memory };
}

function parseFileEntry(raw: unknown, label: string): BackupFileEntry {
  if (raw === null || typeof raw !== "object") {
    throw new Error(`manifest.${label} is not an object`);
  }
  const candidate = raw as Record<string, unknown>;

  const fileName = candidate["fileName"];
  const schemaVersion = candidate["schemaVersion"];
  const byteSize = candidate["byteSize"];

  if (typeof fileName !== "string" || fileName.length === 0) {
    throw new Error(`manifest.${label}.fileName missing or empty`);
  }
  if (typeof schemaVersion !== "number" || !Number.isInteger(schemaVersion)) {
    throw new Error(`manifest.${label}.schemaVersion must be an integer`);
  }
  if (typeof byteSize !== "number" || byteSize < 0) {
    throw new Error(`manifest.${label}.byteSize must be a non-negative number`);
  }

  return { fileName, schemaVersion, byteSize };
}
