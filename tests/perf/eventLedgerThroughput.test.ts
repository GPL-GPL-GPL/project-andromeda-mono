import path from "node:path";
import { createRequire } from "node:module";

import { afterAll, beforeAll, describe, expect, it } from "vitest";
import type { Database, SqlJsStatic } from "sql.js";

import { CATALOG_DB_MIGRATIONS, createEventLedger } from "@andromeda/shared/db";
import type { AndromedaEvent } from "@andromeda/shared/domain/types";
import { findBudget } from "@andromeda/shared/performance";

import { measureTotalMs } from "./measureMs";

/**
 * Phase 7 sub-task 105 — runtime audit / persistence regression slice.
 *
 * Appends 1000 synthetic events to a fresh `SqlJsEventLedger` and asserts the
 * resulting throughput meets `mission.eventThroughputPerSec` (target 100
 * events/sec). The grace-factor cushion is built into the assertion: we
 * require throughput to clear `targetThroughput / GRACE_FACTOR` (i.e. 50/sec)
 * rather than the full 100/sec target, mirroring the 2x noise allowance the
 * other latency tests apply to their ceilings.
 */

const EVENT_COUNT = 1_000;
const PERF_CI_GRACE_FACTOR = 2;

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
    sqlJs = await initSqlJs({
      locateFile: (file: string): string => path.join(distDir, file)
    });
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

function syntheticEvent(index: number): AndromedaEvent {
  // Deterministic timestamps strictly increasing so query ordering is stable.
  const occurredAt = new Date(Date.UTC(2026, 3, 26, 0, 0, 0, index)).toISOString();
  return {
    id: `evt-${String(index).padStart(6, "0")}`,
    kind: "telemetry",
    occurredAt,
    projectId: "proj-perf",
    missionId: "mission-perf",
    workerId: `worker-${index % 4}`,
    payload: { index, note: "perf-throughput" }
  };
}

describe("perf: event ledger append throughput", () => {
  it("achieves at least mission.eventThroughputPerSec (with 2x grace) for 1000 appends", async () => {
    if (sqlJs === null) {
      console.warn("skipping perf event ledger throughput: sql.js not loaded");
      return;
    }
    const budget = findBudget("mission.eventThroughputPerSec");
    expect(budget).toBeDefined();
    if (budget === undefined) {
      throw new Error("missing budget mission.eventThroughputPerSec");
    }

    const db = freshDb();
    try {
      const ledger = createEventLedger(db);
      const events = Array.from({ length: EVENT_COUNT }, (_, i) => syntheticEvent(i));

      const totalMs = await measureTotalMs(async () => {
        for (const event of events) {
          await ledger.append(event);
        }
      });

      // budget.targetMs is "ms per event"; throughputTarget = 1000 / targetMs
      // events per second. We require the observed throughput to clear half
      // of that to absorb CI noise.
      const observedPerSec = (EVENT_COUNT / totalMs) * 1000;
      const targetPerSec = 1000 / budget.targetMs;
      const minimumPerSec = targetPerSec / PERF_CI_GRACE_FACTOR;

      console.log(
        `[perf] eventLedger: ${EVENT_COUNT} appends in ${totalMs.toFixed(2)}ms ` +
          `(${observedPerSec.toFixed(0)}/sec; target ${targetPerSec.toFixed(0)}/sec; ` +
          `grace floor ${minimumPerSec.toFixed(0)}/sec)`
      );

      expect(observedPerSec).toBeGreaterThan(minimumPerSec);
    } finally {
      db.close();
    }
  }, 30_000);
});
