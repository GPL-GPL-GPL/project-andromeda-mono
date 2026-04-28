import path from "node:path";
import { createRequire } from "node:module";

import { afterAll, beforeAll, describe, expect, it } from "vitest";
import type { Database, SqlJsStatic } from "sql.js";

import { createEventLedger } from "@andromeda/shared/db/eventLedger";
import { CATALOG_DB_MIGRATIONS } from "@andromeda/shared/db/schema";
import type { MissionAuditEntry } from "@andromeda/shared/domain/types";

import { LedgerMissionAuditLog } from "./auditLog";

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

describe("LedgerMissionAuditLog", () => {
  it("preserves telemetry correlation through append, ledger storage, and query", async () => {
    if (sqlJs === null) {
      console.warn("skipping LedgerMissionAuditLog correlation test: sql.js not loaded");
      return;
    }

    const db = freshDb();
    const ledger = createEventLedger(db);
    const auditLog = new LedgerMissionAuditLog(ledger, db);
    const entry: MissionAuditEntry = {
      id: "audit-1",
      kind: "telemetry",
      occurredAt: "2026-04-28T10:00:00.000Z",
      projectId: "star-1",
      missionId: "mission-1",
      workerId: "worker-1",
      actor: { kind: "worker", id: "worker-1" },
      actionKind: "runtime.telemetry",
      correlation: {
        traceId: "trace-1",
        executionRunId: "run-1",
        executionNodeId: "node-1",
        sourceEventId: "source-1",
        parentEventId: "parent-1",
        fleetRunId: "fleet-1",
        laneId: "lane-1",
        waveIndex: 1,
        actionKind: "runtime.telemetry"
      },
      payload: { ok: true }
    };

    await auditLog.append(entry);

    const projected = await collect(auditLog.query({ missionId: "mission-1" }));
    const ledgerRows = await collect(ledger.query({ executionRunId: "run-1" }));

    expect(projected).toHaveLength(1);
    expect(projected[0]?.correlation).toEqual(entry.correlation);
    expect(ledgerRows).toHaveLength(1);
    expect(ledgerRows[0]?.correlation).toEqual(entry.correlation);
  });
});
