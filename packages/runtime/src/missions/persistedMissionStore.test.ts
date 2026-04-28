import path from "node:path";
import { createRequire } from "node:module";

import { afterAll, beforeAll, describe, expect, it } from "vitest";
import type { Database, SqlJsStatic } from "sql.js";

import { CATALOG_DB_MIGRATIONS } from "@andromeda/shared/db/schema";

import { SqlJsMissionStore } from "./persistedMissionStore";
import type { MissionCreateInput } from "./missionStore";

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

function requireSqlJs(): SqlJsStatic {
  if (sqlJs === null) {
    throw new Error(`sql.js failed to initialize: ${String(initError)}`);
  }
  return sqlJs;
}

function freshDb(): Database {
  const SQL = requireSqlJs();
  const db = new SQL.Database();
  for (const stmt of CATALOG_DB_MIGRATIONS) {
    db.run(stmt);
  }
  return db;
}

const baseInput: MissionCreateInput = {
  targetStarId: "star-1",
  prompt: "persist this mission",
  runtime: "andromeda-agent",
  role: "implementer",
  sandboxMode: "workspace-write",
  worktreePath: null
};

describe("SqlJsMissionStore", () => {
  it("persists create, worktree path, and transition state across database reload", async () => {
    if (sqlJs === null) {
      console.warn("skipping SqlJsMissionStore reload test: sql.js not loaded");
      return;
    }

    const db = freshDb();
    let persistCalls = 0;
    const store = new SqlJsMissionStore(db, () => {
      persistCalls += 1;
    });

    const created = await store.create({
      ...baseInput,
      memoryLinkIds: ["memory-b", "memory-a"],
      fleetRunId: "fleet-1",
      laneId: "L2",
      waveIndex: 3
    });
    await store.setWorktreePath(created.id, "C:/tmp/andromeda-worktree");
    await store.transition(created.id, "planned");

    expect(persistCalls).toBe(3);

    const SQL = requireSqlJs();
    const reloadedDb = new SQL.Database(db.export());
    const reloaded = new SqlJsMissionStore(reloadedDb);

    const mission = await reloaded.get(created.id);
    expect(mission).toMatchObject({
      id: created.id,
      targetStarId: "star-1",
      status: "planned",
      worktreePath: "C:/tmp/andromeda-worktree",
      fleetRunId: "fleet-1",
      laneId: "L2",
      waveIndex: 3
    });
    expect(mission?.memoryLinkIds).toEqual(["memory-b", "memory-a"]);

    const planned = await reloaded.list({ status: "planned" });
    expect(planned.map((m) => m.id)).toEqual([created.id]);

    const rows = reloadedDb.exec(
      "SELECT memory_link_ids_json FROM missions WHERE id = ?",
      [created.id]
    );
    expect(rows[0]?.values[0]?.[0]).toBe("[\"memory-b\",\"memory-a\"]");
  });

  it("validates transitions and emits listeners only after persistence succeeds", async () => {
    if (sqlJs === null) {
      console.warn("skipping SqlJsMissionStore transition test: sql.js not loaded");
      return;
    }

    const db = freshDb();
    let persisted = false;
    const store = new SqlJsMissionStore(db, () => {
      persisted = true;
    });
    const mission = await store.create(baseInput);
    persisted = false;

    const calls: Array<{ readonly status: string; readonly prev: string; readonly persisted: boolean }> = [];
    store.onTransition((updated, prev) => {
      calls.push({ status: updated.status, prev, persisted });
    });

    await expect(store.transition(mission.id, "running")).rejects.toThrow(/illegal transition/);
    expect(calls).toEqual([]);
    expect(persisted).toBe(false);

    const planned = await store.transition(mission.id, "planned");

    expect(planned.status).toBe("planned");
    expect(calls).toEqual([{ status: "planned", prev: "draft", persisted: true }]);
  });
});
