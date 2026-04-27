import { existsSync } from "node:fs";
import { mkdir, readFile, rename, writeFile } from "node:fs/promises";
import path from "node:path";
import { createRequire } from "node:module";

import type { Database, SqlJsStatic } from "sql.js";

import { LocalAppDataPathResolver } from "../platform/localAppDataPathResolver";
import {
  CATALOG_DB_MIGRATIONS,
  CATALOG_DB_SCHEMA_META_SELECT,
  CATALOG_DB_SCHEMA_META_UPSERT,
  CATALOG_DB_SCHEMA_VERSION
} from "@andromeda/shared/db/schema";
import { andromedaAppDataPolicy } from "@andromeda/shared/platform/appDataPolicy";

const CATALOG_DB_FILENAME = "catalog.db";
const CATALOG_REALM = "project-catalog" as const;

let cachedSqlJs: SqlJsStatic | null = null;

function resolveSqlJsDistDirectory(): string {
  const localRequire = createRequire(import.meta.url);
  try {
    const mainPath = localRequire.resolve("sql.js");
    return path.dirname(mainPath);
  } catch (error) {
    console.error(
      "sqliteBootstrap: sql.js main resolve failed; falling back to package.json",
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

export type DatabaseHealthReport =
  | { readonly healthy: true }
  | {
      readonly healthy: false;
      readonly reason: "corrupted";
      readonly recoveredFrom: string;
      readonly integrityCheckOutput: string;
    };

export class IncompatibleDatabaseSchemaError extends Error {
  public constructor(
    public readonly databaseLabel: string,
    public readonly filePath: string,
    public readonly recordedVersion: number,
    public readonly currentVersion: number
  ) {
    super(
      `Refusing to open ${databaseLabel} at ${filePath}: on-disk schema ` +
        `version ${recordedVersion} is newer than current binary version ` +
        `${currentVersion}. Upgrade the application or restore an older backup.`
    );
    this.name = "IncompatibleDatabaseSchemaError";
  }
}

export interface CatalogDatabaseHandle {
  readonly db: Database;
  readonly filePath: string;
  readonly healthReport: DatabaseHealthReport;
  persist(): Promise<void>;
  close(): void;
}

export interface CatalogDatabaseBootstrapOptions {
  readonly appDataPathResolver: LocalAppDataPathResolver;
  readonly databaseFilePath?: string;
}

function readRecordedSchemaVersion(db: Database): number | null {
  try {
    const result = db.exec(CATALOG_DB_SCHEMA_META_SELECT);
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

function applyCatalogMigrations(db: Database): void {
  try {
    db.run("BEGIN");
    for (const migration of CATALOG_DB_MIGRATIONS) {
      db.run(migration);
    }
    db.run(CATALOG_DB_SCHEMA_META_UPSERT, [
      CATALOG_DB_SCHEMA_VERSION,
      new Date().toISOString()
    ]);
    db.run("COMMIT");
  } catch (error) {
    try {
      db.run("ROLLBACK");
    } catch (rollbackError) {
      console.error(
        "sqliteBootstrap: rollback after migration failure also failed",
        rollbackError instanceof Error
          ? rollbackError.stack ?? rollbackError.message
          : rollbackError
      );
    }
    throw error;
  }
}

export async function bootstrapCatalogDatabase(
  options: CatalogDatabaseBootstrapOptions
): Promise<CatalogDatabaseHandle> {
  const realmDirectoryName = andromedaAppDataPolicy.realmDirectories[CATALOG_REALM];
  const realmPath = options.appDataPathResolver.resolveRealmPath(CATALOG_REALM);
  const databaseFilePath =
    options.databaseFilePath ?? path.join(realmPath, CATALOG_DB_FILENAME);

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
        `sqliteBootstrap: failed to read existing catalog database at ${databaseFilePath}; ` +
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
            "sqliteBootstrap: close after open failure also failed",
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
        `sqliteBootstrap: catalog database at ${databaseFilePath} failed integrity check`,
        { integrityCheckOutput: integrityOutput }
      );
      const archivedPath = `${databaseFilePath}.corrupt-${new Date()
        .toISOString()
        .replace(/[:.]/g, "-")}.bak`;
      try {
        await rename(databaseFilePath, archivedPath);
      } catch (archiveError) {
        console.error(
          `sqliteBootstrap: failed to archive corrupted catalog db ${databaseFilePath}`,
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
            "sqliteBootstrap: close of corrupted handle failed",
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
          "sqliteBootstrap: invariant violated — candidateDb null after passing integrity check"
        );
      }
      db = candidateDb;
      const recordedVersion = readRecordedSchemaVersion(db);
      if (
        recordedVersion !== null &&
        recordedVersion > CATALOG_DB_SCHEMA_VERSION
      ) {
        try {
          db.close();
        } catch (closeError) {
          console.error(
            "sqliteBootstrap: close on version-mismatch path failed",
            closeError instanceof Error
              ? closeError.stack ?? closeError.message
              : closeError
          );
        }
        throw new IncompatibleDatabaseSchemaError(
          "catalog database",
          databaseFilePath,
          recordedVersion,
          CATALOG_DB_SCHEMA_VERSION
        );
      }
    }
  } else {
    db = newDatabaseFromBytes(sqlJs, null);
  }

  try {
    applyCatalogMigrations(db);
  } catch (error) {
    console.error(
      `sqliteBootstrap: migration failure at ${databaseFilePath}`,
      error instanceof Error ? error.stack ?? error.message : error
    );
    try {
      db.close();
    } catch (closeError) {
      console.error(
        "sqliteBootstrap: close after migration failure also failed",
        closeError instanceof Error
          ? closeError.stack ?? closeError.message
          : closeError
      );
    }
    throw error;
  }

  const handle: CatalogDatabaseHandle = {
    db,
    filePath: databaseFilePath,
    healthReport,
    persist: async (): Promise<void> => {
      try {
        const exported = db.export();
        await writeFile(databaseFilePath, Buffer.from(exported));
      } catch (error) {
        console.error(
          `sqliteBootstrap: failed to persist catalog database to ${databaseFilePath}`,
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
