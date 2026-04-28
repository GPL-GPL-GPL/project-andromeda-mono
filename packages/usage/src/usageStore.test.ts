import path from "node:path";
import { createRequire } from "node:module";

import { afterAll, beforeAll, describe, expect, it } from "vitest";
import type { Database, SqlJsStatic } from "sql.js";

import { SqliteUsageStore } from "./usageStore";
import type { UsageEvent } from "./types";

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

function freshUsageDb(): Database {
  if (sqlJs === null) {
    throw new Error(`sql.js failed to initialize: ${String(initError)}`);
  }
  const db = new sqlJs.Database();
  db.run(`CREATE TABLE usage_events (
    id TEXT PRIMARY KEY NOT NULL,
    kind TEXT NOT NULL,
    runtime TEXT NOT NULL,
    provider TEXT NOT NULL,
    mission_id TEXT,
    project_id TEXT,
    occurred_at TEXT NOT NULL,
    input_tokens INTEGER NOT NULL,
    output_tokens INTEGER NOT NULL,
    cache_read_tokens INTEGER NOT NULL,
    cache_write_tokens INTEGER NOT NULL,
    reasoning_tokens INTEGER NOT NULL,
    cost_usd REAL,
    model TEXT,
    payload_json TEXT NOT NULL
  )`);
  return db;
}

function buildEvent(overrides: Partial<UsageEvent> & Pick<UsageEvent, "id">): UsageEvent {
  return {
    kind: "sdk-turn",
    runtime: "andromeda-agent",
    provider: "anthropic",
    missionId: null,
    projectId: null,
    occurredAt: "2026-04-26T12:00:00.000Z",
    inputTokens: 0,
    outputTokens: 0,
    cacheReadTokens: 0,
    cacheWriteTokens: 0,
    reasoningTokens: 0,
    costUsd: null,
    model: null,
    payload: {},
    ...overrides
  };
}

describe("SqliteUsageStore.query", () => {
  it("filters by missionId, projectId, runtime, provider, and model independently", () => {
    const store = new SqliteUsageStore();
    store.addBatch([
      buildEvent({ id: "a", missionId: "m1", projectId: "p1", model: "claude-opus-4-7" }),
      buildEvent({ id: "b", missionId: "m2", projectId: "p1", model: "claude-sonnet-4-6" }),
      buildEvent({ id: "c", missionId: "m1", projectId: "p2", model: "claude-haiku-4-5" })
    ]);

    expect(store.query({ missionId: "m1" }).map((e) => e.id)).toEqual(["a", "c"]);
    expect(store.query({ projectId: "p1" }).map((e) => e.id)).toEqual(["a", "b"]);
    expect(store.query({ runtime: "andromeda-agent" }).map((e) => e.id)).toEqual(["a", "b", "c"]);
    expect(store.query({ provider: "anthropic" }).map((e) => e.id)).toEqual(["a", "b", "c"]);
    expect(store.query({ model: "claude-opus-4-7" }).map((e) => e.id)).toEqual(["a"]);
  });

  it("filters by inclusive dateRange", () => {
    const store = new SqliteUsageStore();
    store.addBatch([
      buildEvent({ id: "early", occurredAt: "2026-04-20T00:00:00.000Z" }),
      buildEvent({ id: "mid", occurredAt: "2026-04-25T00:00:00.000Z" }),
      buildEvent({ id: "late", occurredAt: "2026-05-01T00:00:00.000Z" })
    ]);

    const result = store.query({
      dateRange: { start: "2026-04-22T00:00:00.000Z", end: "2026-04-30T00:00:00.000Z" }
    });

    expect(result.map((e) => e.id)).toEqual(["mid"]);
  });

  it("composes multiple filters with AND semantics", () => {
    const store = new SqliteUsageStore();
    store.addBatch([
      buildEvent({ id: "x", missionId: "m1", projectId: "p1", model: "claude-opus-4-7" }),
      buildEvent({ id: "y", missionId: "m1", projectId: "p2", model: "claude-opus-4-7" }),
      buildEvent({ id: "z", missionId: "m2", projectId: "p1", model: "claude-opus-4-7" })
    ]);

    const result = store.query({ missionId: "m1", projectId: "p1" });

    expect(result.map((e) => e.id)).toEqual(["x"]);
  });

  it("returns events sorted by occurredAt and is idempotent on re-add", () => {
    const store = new SqliteUsageStore();
    store.add(buildEvent({ id: "later", occurredAt: "2026-04-26T13:00:00.000Z" }));
    store.add(buildEvent({ id: "earlier", occurredAt: "2026-04-26T12:00:00.000Z" }));
    // Re-adding the same id must not duplicate.
    store.add(buildEvent({ id: "earlier", occurredAt: "2026-04-26T12:00:00.000Z" }));

    const result = store.query({});

    expect(result.map((e) => e.id)).toEqual(["earlier", "later"]);
  });

  it("persists rows through sql.js with first-write-wins and purgeOlderThan", () => {
    if (sqlJs === null) {
      console.warn("skipping SqliteUsageStore sql.js test: sql.js not loaded");
      return;
    }

    const db = freshUsageDb();
    let persistCalls = 0;
    const store = new SqliteUsageStore(db, () => {
      persistCalls += 1;
    });

    store.add(
      buildEvent({
        id: "dup",
        missionId: "m1",
        projectId: "p1",
        occurredAt: "2026-04-20T00:00:00.000Z",
        inputTokens: 7,
        payload: { first: true }
      })
    );
    store.add(buildEvent({ id: "dup", inputTokens: 99, payload: { first: false } }));
    store.addBatch([
      buildEvent({
        id: "recent",
        missionId: "m1",
        projectId: "p1",
        occurredAt: "2026-04-26T00:00:00.000Z",
        model: "claude-sonnet-4-6"
      }),
      buildEvent({
        id: "other",
        missionId: "m2",
        projectId: "p2",
        occurredAt: "2026-04-25T00:00:00.000Z",
        model: "claude-haiku-4-5"
      })
    ]);

    expect(store.query({ missionId: "m1" }).map((event) => event.id)).toEqual([
      "dup",
      "recent"
    ]);
    expect(store.query({ model: "claude-sonnet-4-6" }).map((event) => event.id)).toEqual([
      "recent"
    ]);
    expect(store.query({}).find((event) => event.id === "dup")?.inputTokens).toBe(7);
    expect(store.query({}).find((event) => event.id === "dup")?.payload).toEqual({
      first: true
    });

    const removed = store.purgeOlderThan("2026-04-24T00:00:00.000Z");
    expect(removed).toBe(1);
    expect(store.query({}).map((event) => event.id)).toEqual(["other", "recent"]);
    expect(persistCalls).toBe(3);

    db.close();
  });
});
