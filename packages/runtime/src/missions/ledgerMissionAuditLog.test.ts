import path from "node:path";
import { createRequire } from "node:module";

import { afterAll, beforeAll, describe, expect, it } from "vitest";
import type { Database, SqlJsStatic } from "sql.js";

import type { MissionAuditEntry } from "@andromeda/shared/domain/types";
import { CATALOG_DB_MIGRATIONS } from "@andromeda/shared/db/schema";
import { createEventLedger } from "@andromeda/shared/db/eventLedger";

import { LedgerMissionAuditLog } from "./auditLog";

/**
 * Spin up a real sql.js Database, apply the catalog migrations (which includes
 * the `events` table the audit log writes into), and return the freshly-built
 * `LedgerMissionAuditLog`.
 */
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

function entry(overrides: Partial<MissionAuditEntry> = {}): MissionAuditEntry {
  return {
    id: "audit-1",
    kind: "spawn",
    occurredAt: "2026-04-26T00:00:00.000Z",
    projectId: null,
    missionId: "mission-1",
    workerId: null,
    payload: { note: "hello" },
    actor: { kind: "system", id: null },
    actionKind: "mission.created",
    ...overrides
  };
}

async function collect<T>(iter: AsyncIterable<T>): Promise<T[]> {
  const out: T[] = [];
  for await (const item of iter) out.push(item);
  return out;
}

describe("LedgerMissionAuditLog", () => {
  it("round-trips an append+query through real sql.js", async () => {
    if (sqlJs === null) {
      console.warn("skipping LedgerMissionAuditLog roundtrip: sql.js not loaded");
      return;
    }
    const db = freshDb();
    const log = new LedgerMissionAuditLog(createEventLedger(db));

    const a = entry({ id: "a", missionId: "m-1", actionKind: "mission.created" });
    const b = entry({
      id: "b",
      missionId: "m-1",
      actionKind: "worker.spawned",
      occurredAt: "2026-04-26T00:00:01.000Z",
      workerId: "w-1",
      payload: { runtime: "andromeda-agent" }
    });

    await log.append(a);
    await log.append(b);

    const results = await collect(log.query({ missionId: "m-1" }));
    expect(results.map((r) => r.id)).toEqual(["a", "b"]);
    expect(results[0]?.actionKind).toBe("mission.created");
    expect(results[1]?.actionKind).toBe("worker.spawned");
    expect(results[1]?.payload).toEqual({ runtime: "andromeda-agent" });
    expect(results[1]?.actor).toEqual({ kind: "system", id: null });
    expect(results[0]?.kind).toBe("spawn");

    db.close();
  });

  it("filters by actionKind in JS after the ledger filter", async () => {
    if (sqlJs === null) {
      console.warn("skipping LedgerMissionAuditLog actionKind filter: sql.js not loaded");
      return;
    }
    const db = freshDb();
    const log = new LedgerMissionAuditLog(createEventLedger(db));

    await log.append(entry({ id: "a", missionId: "m-1", actionKind: "mission.created" }));
    await log.append(entry({ id: "b", missionId: "m-1", actionKind: "worker.spawned" }));
    await log.append(entry({ id: "c", missionId: "m-2", actionKind: "mission.created" }));

    const onlyCreates = await collect(log.query({ actionKind: "mission.created" }));
    expect(onlyCreates.map((r) => r.id).sort()).toEqual(["a", "c"]);

    const justMission1Creates = await collect(
      log.query({ missionId: "m-1", actionKind: "mission.created" })
    );
    expect(justMission1Creates.map((r) => r.id)).toEqual(["a"]);

    db.close();
  });

  it("honors since/until time-range filters", async () => {
    if (sqlJs === null) {
      console.warn("skipping LedgerMissionAuditLog time-range filter: sql.js not loaded");
      return;
    }
    const db = freshDb();
    const log = new LedgerMissionAuditLog(createEventLedger(db));

    await log.append(entry({ id: "a", occurredAt: "2026-04-25T00:00:00.000Z" }));
    await log.append(entry({ id: "b", occurredAt: "2026-04-26T12:00:00.000Z" }));
    await log.append(entry({ id: "c", occurredAt: "2026-04-27T23:59:59.000Z" }));

    const middleOnly = await collect(
      log.query({
        since: "2026-04-26T00:00:00.000Z",
        until: "2026-04-26T23:59:59.999Z"
      })
    );
    expect(middleOnly.map((r) => r.id)).toEqual(["b"]);

    const fromMiddle = await collect(log.query({ since: "2026-04-26T00:00:00.000Z" }));
    expect(fromMiddle.map((r) => r.id)).toEqual(["b", "c"]);

    db.close();
  });
});
