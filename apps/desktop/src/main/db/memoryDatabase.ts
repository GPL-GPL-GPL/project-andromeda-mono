import { existsSync } from "node:fs";
import { mkdir, readFile, rename, writeFile } from "node:fs/promises";
import path from "node:path";
import { createRequire } from "node:module";

import type { Database, SqlJsStatic } from "sql.js";

import {
  applyMemoryMigrations,
  MEMORY_DB_SCHEMA_META_SELECT,
  MEMORY_DB_SCHEMA_VERSION
} from "@andromeda/memory";
import { andromedaAppDataPolicy } from "@andromeda/shared/platform/appDataPolicy";

import { LocalAppDataPathResolver } from "../platform/localAppDataPathResolver";

import {
  IncompatibleDatabaseSchemaError,
  type DatabaseHealthReport
} from "./sqliteBootstrap";

const MEMORY_DB_FILENAME = "memory.db";
const MEMORY_REALM = "memory-graph" as const;

let cachedSqlJs: SqlJsStatic | null = null;

function resolveSqlJsDistDirectory(): string {
  const localRequire = createRequire(import.meta.url);
  try {
    const mainPath = localRequire.resolve("sql.js");
    return path.dirname(mainPath);
  } catch (error) {
    console.error(
      "memoryDatabase: sql.js main resolve failed; falling back to package.json",
      error instanceof Error ? error.stack ?? error.message : error
    );
    const packageJsonPath = localRequire.resolve("sql.js/package.json");
    return path.join(path.dirname(packageJsonPath), "dist");
  }
}

async function loadSqlJs(): Promise<SqlJsStatic> {
  if (cachedSqlJs !== null) {
    return cachedSqlJs;
  }

  const localRequire = createRequire(import.meta.url);
  const initSqlJs = localRequire("sql.js") as (
    config?: { readonly locateFile?: (file: string) => string }
  ) => Promise<SqlJsStatic>;
  const distDirectory = resolveSqlJsDistDirectory();

  const sqlJs = await initSqlJs({
    locateFile: (file: string): string => path.join(distDirectory, file)
  });

  cachedSqlJs = sqlJs;
  return sqlJs;
}

export interface MemoryDatabaseHandle {
  readonly db: Database;
  readonly filePath: string;
  readonly healthReport: DatabaseHealthReport;
  persist(): Promise<void>;
  close(): void;
}

export interface MemoryDatabaseBootstrapOptions {
  readonly appDataPathResolver: LocalAppDataPathResolver;
  readonly databaseFilePath?: string;
}

function readRecordedMemorySchemaVersion(db: Database): number | null {
  try {
    const result = db.exec(MEMORY_DB_SCHEMA_META_SELECT);
    const first = result[0];
    if (first === undefined) {
      return null;
    }
    const firstRow = first.values[0];
    if (firstRow === undefined) {
      return null;
    }
    const versionCell = firstRow[0];
    if (typeof versionCell !== "number") {
      return null;
    }
    return versionCell;
  } catch {
    return null;
  }
}

function runIntegrityCheck(db: Database): string {
  const result = db.exec("PRAGMA integrity_check");
  const first = result[0];
  if (first === undefined) {
    return "no integrity_check rows returned";
  }
  return first.values
    .map((row) => {
      const cell = row[0];
      return typeof cell === "string" ? cell : String(cell);
    })
    .join("\n");
}

function newDatabaseFromBytes(
  sqlJs: SqlJsStatic,
  bytes: Uint8Array | null
): Database {
  if (bytes === null) {
    return new sqlJs.Database();
  }
  return new sqlJs.Database(bytes);
}

export async function bootstrapMemoryDatabase(
  options: MemoryDatabaseBootstrapOptions
): Promise<MemoryDatabaseHandle> {
  const realmDirectoryName = andromedaAppDataPolicy.realmDirectories[MEMORY_REALM];
  const realmPath = options.appDataPathResolver.resolveRealmPath(MEMORY_REALM);
  const databaseFilePath =
    options.databaseFilePath ?? path.join(realmPath, MEMORY_DB_FILENAME);

  await mkdir(path.dirname(databaseFilePath), { recursive: true });

  const sqlJs = await loadSqlJs();

  let db: Database;
  let healthReport: DatabaseHealthReport = { healthy: true };

  if (existsSync(databaseFilePath)) {
    let existingBytes: Uint8Array;
    try {
      const buffer = await readFile(databaseFilePath);
      existingBytes = new Uint8Array(buffer);
    } catch (error) {
      console.error(
        `memoryDatabase: failed to read existing memory database at ${databaseFilePath}; ` +
          `realm=${realmDirectoryName}`,
        error instanceof Error ? error.stack ?? error.message : error
      );
      throw error;
    }

    let candidateDb: Database | null = null;
    let integrityOutput = "ok";
    let openFailed = false;
    try {
      candidateDb = newDatabaseFromBytes(sqlJs, existingBytes);
      integrityOutput = runIntegrityCheck(candidateDb);
    } catch (error) {
      openFailed = true;
      integrityOutput =
        error instanceof Error ? error.stack ?? error.message : String(error);
      if (candidateDb !== null) {
        try {
          candidateDb.close();
        } catch (closeError) {
          console.error(
            "memoryDatabase: close after open failure also failed",
            closeError instanceof Error
              ? closeError.stack ?? closeError.message
              : closeError
          );
        }
        candidateDb = null;
      }
    }

    if (openFailed || integrityOutput.trim() !== "ok") {
      console.error(
        `memoryDatabase: memory database at ${databaseFilePath} failed integrity check`,
        { integrityCheckOutput: integrityOutput }
      );
      const archivedPath = `${databaseFilePath}.corrupt-${new Date()
        .toISOString()
        .replace(/[:.]/g, "-")}.bak`;
      try {
        await rename(databaseFilePath, archivedPath);
      } catch (archiveError) {
        console.error(
          `memoryDatabase: failed to archive corrupted memory db ${databaseFilePath}`,
          archiveError instanceof Error
            ? archiveError.stack ?? archiveError.message
            : archiveError
        );
        throw archiveError;
      }
      if (candidateDb !== null) {
        try {
          candidateDb.close();
        } catch (closeError) {
          console.error(
            "memoryDatabase: close of corrupted handle failed",
            closeError instanceof Error
              ? closeError.stack ?? closeError.message
              : closeError
          );
        }
      }
      db = newDatabaseFromBytes(sqlJs, null);
      healthReport = {
        healthy: false,
        reason: "corrupted",
        recoveredFrom: archivedPath,
        integrityCheckOutput: integrityOutput
      };
    } else {
      if (candidateDb === null) {
        throw new Error(
          "memoryDatabase: invariant violated — candidateDb null after passing integrity check"
        );
      }
      db = candidateDb;
      const recordedVersion = readRecordedMemorySchemaVersion(db);
      if (
        recordedVersion !== null &&
        recordedVersion > MEMORY_DB_SCHEMA_VERSION
      ) {
        try {
          db.close();
        } catch (closeError) {
          console.error(
            "memoryDatabase: close on version-mismatch path failed",
            closeError instanceof Error
              ? closeError.stack ?? closeError.message
              : closeError
          );
        }
        throw new IncompatibleDatabaseSchemaError(
          "memory database",
          databaseFilePath,
          recordedVersion,
          MEMORY_DB_SCHEMA_VERSION
        );
      }
    }
  } else {
    db = newDatabaseFromBytes(sqlJs, null);
  }

  try {
    applyMemoryMigrations(db);
  } catch (error) {
    console.error(
      `memoryDatabase: migration failure at ${databaseFilePath}`,
      error instanceof Error ? error.stack ?? error.message : error
    );
    try {
      db.close();
    } catch (closeError) {
      console.error(
        "memoryDatabase: secondary close failure during migration recovery",
        closeError instanceof Error
          ? closeError.stack ?? closeError.message
          : closeError
      );
    }
    throw error;
  }

  const handle: MemoryDatabaseHandle = {
    db,
    filePath: databaseFilePath,
    healthReport,
    persist: async (): Promise<void> => {
      try {
        const exported = db.export();
        await writeFile(databaseFilePath, Buffer.from(exported));
      } catch (error) {
        console.error(
          `memoryDatabase: failed to persist memory database to ${databaseFilePath}`,
          error instanceof Error ? error.stack ?? error.message : error
        );
        throw error;
      }
    },
    close: (): void => {
      db.close();
    }
  };

  await handle.persist();

  return handle;
}
