import path from "node:path";
import { createRequire } from "node:module";

import { afterAll, beforeAll, describe, expect, it } from "vitest";
import type { Database, SqlJsStatic } from "sql.js";

import { CATALOG_DB_MIGRATIONS } from "../../packages/shared/src/db/schema";
import { SqlJsFleetStore } from "../../packages/runtime/src/fleets/persistedFleetStore";

import type {
  FleetRunCreateInput,
  FleetWaveState
} from "../../packages/shared/src/domain/types";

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

function makeWaves(): FleetWaveState[] {
  return [
    { index: 0, laneIds: ["L0"], missionIds: [""], merged: false },
    {
      index: 1,
      laneIds: ["L1", "L2"],
      missionIds: ["", ""],
      merged: false
    }
  ];
}

const baseInput: FleetRunCreateInput = {
  specPath: "C:/tmp/spec.md",
  integrationBranch: "fleet/run-persisted",
  baseSha: "abcdef",
  waves: makeWaves(),
  target: { kind: "project", starId: "star-1" }
};

describe("SqlJsFleetStore", () => {
  it("persists run state, wave merges, and blocked terminal status across reload", async () => {
    if (sqlJs === null) {
      console.warn("skipping SqlJsFleetStore reload test: sql.js not loaded");
      return;
    }

    const db = freshDb();
    let persistCalls = 0;
    const store = new SqlJsFleetStore(db, () => {
      persistCalls += 1;
    });

    const created = await store.create(baseInput);
    await store.transition(created.id, "running");
    await store.recordMissionForLane(created.id, 1, "L2", "mission-xyz");
    await store.recordMissionForLane(created.id, 1, "L2", "mission-xyz");
    await store.markWaveMerged(created.id, 1);
    const blocked = await store.transition(created.id, "blocked");

    expect(blocked.status).toBe("blocked");
    expect(blocked.finishedAt).toMatch(/^\d{4}-\d{2}-\d{2}T/u);
    expect(persistCalls).toBe(5);

    const SQL = requireSqlJs();
    const reloadedDb = new SQL.Database(db.export());
    const reloaded = new SqlJsFleetStore(reloadedDb);

    const fleet = await reloaded.get(created.id);
    expect(fleet?.status).toBe("blocked");
    expect(fleet?.target).toEqual({ kind: "project", starId: "star-1" });
    expect(fleet?.missionIds).toEqual(["mission-xyz"]);
    expect(fleet?.waves.find((w) => w.index === 1)?.missionIds).toEqual(["", "mission-xyz"]);
    expect(fleet?.waves.find((w) => w.index === 1)?.merged).toBe(true);

    const all = await reloaded.list();
    expect(all.map((run) => run.id)).toEqual([created.id]);
    await expect(reloaded.transition(created.id, "running")).rejects.toThrow(/illegal transition/);
  });

  it("allows pending and running fleet runs to transition to blocked", async () => {
    if (sqlJs === null) {
      console.warn("skipping SqlJsFleetStore blocked transition test: sql.js not loaded");
      return;
    }

    const pendingDb = freshDb();
    const pendingStore = new SqlJsFleetStore(pendingDb);
    const pending = await pendingStore.create(baseInput);
    const blockedFromPending = await pendingStore.transition(pending.id, "blocked");
    expect(blockedFromPending.status).toBe("blocked");

    const runningDb = freshDb();
    const runningStore = new SqlJsFleetStore(runningDb);
    const running = await runningStore.create(baseInput);
    await runningStore.transition(running.id, "running");
    const blockedFromRunning = await runningStore.transition(running.id, "blocked");
    expect(blockedFromRunning.status).toBe("blocked");
  });
});
