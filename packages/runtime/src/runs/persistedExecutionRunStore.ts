import { randomUUID } from "node:crypto";

import type { Database, SqlValue } from "sql.js";

import { DEFAULT_MODEL_SELECTION } from "@andromeda/shared/domain/types";
import type {
  ExecutionNodeKind,
  ExecutionNodeStatus,
  ExecutionRun,
  ExecutionRunCreateInput,
  ExecutionRunKind,
  ExecutionRunNode,
  ExecutionRunNodeCreateInput,
  ExecutionRunStatus,
  ExecutionRunTopology,
  FleetTarget,
  ModelSelection,
  WorkerRole,
  WorkerRuntime
} from "@andromeda/shared/domain/types";

import {
  isValidExecutionNodeTransition,
  isValidExecutionRunTransition,
  type ExecutionNodeTransitionListener,
  type ExecutionRunFilter,
  type ExecutionRunStore,
  type ExecutionRunTransitionListener
} from "./executionRunStore";

type BindValue = string | number | null;
type PersistCallback = () => Promise<void> | void;

const RUN_COLUMNS = `id, kind, status, title, target_json, topology_json,
  legacy_mission_id, legacy_fleet_run_id, created_at, updated_at, finished_at`;

const NODE_COLUMNS = `id, execution_run_id, kind, status, target_star_id, prompt,
  runtime, role, sandbox_mode, worktree_path, wave_index, lane_id,
  depends_on_node_ids_json, legacy_mission_id, created_at, updated_at, finished_at`;

const NODE_SELECT_COLUMNS = `n.id, n.execution_run_id, n.kind, n.status, n.target_star_id,
  n.prompt, n.runtime, n.role, n.sandbox_mode, n.worktree_path, n.wave_index,
  n.lane_id, n.depends_on_node_ids_json, n.legacy_mission_id, n.created_at,
  n.updated_at, n.finished_at, m.selection_json AS model_selection_json`;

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
    throw new Error(`SqlJsExecutionRunStore: expected string column "${column}"`);
  }
  return value;
}

function asNullableString(value: SqlValue | undefined): string | null {
  if (value === null || value === undefined) {
    return null;
  }
  if (typeof value !== "string") {
    throw new Error("SqlJsExecutionRunStore: expected nullable string");
  }
  return value;
}

function asNullableNumber(value: SqlValue | undefined): number | null {
  if (value === null || value === undefined) {
    return null;
  }
  if (typeof value !== "number") {
    throw new Error("SqlJsExecutionRunStore: expected nullable number");
  }
  return value;
}

function parseJson<T>(raw: string, context: string): T {
  try {
    return JSON.parse(raw) as T;
  } catch (error) {
    console.error(`SqlJsExecutionRunStore: failed to parse ${context}`, error);
    throw error;
  }
}

function parseStringArray(raw: string, nodeId: string): readonly string[] {
  const parsed = parseJson<unknown>(raw, `depends_on_node_ids_json for ${nodeId}`);
  if (!Array.isArray(parsed) || parsed.some((item) => typeof item !== "string")) {
    throw new Error(
      `SqlJsExecutionRunStore: depends_on_node_ids_json for ${nodeId} is not a string array`
    );
  }
  return parsed as readonly string[];
}

function serializeJson(value: unknown): string {
  return JSON.stringify(value);
}

function resolveModelSelection(selection: ModelSelection | undefined): ModelSelection {
  return selection ?? DEFAULT_MODEL_SELECTION;
}

function rowModelSelection(row: Readonly<Record<string, SqlValue>>, nodeId: string): ModelSelection {
  const raw = asNullableString(row["model_selection_json"]);
  if (raw === null) {
    return DEFAULT_MODEL_SELECTION;
  }
  try {
    return parseJson<ModelSelection>(raw, `model_selection_json for ${nodeId}`);
  } catch {
    return DEFAULT_MODEL_SELECTION;
  }
}

function rowToRun(row: Readonly<Record<string, SqlValue>>): ExecutionRun {
  const id = asString(row["id"], "id");
  const legacyMissionId = asNullableString(row["legacy_mission_id"]);
  const legacyFleetRunId = asNullableString(row["legacy_fleet_run_id"]);
  const finishedAt = asNullableString(row["finished_at"]);
  return {
    id,
    kind: asString(row["kind"], "kind") as ExecutionRunKind,
    status: asString(row["status"], "status") as ExecutionRunStatus,
    title: asString(row["title"], "title"),
    target: parseJson<FleetTarget>(asString(row["target_json"], "target_json"), `target_json for ${id}`),
    topology: parseJson<ExecutionRunTopology>(
      asString(row["topology_json"], "topology_json"),
      `topology_json for ${id}`
    ),
    ...(legacyMissionId !== null ? { legacyMissionId } : {}),
    ...(legacyFleetRunId !== null ? { legacyFleetRunId } : {}),
    createdAt: asString(row["created_at"], "created_at"),
    updatedAt: asString(row["updated_at"], "updated_at"),
    ...(finishedAt !== null ? { finishedAt } : {})
  };
}

function rowToNode(row: Readonly<Record<string, SqlValue>>): ExecutionRunNode {
  const id = asString(row["id"], "id");
  const legacyMissionId = asNullableString(row["legacy_mission_id"]);
  const finishedAt = asNullableString(row["finished_at"]);
  return {
    id,
    executionRunId: asString(row["execution_run_id"], "execution_run_id"),
    kind: asString(row["kind"], "kind") as ExecutionNodeKind,
    status: asString(row["status"], "status") as ExecutionNodeStatus,
    targetStarId: asString(row["target_star_id"], "target_star_id"),
    prompt: asString(row["prompt"], "prompt"),
    runtime: asString(row["runtime"], "runtime") as WorkerRuntime,
    role: asString(row["role"], "role") as WorkerRole,
    modelSelection: rowModelSelection(row, id),
    sandboxMode: asString(row["sandbox_mode"], "sandbox_mode") as ExecutionRunNode["sandboxMode"],
    worktreePath: asNullableString(row["worktree_path"]),
    waveIndex: asNullableNumber(row["wave_index"]),
    laneId: asNullableString(row["lane_id"]),
    dependsOnNodeIds: parseStringArray(
      asString(row["depends_on_node_ids_json"], "depends_on_node_ids_json"),
      id
    ),
    ...(legacyMissionId !== null ? { legacyMissionId } : {}),
    createdAt: asString(row["created_at"], "created_at"),
    updatedAt: asString(row["updated_at"], "updated_at"),
    ...(finishedAt !== null ? { finishedAt } : {})
  };
}

function isTerminalRunStatus(status: ExecutionRunStatus): boolean {
  return (
    status === "succeeded" ||
    status === "failed" ||
    status === "aborted" ||
    status === "cancelled"
  );
}

function isTerminalNodeStatus(status: ExecutionNodeStatus): boolean {
  return (
    status === "succeeded" ||
    status === "failed" ||
    status === "aborted" ||
    status === "cancelled"
  );
}

export class SqlJsExecutionRunStore implements ExecutionRunStore {
  private readonly runListeners = new Set<ExecutionRunTransitionListener>();
  private readonly nodeListeners = new Set<ExecutionNodeTransitionListener>();

  public constructor(
    private readonly db: Database,
    private readonly persistDatabase?: PersistCallback
  ) {}

  public async createRun(input: ExecutionRunCreateInput): Promise<ExecutionRun> {
    const nowIso = new Date().toISOString();
    const run: ExecutionRun = {
      id: randomUUID(),
      kind: input.kind,
      status: "draft",
      title: input.title,
      target: input.target,
      topology: input.topology,
      ...(input.legacyMissionId !== undefined ? { legacyMissionId: input.legacyMissionId } : {}),
      ...(input.legacyFleetRunId !== undefined
        ? { legacyFleetRunId: input.legacyFleetRunId }
        : {}),
      createdAt: nowIso,
      updatedAt: nowIso
    };
    runWithBindings(
      this.db,
      `INSERT INTO execution_runs (${RUN_COLUMNS}) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      [
        run.id,
        run.kind,
        run.status,
        run.title,
        serializeJson(run.target),
        serializeJson(run.topology),
        run.legacyMissionId ?? null,
        run.legacyFleetRunId ?? null,
        run.createdAt,
        run.updatedAt,
        null
      ]
    );
    await this.persist();
    return run;
  }

  public async getRun(id: string): Promise<ExecutionRun | null> {
    const rows = selectRows(this.db, `SELECT ${RUN_COLUMNS} FROM execution_runs WHERE id = ?`, [
      id
    ]);
    const row = rows[0];
    return row === undefined ? null : rowToRun(row);
  }

  public async listRuns(filter: ExecutionRunFilter = {}): Promise<readonly ExecutionRun[]> {
    const clauses: string[] = [];
    const params: BindValue[] = [];
    if (filter.kind !== undefined) {
      clauses.push("kind = ?");
      params.push(filter.kind);
    }
    if (filter.status !== undefined) {
      clauses.push("status = ?");
      params.push(filter.status);
    }
    if (filter.legacyMissionId !== undefined) {
      clauses.push("legacy_mission_id = ?");
      params.push(filter.legacyMissionId);
    }
    if (filter.legacyFleetRunId !== undefined) {
      clauses.push("legacy_fleet_run_id = ?");
      params.push(filter.legacyFleetRunId);
    }
    const where = clauses.length > 0 ? `WHERE ${clauses.join(" AND ")}` : "";
    const rows = selectRows(
      this.db,
      `SELECT ${RUN_COLUMNS} FROM execution_runs ${where} ORDER BY rowid ASC`,
      params
    );
    return rows.map((row) => rowToRun(row));
  }

  public async transitionRun(
    id: string,
    nextStatus: ExecutionRunStatus
  ): Promise<ExecutionRun> {
    const existing = await this.getRun(id);
    if (existing === null) {
      throw new Error(`ExecutionRunStore.transitionRun: no run with id "${id}".`);
    }
    if (existing.status === nextStatus) return existing;
    if (!isValidExecutionRunTransition(existing.status, nextStatus)) {
      throw new Error(
        `ExecutionRunStore.transitionRun: illegal transition "${existing.status}" -> "${nextStatus}" for run "${id}".`
      );
    }
    const updatedAt = new Date().toISOString();
    const finishedAt = isTerminalRunStatus(nextStatus) ? updatedAt : existing.finishedAt ?? null;
    runWithBindings(
      this.db,
      "UPDATE execution_runs SET status = ?, updated_at = ?, finished_at = ? WHERE id = ?",
      [nextStatus, updatedAt, finishedAt, id]
    );
    await this.persist();
    const updated = (await this.getRun(id)) as ExecutionRun;
    this.emitRunTransition(updated, existing.status);
    return updated;
  }

  public async createNode(input: ExecutionRunNodeCreateInput): Promise<ExecutionRunNode> {
    const run = await this.getRun(input.executionRunId);
    if (run === null) {
      throw new Error(
        `ExecutionRunStore.createNode: no run with id "${input.executionRunId}".`
      );
    }
    const nowIso = new Date().toISOString();
    const node: ExecutionRunNode = {
      id: randomUUID(),
      executionRunId: input.executionRunId,
      kind: input.kind,
      status: "draft",
      targetStarId: input.targetStarId,
      prompt: input.prompt,
      runtime: input.runtime,
      role: input.role,
      modelSelection: resolveModelSelection(input.modelSelection),
      sandboxMode: input.sandboxMode,
      worktreePath: input.worktreePath,
      waveIndex: input.waveIndex,
      laneId: input.laneId,
      dependsOnNodeIds: input.dependsOnNodeIds,
      ...(input.legacyMissionId !== undefined ? { legacyMissionId: input.legacyMissionId } : {}),
      createdAt: nowIso,
      updatedAt: nowIso
    };
    runWithBindings(
      this.db,
      `INSERT INTO execution_run_nodes (${NODE_COLUMNS})
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      [
        node.id,
        node.executionRunId,
        node.kind,
        node.status,
        node.targetStarId,
        node.prompt,
        node.runtime,
        node.role,
        node.sandboxMode,
        node.worktreePath,
        node.waveIndex,
        node.laneId,
        serializeJson(node.dependsOnNodeIds),
        node.legacyMissionId ?? null,
        node.createdAt,
        node.updatedAt,
        null
      ]
    );
    this.upsertNodeModelAssignment(node);
    await this.persist();
    return node;
  }

  public async getNode(id: string): Promise<ExecutionRunNode | null> {
    const rows = selectRows(
      this.db,
      `SELECT ${NODE_SELECT_COLUMNS}
         FROM execution_run_nodes n
         LEFT JOIN execution_node_model_assignments m
           ON m.execution_node_id = n.id
        WHERE n.id = ?`,
      [id]
    );
    const row = rows[0];
    return row === undefined ? null : rowToNode(row);
  }

  public async listNodes(executionRunId: string): Promise<readonly ExecutionRunNode[]> {
    const rows = selectRows(
      this.db,
      `SELECT ${NODE_SELECT_COLUMNS}
         FROM execution_run_nodes n
         LEFT JOIN execution_node_model_assignments m
           ON m.execution_node_id = n.id
        WHERE n.execution_run_id = ?
        ORDER BY n.rowid ASC`,
      [executionRunId]
    );
    return rows.map((row) => rowToNode(row));
  }

  public async transitionNode(
    id: string,
    nextStatus: ExecutionNodeStatus
  ): Promise<ExecutionRunNode> {
    const existing = await this.getNode(id);
    if (existing === null) {
      throw new Error(`ExecutionRunStore.transitionNode: no node with id "${id}".`);
    }
    if (existing.status === nextStatus) return existing;
    if (!isValidExecutionNodeTransition(existing.status, nextStatus)) {
      throw new Error(
        `ExecutionRunStore.transitionNode: illegal transition "${existing.status}" -> "${nextStatus}" for node "${id}".`
      );
    }
    const updatedAt = new Date().toISOString();
    const finishedAt = isTerminalNodeStatus(nextStatus) ? updatedAt : existing.finishedAt ?? null;
    runWithBindings(
      this.db,
      "UPDATE execution_run_nodes SET status = ?, updated_at = ?, finished_at = ? WHERE id = ?",
      [nextStatus, updatedAt, finishedAt, id]
    );
    await this.persist();
    const updated = (await this.getNode(id)) as ExecutionRunNode;
    this.emitNodeTransition(updated, existing.status);
    return updated;
  }

  public async setNodeWorktreePath(
    id: string,
    worktreePath: string | null
  ): Promise<ExecutionRunNode> {
    const existing = await this.getNode(id);
    if (existing === null) {
      throw new Error(`ExecutionRunStore.setNodeWorktreePath: no node with id "${id}".`);
    }
    if (existing.worktreePath === worktreePath) return existing;
    runWithBindings(
      this.db,
      "UPDATE execution_run_nodes SET worktree_path = ?, updated_at = ? WHERE id = ?",
      [worktreePath, new Date().toISOString(), id]
    );
    await this.persist();
    return (await this.getNode(id)) as ExecutionRunNode;
  }

  public onRunTransition(listener: ExecutionRunTransitionListener): () => void {
    this.runListeners.add(listener);
    return () => {
      this.runListeners.delete(listener);
    };
  }

  public onNodeTransition(listener: ExecutionNodeTransitionListener): () => void {
    this.nodeListeners.add(listener);
    return () => {
      this.nodeListeners.delete(listener);
    };
  }

  private emitRunTransition(
    run: ExecutionRun,
    previousStatus: ExecutionRunStatus
  ): void {
    for (const listener of this.runListeners) {
      try {
        listener(run, previousStatus);
      } catch (error) {
        console.error("ExecutionRunStore.transitionRun: listener threw", error);
      }
    }
  }

  private emitNodeTransition(
    node: ExecutionRunNode,
    previousStatus: ExecutionNodeStatus
  ): void {
    for (const listener of this.nodeListeners) {
      try {
        listener(node, previousStatus);
      } catch (error) {
        console.error("ExecutionRunStore.transitionNode: listener threw", error);
      }
    }
  }

  private async persist(): Promise<void> {
    if (this.persistDatabase !== undefined) {
      await this.persistDatabase();
    }
  }

  private upsertNodeModelAssignment(node: ExecutionRunNode): void {
    const selection = node.modelSelection;
    const effective = selection.effective ?? selection.requested;
    runWithBindings(
      this.db,
      `INSERT OR REPLACE INTO execution_node_model_assignments (
        execution_node_id,
        provider,
        requested_model_id,
        effective_provider,
        effective_model_id,
        routing_policy,
        fallback_model_ids_json,
        selection_json,
        created_at,
        updated_at
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      [
        node.id,
        selection.requested.provider,
        selection.requested.id,
        effective.provider,
        effective.id,
        selection.routingPolicy,
        serializeJson(selection.fallbackModelIds),
        serializeJson(selection),
        node.createdAt,
        node.updatedAt
      ]
    );
  }
}
