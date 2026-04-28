import { randomUUID } from "node:crypto";

import type { Database, SqlValue } from "sql.js";

import type {
  FleetRun,
  FleetRunCreateInput,
  FleetRunStatus,
  FleetTarget,
  FleetWaveState
} from "@andromeda/shared/domain/types";

import {
  isValidFleetRunTransition,
  type FleetStore
} from "./fleetStore";

type BindValue = string | number | null;
type PersistCallback = () => Promise<void> | void;

const FLEET_COLUMNS = `id, spec_path, integration_branch, base_sha, status,
  waves_json, mission_ids_json, target_json, created_at, finished_at, updated_at`;

function runWithBindings(db: Database, sql: string, params: readonly BindValue[]): void {
  const statement = db.prepare(sql);
  try {
    statement.run(params as SqlValue[]);
  } finally {
    statement.free();
  }
}

function selectRows(
  db: Database,
  sql: string,
  params: readonly BindValue[]
): ReadonlyArray<Readonly<Record<string, SqlValue>>> {
  const statement = db.prepare(sql);
  const rows: Array<Readonly<Record<string, SqlValue>>> = [];
  try {
    statement.bind(params as SqlValue[]);
    while (statement.step()) {
      rows.push(statement.getAsObject());
    }
  } finally {
    statement.free();
  }
  return rows;
}

function asString(value: SqlValue | undefined, column: string): string {
  if (typeof value !== "string") {
    throw new Error(`SqlJsFleetStore: expected string column "${column}", got ${typeof value}`);
  }
  return value;
}

function asNullableString(value: SqlValue | undefined): string | null {
  if (value === null || value === undefined) {
    return null;
  }
  if (typeof value !== "string") {
    throw new Error(`SqlJsFleetStore: expected nullable string, got ${typeof value}`);
  }
  return value;
}

function parseJson<T>(raw: string, context: string): T {
  try {
    return JSON.parse(raw) as T;
  } catch (error) {
    console.error(
      `SqlJsFleetStore: failed to parse JSON column (${context})`,
      error instanceof Error ? error.stack ?? error.message : error
    );
    throw error;
  }
}

function assertStringArray(value: unknown, context: string): readonly string[] {
  if (!Array.isArray(value) || value.some((item) => typeof item !== "string")) {
    throw new Error(`SqlJsFleetStore: ${context} is not a string array`);
  }
  return value as readonly string[];
}

function assertWaveArray(value: unknown, context: string): readonly FleetWaveState[] {
  if (!Array.isArray(value)) {
    throw new Error(`SqlJsFleetStore: ${context} is not a wave array`);
  }
  for (const wave of value) {
    if (
      typeof wave !== "object" ||
      wave === null ||
      typeof (wave as { readonly index?: unknown }).index !== "number" ||
      !Array.isArray((wave as { readonly laneIds?: unknown }).laneIds) ||
      !Array.isArray((wave as { readonly missionIds?: unknown }).missionIds) ||
      typeof (wave as { readonly merged?: unknown }).merged !== "boolean"
    ) {
      throw new Error(`SqlJsFleetStore: ${context} contains an invalid wave`);
    }
  }
  return value as readonly FleetWaveState[];
}

function assertFleetTarget(value: unknown, context: string): FleetTarget {
  if (value === null || typeof value !== "object") {
    throw new Error(`SqlJsFleetStore: ${context} is not a fleet target`);
  }
  const target = value as Readonly<Record<string, unknown>>;
  if (target["kind"] === "home") {
    return { kind: "home" };
  }
  if (target["kind"] === "project" && typeof target["starId"] === "string") {
    return { kind: "project", starId: target["starId"] };
  }
  if (
    target["kind"] === "newProject" &&
    typeof target["name"] === "string" &&
    typeof target["repoLocation"] === "string"
  ) {
    return {
      kind: "newProject",
      name: target["name"],
      repoLocation: target["repoLocation"]
    };
  }
  throw new Error(`SqlJsFleetStore: ${context} contains an invalid fleet target`);
}

function rowToFleet(row: Readonly<Record<string, SqlValue>>): FleetRun {
  const id = asString(row["id"], "id");
  const finishedAt = asNullableString(row["finished_at"]);
  return {
    id,
    specPath: asString(row["spec_path"], "spec_path"),
    integrationBranch: asString(row["integration_branch"], "integration_branch"),
    baseSha: asString(row["base_sha"], "base_sha"),
    status: asString(row["status"], "status") as FleetRunStatus,
    waves: assertWaveArray(parseJson<unknown>(asString(row["waves_json"], "waves_json"), `fleet_runs.waves_json id=${id}`), `fleet_runs.waves_json id=${id}`),
    missionIds: assertStringArray(parseJson<unknown>(asString(row["mission_ids_json"], "mission_ids_json"), `fleet_runs.mission_ids_json id=${id}`), `fleet_runs.mission_ids_json id=${id}`),
    target: assertFleetTarget(parseJson<unknown>(asString(row["target_json"], "target_json"), `fleet_runs.target_json id=${id}`), `fleet_runs.target_json id=${id}`),
    createdAt: asString(row["created_at"], "created_at"),
    ...(finishedAt !== null ? { finishedAt } : {})
  };
}

function isTerminalFleetRunStatus(status: FleetRunStatus): boolean {
  return (
    status === "blocked" ||
    status === "succeeded" ||
    status === "failed" ||
    status === "aborted"
  );
}

function serializeFleetTarget(target: FleetTarget): string {
  return JSON.stringify(target);
}

/**
 * sql.js-backed FleetStore for the catalog database.
 *
 * FleetRun reads always reload from `fleet_runs`. Writes update the row first
 * and then await the optional persist callback so callers can flush sql.js to
 * disk without changing the FleetStore contract.
 */
export class SqlJsFleetStore implements FleetStore {
  public constructor(
    private readonly db: Database,
    private readonly persistDatabase?: PersistCallback
  ) {}

  public async create(input: FleetRunCreateInput): Promise<FleetRun> {
    const id = randomUUID();
    const nowIso = new Date().toISOString();
    const fleet: FleetRun = {
      id,
      specPath: input.specPath,
      integrationBranch: input.integrationBranch,
      baseSha: input.baseSha,
      status: "pending",
      waves: input.waves,
      missionIds: [],
      target: input.target,
      createdAt: nowIso
    };

    runWithBindings(
      this.db,
      `INSERT INTO fleet_runs (${FLEET_COLUMNS})
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      [
        fleet.id,
        fleet.specPath,
        fleet.integrationBranch,
        fleet.baseSha,
        fleet.status,
        JSON.stringify(fleet.waves),
        JSON.stringify(fleet.missionIds),
        serializeFleetTarget(input.target),
        fleet.createdAt,
        null,
        nowIso
      ]
    );
    await this.persist();
    return fleet;
  }

  public async get(id: string): Promise<FleetRun | null> {
    const rows = selectRows(
      this.db,
      `SELECT ${FLEET_COLUMNS} FROM fleet_runs WHERE id = ?`,
      [id]
    );
    if (rows.length === 0) {
      return null;
    }
    const row = rows[0] as Readonly<Record<string, SqlValue>>;
    return rowToFleet(row);
  }

  public async list(): Promise<readonly FleetRun[]> {
    const rows = selectRows(
      this.db,
      `SELECT ${FLEET_COLUMNS}
         FROM fleet_runs
         ORDER BY rowid ASC`,
      []
    );
    return rows.map((row) => rowToFleet(row));
  }

  public async transition(id: string, nextStatus: FleetRunStatus): Promise<FleetRun> {
    const existing = await this.get(id);
    if (existing === null) {
      throw new Error(`FleetStore.transition: no fleet with id "${id}".`);
    }
    if (existing.status === nextStatus) {
      return existing;
    }
    if (!isValidFleetRunTransition(existing.status, nextStatus)) {
      throw new Error(
        `FleetStore.transition: illegal transition "${existing.status}" -> "${nextStatus}" for fleet "${id}".`
      );
    }

    const finishedAt = isTerminalFleetRunStatus(nextStatus)
      ? new Date().toISOString()
      : existing.finishedAt ?? null;
    const updated: FleetRun = {
      ...existing,
      status: nextStatus,
      ...(finishedAt !== null ? { finishedAt } : {})
    };
    runWithBindings(
      this.db,
      "UPDATE fleet_runs SET status = ?, finished_at = ?, updated_at = ? WHERE id = ?",
      [nextStatus, finishedAt, new Date().toISOString(), id]
    );
    await this.persist();
    return updated;
  }

  public async recordMissionForLane(
    fleetRunId: string,
    waveIndex: number,
    laneId: string,
    missionId: string
  ): Promise<FleetRun> {
    const existing = await this.get(fleetRunId);
    if (existing === null) {
      throw new Error(
        `FleetStore.recordMissionForLane: no fleet with id "${fleetRunId}".`
      );
    }

    let foundWave = false;
    let alreadyRecorded = false;
    const waves = existing.waves.map<FleetWaveState>((wave) => {
      if (wave.index !== waveIndex) return wave;
      foundWave = true;
      const idx = wave.laneIds.indexOf(laneId);
      if (idx === -1) {
        throw new Error(
          `FleetStore.recordMissionForLane: lane "${laneId}" not in wave ${waveIndex} of fleet "${fleetRunId}".`
        );
      }
      alreadyRecorded = wave.missionIds[idx] === missionId;
      const nextMissionIds = [...wave.missionIds];
      nextMissionIds[idx] = missionId;
      return { ...wave, missionIds: nextMissionIds };
    });

    if (!foundWave) {
      throw new Error(
        `FleetStore.recordMissionForLane: no wave ${waveIndex} in fleet "${fleetRunId}".`
      );
    }

    const missionAlreadyInTopLevel = existing.missionIds.includes(missionId);
    if (alreadyRecorded && missionAlreadyInTopLevel) {
      return existing;
    }

    const missionIds = missionAlreadyInTopLevel
      ? existing.missionIds
      : [...existing.missionIds, missionId];
    const updated: FleetRun = {
      ...existing,
      waves,
      missionIds
    };
    await this.writeFleetState(updated);
    return updated;
  }

  public async markWaveMerged(
    fleetRunId: string,
    waveIndex: number
  ): Promise<FleetRun> {
    const existing = await this.get(fleetRunId);
    if (existing === null) {
      throw new Error(
        `FleetStore.markWaveMerged: no fleet with id "${fleetRunId}".`
      );
    }
    let found = false;
    let changed = false;
    const waves = existing.waves.map<FleetWaveState>((wave) => {
      if (wave.index !== waveIndex) return wave;
      found = true;
      if (wave.merged) return wave;
      changed = true;
      return { ...wave, merged: true };
    });
    if (!found) {
      throw new Error(
        `FleetStore.markWaveMerged: no wave ${waveIndex} in fleet "${fleetRunId}".`
      );
    }
    if (!changed) {
      return existing;
    }

    const updated: FleetRun = { ...existing, waves };
    await this.writeFleetState(updated);
    return updated;
  }

  private async writeFleetState(fleet: FleetRun): Promise<void> {
    runWithBindings(
      this.db,
      `UPDATE fleet_runs
         SET waves_json = ?,
             mission_ids_json = ?,
             finished_at = ?,
             updated_at = ?
       WHERE id = ?`,
      [
        JSON.stringify(fleet.waves),
        JSON.stringify(fleet.missionIds),
        fleet.finishedAt ?? null,
        new Date().toISOString(),
        fleet.id
      ]
    );
    await this.persist();
  }

  private async persist(): Promise<void> {
    if (this.persistDatabase !== undefined) {
      await this.persistDatabase();
    }
  }
}
