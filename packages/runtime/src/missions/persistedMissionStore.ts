import { randomUUID } from "node:crypto";

import type { Database, SqlValue } from "sql.js";

import type {
  Mission,
  MissionStatus,
  WorkerRole,
  WorkerRuntime
} from "@andromeda/shared/domain/types";

import {
  isValidMissionTransition,
  type MissionCreateInput,
  type MissionFilter,
  type MissionStore,
  type MissionTransitionListener
} from "./missionStore";

type BindValue = string | number | null;
type PersistCallback = () => Promise<void> | void;

const MISSION_COLUMNS = `id, target_star_id, prompt, runtime, role, sandbox_mode,
  worktree_path, status, event_stream_id, review_bundle_id, memory_link_ids_json,
  last_turn_at, fleet_run_id, lane_id, wave_index, created_at, updated_at`;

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
    throw new Error(`SqlJsMissionStore: expected string column "${column}", got ${typeof value}`);
  }
  return value;
}

function asNullableString(value: SqlValue | undefined): string | null {
  if (value === null || value === undefined) {
    return null;
  }
  if (typeof value !== "string") {
    throw new Error(`SqlJsMissionStore: expected nullable string, got ${typeof value}`);
  }
  return value;
}

function asNullableNumber(value: SqlValue | undefined): number | null {
  if (value === null || value === undefined) {
    return null;
  }
  if (typeof value !== "number") {
    throw new Error(`SqlJsMissionStore: expected nullable number, got ${typeof value}`);
  }
  return value;
}

function parseMemoryLinkIds(raw: string, missionId: string): readonly string[] {
  let parsed: unknown;
  try {
    parsed = JSON.parse(raw);
  } catch (error) {
    console.error(
      `SqlJsMissionStore: failed to parse memory_link_ids_json for mission ${missionId}`,
      error instanceof Error ? error.stack ?? error.message : error
    );
    throw error;
  }

  if (!Array.isArray(parsed) || parsed.some((value) => typeof value !== "string")) {
    throw new Error(
      `SqlJsMissionStore: memory_link_ids_json for mission ${missionId} is not a string array`
    );
  }
  return parsed as readonly string[];
}

function serializeMemoryLinkIds(ids: readonly string[]): string {
  return JSON.stringify([...ids]);
}

function rowToMission(row: Readonly<Record<string, SqlValue>>): Mission {
  const id = asString(row["id"], "id");
  const fleetRunId = asNullableString(row["fleet_run_id"]);
  const laneId = asNullableString(row["lane_id"]);
  const waveIndex = asNullableNumber(row["wave_index"]);

  return {
    id,
    targetStarId: asString(row["target_star_id"], "target_star_id"),
    prompt: asString(row["prompt"], "prompt"),
    runtime: asString(row["runtime"], "runtime") as WorkerRuntime,
    role: asString(row["role"], "role") as WorkerRole,
    sandboxMode: asString(row["sandbox_mode"], "sandbox_mode") as Mission["sandboxMode"],
    worktreePath: asNullableString(row["worktree_path"]),
    status: asString(row["status"], "status") as MissionStatus,
    eventStreamId: asString(row["event_stream_id"], "event_stream_id"),
    reviewBundleId: asNullableString(row["review_bundle_id"]),
    memoryLinkIds: parseMemoryLinkIds(asString(row["memory_link_ids_json"], "memory_link_ids_json"), id),
    lastTurnAt: asNullableString(row["last_turn_at"]),
    ...(fleetRunId !== null ? { fleetRunId } : {}),
    ...(laneId !== null ? { laneId } : {}),
    ...(waveIndex !== null ? { waveIndex } : {})
  };
}

/**
 * sql.js-backed MissionStore for the catalog database.
 *
 * The store keeps no mission cache: reads go back to the `missions` table so a
 * new store instance over the same Database observes the latest durable state.
 * The caller owns Database lifecycle and disk serialization; `persistDatabase`
 * is invoked after each successful mutation when provided.
 */
export class SqlJsMissionStore implements MissionStore {
  private readonly listeners = new Set<MissionTransitionListener>();

  public constructor(
    private readonly db: Database,
    private readonly persistDatabase?: PersistCallback
  ) {}

  public async create(input: MissionCreateInput): Promise<Mission> {
    const id = randomUUID();
    const eventStreamId = randomUUID();
    const nowIso = new Date().toISOString();
    const mission: Mission = {
      id,
      targetStarId: input.targetStarId,
      prompt: input.prompt,
      runtime: input.runtime,
      role: input.role,
      sandboxMode: input.sandboxMode,
      worktreePath: input.worktreePath,
      status: "draft",
      eventStreamId,
      reviewBundleId: null,
      memoryLinkIds: input.memoryLinkIds ?? [],
      lastTurnAt: null,
      ...(input.fleetRunId !== undefined ? { fleetRunId: input.fleetRunId } : {}),
      ...(input.laneId !== undefined ? { laneId: input.laneId } : {}),
      ...(input.waveIndex !== undefined ? { waveIndex: input.waveIndex } : {})
    };

    runWithBindings(
      this.db,
      `INSERT INTO missions (${MISSION_COLUMNS})
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      [
        mission.id,
        mission.targetStarId,
        mission.prompt,
        mission.runtime,
        mission.role,
        mission.sandboxMode,
        mission.worktreePath,
        mission.status,
        mission.eventStreamId,
        mission.reviewBundleId,
        serializeMemoryLinkIds(mission.memoryLinkIds),
        mission.lastTurnAt,
        mission.fleetRunId ?? null,
        mission.laneId ?? null,
        mission.waveIndex ?? null,
        nowIso,
        nowIso
      ]
    );
    await this.persist();
    return mission;
  }

  public async get(id: string): Promise<Mission | null> {
    const rows = selectRows(
      this.db,
      `SELECT ${MISSION_COLUMNS} FROM missions WHERE id = ?`,
      [id]
    );
    if (rows.length === 0) {
      return null;
    }
    const row = rows[0] as Readonly<Record<string, SqlValue>>;
    return rowToMission(row);
  }

  public async list(filter: MissionFilter): Promise<readonly Mission[]> {
    const clauses: string[] = [];
    const parameters: BindValue[] = [];

    if (filter.status !== undefined) {
      clauses.push("status = ?");
      parameters.push(filter.status);
    }
    if (filter.runtime !== undefined) {
      clauses.push("runtime = ?");
      parameters.push(filter.runtime);
    }
    if (filter.targetStarId !== undefined) {
      clauses.push("target_star_id = ?");
      parameters.push(filter.targetStarId);
    }

    const whereClause = clauses.length > 0 ? `WHERE ${clauses.join(" AND ")}` : "";
    const rows = selectRows(
      this.db,
      `SELECT ${MISSION_COLUMNS}
         FROM missions
         ${whereClause}
         ORDER BY rowid ASC`,
      parameters
    );
    return rows.map((row) => rowToMission(row));
  }

  public async transition(id: string, nextStatus: MissionStatus): Promise<Mission> {
    const existing = await this.get(id);
    if (existing === null) {
      throw new Error(`MissionStore.transition: no mission with id "${id}".`);
    }

    if (existing.status === nextStatus) {
      return existing;
    }

    if (!isValidMissionTransition(existing.status, nextStatus)) {
      throw new Error(
        `MissionStore.transition: illegal transition "${existing.status}" -> "${nextStatus}" for mission "${id}".`
      );
    }

    const updated: Mission = { ...existing, status: nextStatus };
    runWithBindings(
      this.db,
      "UPDATE missions SET status = ?, updated_at = ? WHERE id = ?",
      [nextStatus, new Date().toISOString(), id]
    );
    await this.persist();
    this.emitTransition(updated, existing.status);
    return updated;
  }

  public async setWorktreePath(id: string, path: string | null): Promise<Mission> {
    const existing = await this.get(id);
    if (existing === null) {
      throw new Error(`MissionStore.setWorktreePath: no mission with id "${id}".`);
    }
    if (existing.worktreePath === path) {
      return existing;
    }

    const updated: Mission = { ...existing, worktreePath: path };
    runWithBindings(
      this.db,
      "UPDATE missions SET worktree_path = ?, updated_at = ? WHERE id = ?",
      [path, new Date().toISOString(), id]
    );
    await this.persist();
    return updated;
  }

  public onTransition(listener: MissionTransitionListener): () => void {
    this.listeners.add(listener);
    return () => {
      this.listeners.delete(listener);
    };
  }

  private emitTransition(mission: Mission, previousStatus: MissionStatus): void {
    for (const listener of this.listeners) {
      try {
        listener(mission, previousStatus);
      } catch (err) {
        console.error("MissionStore.transition: listener threw", err);
      }
    }
  }

  private async persist(): Promise<void> {
    if (this.persistDatabase !== undefined) {
      await this.persistDatabase();
    }
  }
}
