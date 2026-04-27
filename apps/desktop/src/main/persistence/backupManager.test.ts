import {
  existsSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  statSync,
  writeFileSync
} from "node:fs";
import path from "node:path";
import os from "node:os";

import { afterEach, beforeEach, describe, expect, it } from "vitest";

import { LocalAppDataPathResolver } from "../platform/localAppDataPathResolver";
import {
  bootstrapCatalogDatabase,
  bootstrapMemoryDatabase,
  type CatalogDatabaseHandle,
  type MemoryDatabaseHandle
} from "../db";
import { CATALOG_DB_SCHEMA_VERSION } from "@andromeda/shared/db";
import { MEMORY_DB_SCHEMA_VERSION } from "@andromeda/memory";

import {
  BackupImportError,
  BackupManager,
  type BackupManifest
} from "./backupManager";

let tmpRoot: string | null = null;
let exportRoot: string | null = null;

interface BootstrappedDatabases {
  readonly catalog: CatalogDatabaseHandle;
  readonly memory: MemoryDatabaseHandle;
}

async function bootstrapBoth(): Promise<BootstrappedDatabases> {
  if (tmpRoot === null) {
    throw new Error("tmpRoot not initialized");
  }
  const resolver = new LocalAppDataPathResolver(tmpRoot);
  const catalog = await bootstrapCatalogDatabase({
    appDataPathResolver: resolver
  });
  const memory = await bootstrapMemoryDatabase({
    appDataPathResolver: resolver
  });
  return { catalog, memory };
}

beforeEach(() => {
  tmpRoot = mkdtempSync(path.join(os.tmpdir(), "andromeda-backup-"));
  exportRoot = mkdtempSync(path.join(os.tmpdir(), "andromeda-backup-target-"));
});

afterEach(() => {
  if (tmpRoot !== null) {
    rmSync(tmpRoot, { recursive: true, force: true });
    tmpRoot = null;
  }
  if (exportRoot !== null) {
    rmSync(exportRoot, { recursive: true, force: true });
    exportRoot = null;
  }
});

describe("BackupManager.exportAll", () => {
  it("writes both db snapshots and a manifest with the current schema versions", async () => {
    if (exportRoot === null) {
      throw new Error("exportRoot not initialized");
    }
    const { catalog, memory } = await bootstrapBoth();
    try {
      const manager = new BackupManager(catalog.filePath, memory.filePath);
      const result = await manager.exportAll(exportRoot);

      expect(existsSync(result.manifestPath)).toBe(true);
      expect(existsSync(result.catalogPath)).toBe(true);
      expect(existsSync(result.memoryPath)).toBe(true);

      const manifest = JSON.parse(
        readFileSync(result.manifestPath, "utf8")
      ) as BackupManifest;
      expect(manifest.catalog.schemaVersion).toBe(CATALOG_DB_SCHEMA_VERSION);
      expect(manifest.memory.schemaVersion).toBe(MEMORY_DB_SCHEMA_VERSION);
      expect(manifest.catalog.fileName.startsWith("catalog-")).toBe(true);
      expect(manifest.memory.fileName.startsWith("memory-")).toBe(true);
      expect(typeof manifest.createdAt).toBe("string");
      expect(result.durationMs).toBeGreaterThanOrEqual(0);
    } finally {
      catalog.close();
      memory.close();
    }
  });

  it("records byte sizes that match the source files", async () => {
    if (exportRoot === null) {
      throw new Error("exportRoot not initialized");
    }
    const { catalog, memory } = await bootstrapBoth();
    try {
      const manager = new BackupManager(catalog.filePath, memory.filePath);
      const result = await manager.exportAll(exportRoot);

      const liveCatalogSize = statSync(catalog.filePath).size;
      const liveMemorySize = statSync(memory.filePath).size;
      expect(result.catalogByteSize).toBe(liveCatalogSize);
      expect(result.memoryByteSize).toBe(liveMemorySize);

      const manifest = JSON.parse(
        readFileSync(result.manifestPath, "utf8")
      ) as BackupManifest;
      expect(manifest.catalog.byteSize).toBe(liveCatalogSize);
      expect(manifest.memory.byteSize).toBe(liveMemorySize);
    } finally {
      catalog.close();
      memory.close();
    }
  });
});

describe("BackupManager.importAll", () => {
  it("atomically swaps live db files and leaves a .pre-import.bak alongside each", async () => {
    if (exportRoot === null) {
      throw new Error("exportRoot not initialized");
    }
    const { catalog, memory } = await bootstrapBoth();
    const catalogPath = catalog.filePath;
    const memoryPath = memory.filePath;

    // Insert a marker row, persist, then export. After export, mutate the
    // live DB further. After importAll, the live DB should match the export.
    catalog.db.run(
      "INSERT OR REPLACE INTO settings (key, value_json, updated_at) VALUES (?, ?, ?)",
      ["backup-test/marker", JSON.stringify("snapshot"), new Date().toISOString()]
    );
    await catalog.persist();

    const manager = new BackupManager(catalogPath, memoryPath);
    await manager.exportAll(exportRoot);

    // Mutate post-export so we can prove the import reverted state.
    catalog.db.run(
      "INSERT OR REPLACE INTO settings (key, value_json, updated_at) VALUES (?, ?, ?)",
      ["backup-test/marker", JSON.stringify("post-export"), new Date().toISOString()]
    );
    await catalog.persist();

    // Close handles so the file can be safely renamed by importAll.
    catalog.close();
    memory.close();

    const importResult = await manager.importAll(exportRoot);
    expect(importResult.catalogPath).toBe(catalogPath);
    expect(importResult.memoryPath).toBe(memoryPath);
    expect(existsSync(importResult.catalogPreImportBackup)).toBe(true);
    expect(existsSync(importResult.memoryPreImportBackup)).toBe(true);
    expect(importResult.catalogPreImportBackup).toBe(`${catalogPath}.pre-import.bak`);
    expect(importResult.memoryPreImportBackup).toBe(`${memoryPath}.pre-import.bak`);

    // Re-bootstrap and confirm the marker row is the snapshot value.
    const resolver = new LocalAppDataPathResolver(tmpRoot ?? "");
    const reopened = await bootstrapCatalogDatabase({
      appDataPathResolver: resolver
    });
    try {
      const result = reopened.db.exec(
        "SELECT value_json FROM settings WHERE key = ?",
        ["backup-test/marker"]
      );
      const firstRow = result[0]?.values[0];
      expect(firstRow).toBeDefined();
      if (firstRow !== undefined) {
        expect(String(firstRow[0])).toBe(JSON.stringify("snapshot"));
      }
    } finally {
      reopened.close();
    }
  });

  it("refuses on schema-version mismatch with a structured error", async () => {
    if (exportRoot === null) {
      throw new Error("exportRoot not initialized");
    }
    const { catalog, memory } = await bootstrapBoth();
    try {
      const manager = new BackupManager(catalog.filePath, memory.filePath);
      const result = await manager.exportAll(exportRoot);

      // Tamper with the manifest to simulate a snapshot from a future build.
      const manifest = JSON.parse(
        readFileSync(result.manifestPath, "utf8")
      ) as BackupManifest;
      const tampered: BackupManifest = {
        createdAt: manifest.createdAt,
        catalog: {
          fileName: manifest.catalog.fileName,
          schemaVersion: manifest.catalog.schemaVersion + 1,
          byteSize: manifest.catalog.byteSize
        },
        memory: manifest.memory
      };
      writeFileSync(result.manifestPath, JSON.stringify(tampered, null, 2), "utf8");

      let caught: unknown = null;
      try {
        await manager.importAll(exportRoot);
      } catch (error) {
        caught = error;
      }
      expect(caught).toBeInstanceOf(BackupImportError);
      if (caught instanceof BackupImportError) {
        expect(caught.reason).toBe("catalog-schema-mismatch");
      }
      // Live db files must still exist (un-swapped, no .pre-import.bak).
      expect(existsSync(catalog.filePath)).toBe(true);
      expect(existsSync(`${catalog.filePath}.pre-import.bak`)).toBe(false);
    } finally {
      catalog.close();
      memory.close();
    }
  });

  it("refuses when the manifest is missing", async () => {
    if (exportRoot === null) {
      throw new Error("exportRoot not initialized");
    }
    const { catalog, memory } = await bootstrapBoth();
    try {
      // exportRoot exists but has no manifest.json yet.
      const manager = new BackupManager(catalog.filePath, memory.filePath);
      let caught: unknown = null;
      try {
        await manager.importAll(exportRoot);
      } catch (error) {
        caught = error;
      }
      expect(caught).toBeInstanceOf(BackupImportError);
      if (caught instanceof BackupImportError) {
        expect(caught.reason).toBe("manifest-missing");
      }
    } finally {
      catalog.close();
      memory.close();
    }
  });

  it("roundtrip: export, mutate, import — state matches the export", async () => {
    if (exportRoot === null) {
      throw new Error("exportRoot not initialized");
    }
    const { catalog, memory } = await bootstrapBoth();
    const catalogPath = catalog.filePath;
    const memoryPath = memory.filePath;

    // Seed a deterministic row in catalog.settings before export.
    catalog.db.run(
      "INSERT OR REPLACE INTO settings (key, value_json, updated_at) VALUES (?, ?, ?)",
      [
        "backup-test/roundtrip",
        JSON.stringify({ version: "v1" }),
        new Date().toISOString()
      ]
    );
    // Seed a deterministic row in memory_nodes before export.
    memory.db.run(
      "INSERT OR REPLACE INTO memory_nodes (id, kind, created_at, freshness, payload_json, embedding_id) VALUES (?, ?, ?, ?, ?, ?)",
      [
        "rt-node",
        "summary",
        new Date().toISOString(),
        "fresh",
        JSON.stringify({ marker: "v1" }),
        null
      ]
    );
    await catalog.persist();
    await memory.persist();

    const manager = new BackupManager(catalogPath, memoryPath);
    await manager.exportAll(exportRoot);

    // Mutate both DBs after export.
    catalog.db.run(
      "INSERT OR REPLACE INTO settings (key, value_json, updated_at) VALUES (?, ?, ?)",
      [
        "backup-test/roundtrip",
        JSON.stringify({ version: "v2" }),
        new Date().toISOString()
      ]
    );
    memory.db.run(
      "UPDATE memory_nodes SET payload_json = ? WHERE id = ?",
      [JSON.stringify({ marker: "v2" }), "rt-node"]
    );
    await catalog.persist();
    await memory.persist();

    catalog.close();
    memory.close();

    await manager.importAll(exportRoot);

    // Re-open and verify state matches v1 (the snapshot), not v2 (post-mutation).
    const resolver = new LocalAppDataPathResolver(tmpRoot ?? "");
    const reopenedCatalog = await bootstrapCatalogDatabase({
      appDataPathResolver: resolver
    });
    const reopenedMemory = await bootstrapMemoryDatabase({
      appDataPathResolver: resolver
    });
    try {
      const catalogResult = reopenedCatalog.db.exec(
        "SELECT value_json FROM settings WHERE key = ?",
        ["backup-test/roundtrip"]
      );
      const catalogRow = catalogResult[0]?.values[0];
      expect(catalogRow).toBeDefined();
      if (catalogRow !== undefined) {
        const decoded = JSON.parse(String(catalogRow[0])) as { version: string };
        expect(decoded.version).toBe("v1");
      }

      const memoryResult = reopenedMemory.db.exec(
        "SELECT payload_json FROM memory_nodes WHERE id = ?",
        ["rt-node"]
      );
      const memoryRow = memoryResult[0]?.values[0];
      expect(memoryRow).toBeDefined();
      if (memoryRow !== undefined) {
        const decoded = JSON.parse(String(memoryRow[0])) as { marker: string };
        expect(decoded.marker).toBe("v1");
      }
    } finally {
      reopenedCatalog.close();
      reopenedMemory.close();
    }
  });
});
