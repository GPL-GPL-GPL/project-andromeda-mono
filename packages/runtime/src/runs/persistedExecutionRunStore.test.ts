import path from "node:path";
import { createRequire } from "node:module";

import { afterAll, beforeAll, describe, expect, it } from "vitest";
import type { Database, SqlJsStatic } from "sql.js";

import { CATALOG_DB_MIGRATIONS } from "@andromeda/shared/db/schema";
import {
  DEFAULT_ANTHROPIC_MODEL,
  DEFAULT_MODEL_SELECTION
} from "@andromeda/shared/domain/types";
import type {
  ExecutionRunCreateInput,
  ExecutionRunNodeCreateInput,
  ModelSelection
} from "@andromeda/shared/domain/types";

import { SqlJsExecutionRunStore } from "./persistedExecutionRunStore";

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

function selectScalar(db: Database, sql: string): string | number | null {
  const rows = db.exec(sql);
  const value = rows[0]?.values[0]?.[0];
  if (typeof value === "string" || typeof value === "number" || value === null) {
    return value;
  }
  return null;
}

const HAIKU_MODEL_SELECTION: ModelSelection = {
  requested: {
    ...DEFAULT_ANTHROPIC_MODEL,
    id: "claude-haiku-4-5",
    displayName: "Claude Haiku 4.5",
    family: "claude-haiku",
    version: "4.5"
  },
  effective: {
    ...DEFAULT_ANTHROPIC_MODEL,
    id: "claude-haiku-4-5",
    displayName: "Claude Haiku 4.5",
    family: "claude-haiku",
    version: "4.5"
  },
  routingPolicy: "fixed",
  fallbackModelIds: []
};

const runInput: ExecutionRunCreateInput = {
  kind: "fleet",
  title: "Fleet refactor",
  target: { kind: "project", starId: "star-2" },
  topology: {
    kind: "fleet",
    rootNodeIds: [],
    waves: [
      { index: 0, nodeIds: ["L0"], dependsOnWaveIndexes: [] },
      { index: 1, nodeIds: ["L1"], dependsOnWaveIndexes: [0] }
    ]
  },
  legacyFleetRunId: "fleet-legacy"
};

function nodeInput(executionRunId: string): ExecutionRunNodeCreateInput {
  return {
    executionRunId,
    kind: "fleet-lane",
    targetStarId: "star-2",
    prompt: "Lane work",
    runtime: "andromeda-agent",
    role: "implementer",
    sandboxMode: "workspace-write",
    worktreePath: null,
    waveIndex: 1,
    laneId: "L1",
    dependsOnNodeIds: ["L0"],
    legacyMissionId: "mission-lane"
  };
}

describe("SqlJsExecutionRunStore", () => {
  it("persists runs and nodes across database reload", async () => {
    if (sqlJs === null) {
      console.warn("skipping SqlJsExecutionRunStore reload test: sql.js not loaded");
      return;
    }

    const db = freshDb();
    let persistCalls = 0;
    const store = new SqlJsExecutionRunStore(db, () => {
      persistCalls += 1;
    });

    const run = await store.createRun(runInput);
    const node = await store.createNode(nodeInput(run.id));
    await store.transitionRun(run.id, "running");
    await store.transitionNode(node.id, "planned");
    await store.transitionNode(node.id, "running");
    await store.setNodeWorktreePath(node.id, "C:/tmp/lane");
    await store.transitionNode(node.id, "succeeded");
    await store.transitionRun(run.id, "succeeded");

    expect(persistCalls).toBe(7);

    const SQL = requireSqlJs();
    const reloaded = new SqlJsExecutionRunStore(new SQL.Database(db.export()));
    const fetchedRun = await reloaded.getRun(run.id);
    const fetchedNode = await reloaded.getNode(node.id);

    expect(fetchedRun?.status).toBe("succeeded");
    expect(fetchedRun?.legacyFleetRunId).toBe("fleet-legacy");
    expect(fetchedNode?.status).toBe("succeeded");
    expect(fetchedNode?.modelSelection).toEqual(DEFAULT_MODEL_SELECTION);
    expect(fetchedNode?.worktreePath).toBe("C:/tmp/lane");
    expect(fetchedNode?.dependsOnNodeIds).toEqual(["L0"]);
    expect(await reloaded.listNodes(run.id)).toHaveLength(1);
    expect(await reloaded.listRuns({ legacyFleetRunId: "fleet-legacy" })).toHaveLength(1);
  });

  it("persists node model assignments and falls back for legacy nodes without an assignment", async () => {
    if (sqlJs === null) {
      console.warn("skipping SqlJsExecutionRunStore model assignment test: sql.js not loaded");
      return;
    }

    const db = freshDb();
    const store = new SqlJsExecutionRunStore(db);
    const run = await store.createRun(runInput);
    const node = await store.createNode({
      ...nodeInput(run.id),
      modelSelection: HAIKU_MODEL_SELECTION
    });

    expect(await store.getNode(node.id)).toMatchObject({
      id: node.id,
      modelSelection: HAIKU_MODEL_SELECTION
    });
    expect(
      selectScalar(
        db,
        `SELECT requested_model_id FROM execution_node_model_assignments
         WHERE execution_node_id = '${node.id}'`
      )
    ).toBe("claude-haiku-4-5");

    db.run("DELETE FROM execution_node_model_assignments WHERE execution_node_id = ?", [
      node.id
    ]);

    expect((await store.getNode(node.id))?.modelSelection).toEqual(DEFAULT_MODEL_SELECTION);
  });

  it("keeps model catalog bootstrap idempotent across repeated migrations", () => {
    if (sqlJs === null) {
      console.warn("skipping SqlJsExecutionRunStore model catalog test: sql.js not loaded");
      return;
    }

    const db = freshDb();
    for (const stmt of CATALOG_DB_MIGRATIONS) {
      db.run(stmt);
    }

    expect(
      selectScalar(
        db,
        "SELECT COUNT(*) FROM model_catalog WHERE provider = 'anthropic' AND model_id = 'claude-sonnet-4-6'"
      )
    ).toBe(1);
  });

  it("emits transition listeners after persisted transitions", async () => {
    if (sqlJs === null) {
      console.warn("skipping SqlJsExecutionRunStore listener test: sql.js not loaded");
      return;
    }

    const store = new SqlJsExecutionRunStore(freshDb());
    const run = await store.createRun(runInput);
    const node = await store.createNode(nodeInput(run.id));
    const transitions: string[] = [];
    store.onNodeTransition((next, prev) => transitions.push(`${prev}->${next.status}`));

    await store.transitionNode(node.id, "planned");

    expect(transitions).toEqual(["draft->planned"]);
  });
});
