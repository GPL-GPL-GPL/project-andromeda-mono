import path from "node:path";
import { createRequire } from "node:module";

import { afterAll, beforeAll, describe, expect, it } from "vitest";
import type { Database, SqlJsStatic } from "sql.js";

import type { AndromedaEvent } from "../domain/types";

import { createEventLedger } from "./eventLedger";
import { CATALOG_DB_MIGRATIONS } from "./schema";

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

async function collect<T>(iterable: AsyncIterable<T>): Promise<T[]> {
  const rows: T[] = [];
  for await (const row of iterable) {
    rows.push(row);
  }
  return rows;
}

describe("SqlJsEventLedger correlation", () => {
  it("round-trips and filters telemetry correlation metadata", async () => {
    if (sqlJs === null) {
      console.warn("skipping EventLedger correlation test: sql.js not loaded");
      return;
    }

    const ledger = createEventLedger(freshDb());
    const event: AndromedaEvent = {
      id: "event-1",
      kind: "telemetry",
      occurredAt: "2026-04-28T09:30:00.000Z",
      projectId: "star-1",
      missionId: "mission-1",
      workerId: "worker-1",
      correlation: {
        traceId: "trace-1",
        executionRunId: "run-1",
        executionNodeId: "node-1",
        sourceEventId: "source-1",
        fleetRunId: "fleet-1",
        laneId: "L1",
        waveIndex: 1,
        actionKind: "runtime.turn-end"
      },
      payload: { ok: true }
    };

    await ledger.append(event);

    const byRun = await collect(ledger.query({ executionRunId: "run-1" }));
    const byLane = await collect(ledger.query({ fleetRunId: "fleet-1", laneId: "L1" }));
    const missing = await collect(ledger.query({ executionNodeId: "missing" }));

    expect(byRun).toHaveLength(1);
    expect(byRun[0]?.correlation).toEqual(event.correlation);
    expect(byLane.map((entry) => entry.id)).toEqual(["event-1"]);
    expect(missing).toEqual([]);
  });
});
