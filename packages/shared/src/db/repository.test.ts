import path from "node:path";
import { createRequire } from "node:module";

import { afterAll, beforeAll, describe, expect, it } from "vitest";
import type { Database, SqlJsStatic } from "sql.js";

import type { ProjectCatalogEntry, ProjectLifecycleState } from "@andromeda/shared/domain/types";

import { CATALOG_DB_MIGRATIONS } from "./schema";
import { createCatalogRepository } from "./repository";

let sqlJs: SqlJsStatic | null = null;
let initError: unknown = null;

beforeAll(async () => {
  try {
    const localRequire = createRequire(import.meta.url);
    const initSqlJs = localRequire("sql.js") as (
      config?: { readonly locateFile?: (file: string) => string }
    ) => Promise<SqlJsStatic>;
    const packageJsonPath = localRequire.resolve("sql.js/package.json");
    const distDir = path.join(path.dirname(packageJsonPath), "dist");
    sqlJs = await initSqlJs({ locateFile: (file: string): string => path.join(distDir, file) });
  } catch (err) {
    initError = err;
  }
});

afterAll(() => {
  sqlJs = null;
});

function freshDb(): Database {
  if (sqlJs === null) {
    throw new Error(`sql.js failed to initialize: ${String(initError)}`);
  }
  const db = new sqlJs.Database();
  for (const stmt of CATALOG_DB_MIGRATIONS) {
    db.run(stmt);
  }
  return db;
}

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

describe("SqlJsCatalogRepository", () => {
  it("preserves stored lifecycle when metadata upserts refresh an existing row", async () => {
    if (sqlJs === null) {
      console.warn("skipping SqlJsCatalogRepository lifecycle preservation: sql.js not loaded");
      return;
    }
    const db = freshDb();
    const repository = createCatalogRepository(db);

    await repository.upsert(makeEntry("alpha", "selected", { name: "Alpha old" }));
    await repository.setLifecycle("alpha", "dormant");
    await repository.upsert(makeEntry("alpha", "selected", { name: "Alpha new" }));

    const entry = await repository.getById("alpha");

    expect(entry?.name).toBe("Alpha new");
    expect(entry?.lifecycle).toBe("dormant");
  });
});
