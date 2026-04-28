import type { Database, SqlValue } from "sql.js";

import type {
  AndromedaEvent,
  AndromedaEventKind,
  GalaxyPosition,
  LevelOfDetailState,
  ProjectCatalogEntry,
  ProjectLifecycleState
} from "@andromeda/shared/domain/types";

export interface CatalogListOptions {
  readonly lifecycle?: ProjectLifecycleState;
  readonly includeArchived?: boolean;
  readonly searchTerm?: string;
  readonly limit?: number;
  readonly offset?: number;
}

export interface CatalogRepository {
  upsert(entry: ProjectCatalogEntry): Promise<void>;
  getById(projectId: string): Promise<ProjectCatalogEntry | null>;
  getByPath(absolutePath: string): Promise<ProjectCatalogEntry | null>;
  list(options?: CatalogListOptions): Promise<readonly ProjectCatalogEntry[]>;
  delete(projectId: string): Promise<void>;
  setLifecycle(projectId: string, lifecycle: ProjectLifecycleState): Promise<void>;
}

export type ScanRunStatus = "running" | "complete" | "failed";

export interface ScanRecord {
  readonly id: string;
  readonly root: string;
  readonly startedAt: string;
  readonly completedAt: string | null;
  readonly durationMs: number | null;
  readonly entryCount: number | null;
  readonly status: ScanRunStatus;
}

export interface ScanEntrySnapshot {
  readonly scanId: string;
  readonly projectId: string;
  readonly entrySnapshot: ProjectCatalogEntry;
  readonly snapshotAt: string;
}

export interface ScanRepository {
  recordScanStart(record: Omit<ScanRecord, "completedAt" | "durationMs" | "entryCount">): Promise<void>;
  recordScanComplete(scanId: string, completedAt: string, durationMs: number, entryCount: number): Promise<void>;
  recordScanEntry(snapshot: ScanEntrySnapshot): Promise<void>;
  listScans(limit?: number): Promise<readonly ScanRecord[]>;
  listScanEntries(scanId: string): Promise<readonly ScanEntrySnapshot[]>;
}

export interface SettingsRepository {
  get<T>(key: string): Promise<T | null>;
  set<T>(key: string, value: T): Promise<void>;
  delete(key: string): Promise<void>;
  entries(): Promise<ReadonlyArray<readonly [string, unknown]>>;
}

export interface EventFilter {
  readonly kinds?: readonly AndromedaEventKind[];
  readonly projectId?: string;
  readonly missionId?: string;
  readonly workerId?: string;
  readonly since?: string;
  readonly until?: string;
  readonly limit?: number;
}

export interface EventRepository {
  append(event: AndromedaEvent): Promise<void>;
  list(filter?: EventFilter): Promise<readonly AndromedaEvent[]>;
}

export interface SelectedStarListOptions {
  readonly includeDormant?: boolean;
  readonly includeHidden?: boolean;
  readonly includeArchived?: boolean;
  readonly onlyPinned?: boolean;
}

export interface SelectedStarRecord {
  readonly projectId: string;
  readonly selectedAt: string;
  readonly pinned: boolean;
  readonly dormant: boolean;
  readonly hidden: boolean;
  readonly archived: boolean;
}

export interface SelectedStarRepository {
  select(projectId: string, selectedAt: string): Promise<void>;
  deselect(projectId: string): Promise<void>;
  pin(projectId: string): Promise<void>;
  unpin(projectId: string): Promise<void>;
  markDormant(projectId: string, dormant: boolean): Promise<void>;
  markHidden(projectId: string, hidden: boolean): Promise<void>;
  markArchived(projectId: string, archived: boolean): Promise<void>;
  list(options?: SelectedStarListOptions): Promise<readonly SelectedStarRecord[]>;
}

export interface LayoutRecord {
  readonly projectId: string;
  readonly position: GalaxyPosition;
  readonly radius: number;
  readonly surfaceDensity: number;
  readonly lodState: LevelOfDetailState;
  readonly layoutVersion: number;
  readonly updatedAt: string;
}

export interface LayoutRepository {
  upsert(record: LayoutRecord): Promise<void>;
  get(projectId: string): Promise<LayoutRecord | null>;
  list(): Promise<readonly LayoutRecord[]>;
}

export type ActionRecordStatus = "requested" | "executed" | "denied-by-policy" | "failed";

export interface ActionRecord {
  readonly id: string;
  readonly projectId: string;
  readonly kind: string;
  readonly payload: Readonly<Record<string, unknown>>;
  readonly status: ActionRecordStatus;
  readonly requestedAt: string;
  readonly completedAt: string | null;
  readonly deniedReason: string | null;
}

export interface ActionRepository {
  recordRequest(
    record: Omit<ActionRecord, "status" | "completedAt" | "deniedReason"> & {
      readonly status: Extract<ActionRecordStatus, "requested">;
    }
  ): Promise<void>;
  recordCompletion(actionId: string, completedAt: string, status: Extract<ActionRecordStatus, "executed" | "failed">): Promise<void>;
  recordDenial(actionId: string, deniedReason: string, completedAt: string): Promise<void>;
  listForProject(projectId: string, limit?: number): Promise<readonly ActionRecord[]>;
}

export interface GrowthSnapshotRecord {
  readonly id: string;
  readonly projectId: string;
  readonly capturedAt: string;
  readonly fileCount: number;
  readonly linesOfCode: number;
  readonly linesByLanguage: Readonly<Record<string, number>>;
}

export interface GrowthRepository {
  appendSnapshot(snapshot: GrowthSnapshotRecord): Promise<void>;
  latestForProject(projectId: string): Promise<GrowthSnapshotRecord | null>;
  historyForProject(projectId: string, limit?: number): Promise<readonly GrowthSnapshotRecord[]>;
}

// ---------------------------------------------------------------------------
// Helpers
// ---------------------------------------------------------------------------

type BindValue = string | number | null;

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

function asString(value: SqlValue | undefined): string {
  if (typeof value !== "string") {
    throw new Error(`expected string column, got ${typeof value}`);
  }
  return value;
}

function asNullableString(value: SqlValue | undefined): string | null {
  if (value === null || value === undefined) {
    return null;
  }
  if (typeof value !== "string") {
    throw new Error(`expected nullable string column, got ${typeof value}`);
  }
  return value;
}

function asNumber(value: SqlValue | undefined): number {
  if (typeof value !== "number") {
    throw new Error(`expected number column, got ${typeof value}`);
  }
  return value;
}

function asNullableNumber(value: SqlValue | undefined): number | null {
  if (value === null || value === undefined) {
    return null;
  }
  if (typeof value !== "number") {
    throw new Error(`expected nullable number column, got ${typeof value}`);
  }
  return value;
}

function asBoolean(value: SqlValue | undefined): boolean {
  if (typeof value !== "number") {
    throw new Error(`expected integer-as-boolean column, got ${typeof value}`);
  }
  return value !== 0;
}

function parseJson<T>(raw: string, contextLabel: string): T {
  try {
    return JSON.parse(raw) as T;
  } catch (error) {
    console.error(`repository: failed to parse JSON column (${contextLabel})`, error);
    throw error;
  }
}

// ---------------------------------------------------------------------------
// CatalogRepository
// ---------------------------------------------------------------------------

const CATALOG_COLUMNS = `id, name, absolute_path, stack_json, git_state_json, metrics_json,
  readme_summary, dev_actions_json, local_urls_json, lifecycle, created_at, updated_at`;

function rowToCatalogEntry(row: Readonly<Record<string, SqlValue>>): ProjectCatalogEntry {
  const id = asString(row["id"]);
  return {
    id,
    name: asString(row["name"]),
    absolutePath: asString(row["absolute_path"]),
    stack: parseJson(asString(row["stack_json"]), `catalog_entries.stack_json id=${id}`),
    gitState: parseJson(asString(row["git_state_json"]), `catalog_entries.git_state_json id=${id}`),
    metrics: parseJson(asString(row["metrics_json"]), `catalog_entries.metrics_json id=${id}`),
    readmeSummary: asNullableString(row["readme_summary"]),
    devActions: parseJson(
      asString(row["dev_actions_json"]),
      `catalog_entries.dev_actions_json id=${id}`
    ),
    localUrls: parseJson(
      asString(row["local_urls_json"]),
      `catalog_entries.local_urls_json id=${id}`
    ),
    lifecycle: asString(row["lifecycle"]) as ProjectLifecycleState
  };
}

class SqlJsCatalogRepository implements CatalogRepository {
  public constructor(private readonly db: Database) {}

  public async upsert(entry: ProjectCatalogEntry): Promise<void> {
    const nowIso = new Date().toISOString();
    const sql = `INSERT INTO catalog_entries (${CATALOG_COLUMNS})
      VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
      ON CONFLICT(id) DO UPDATE SET
        name = excluded.name,
        absolute_path = excluded.absolute_path,
        stack_json = excluded.stack_json,
        git_state_json = excluded.git_state_json,
        metrics_json = excluded.metrics_json,
        readme_summary = excluded.readme_summary,
        dev_actions_json = excluded.dev_actions_json,
        local_urls_json = excluded.local_urls_json,
        lifecycle = catalog_entries.lifecycle,
        updated_at = excluded.updated_at`;

    try {
      runWithBindings(this.db, sql, [
        entry.id,
        entry.name,
        entry.absolutePath,
        JSON.stringify(entry.stack),
        JSON.stringify(entry.gitState),
        JSON.stringify(entry.metrics),
        entry.readmeSummary,
        JSON.stringify(entry.devActions),
        JSON.stringify(entry.localUrls),
        entry.lifecycle,
        nowIso,
        nowIso
      ]);
    } catch (error) {
      console.error(`catalogRepository: failed to upsert ${entry.id}`, error);
      throw error;
    }
  }

  public async getById(projectId: string): Promise<ProjectCatalogEntry | null> {
    const rows = selectRows(
      this.db,
      `SELECT ${CATALOG_COLUMNS} FROM catalog_entries WHERE id = ?`,
      [projectId]
    );
    if (rows.length === 0) {
      return null;
    }
    return rowToCatalogEntry(rows[0] as Readonly<Record<string, SqlValue>>);
  }

  public async getByPath(absolutePath: string): Promise<ProjectCatalogEntry | null> {
    const rows = selectRows(
      this.db,
      `SELECT ${CATALOG_COLUMNS} FROM catalog_entries WHERE absolute_path = ?`,
      [absolutePath]
    );
    if (rows.length === 0) {
      return null;
    }
    return rowToCatalogEntry(rows[0] as Readonly<Record<string, SqlValue>>);
  }

  public async list(options?: CatalogListOptions): Promise<readonly ProjectCatalogEntry[]> {
    const clauses: string[] = [];
    const parameters: BindValue[] = [];

    if (options?.lifecycle !== undefined) {
      clauses.push("lifecycle = ?");
      parameters.push(options.lifecycle);
    }
    if (options?.searchTerm !== undefined && options.searchTerm.length > 0) {
      clauses.push("(name LIKE ? OR absolute_path LIKE ?)");
      const pattern = `%${options.searchTerm}%`;
      parameters.push(pattern);
      parameters.push(pattern);
    }
    const whereClause = clauses.length > 0 ? `WHERE ${clauses.join(" AND ")}` : "";

    let limitClause = "";
    if (options?.limit !== undefined) {
      limitClause += ` LIMIT ${Math.max(0, Math.floor(options.limit))}`;
    }
    if (options?.offset !== undefined) {
      limitClause += ` OFFSET ${Math.max(0, Math.floor(options.offset))}`;
    }

    const rows = selectRows(
      this.db,
      `SELECT ${CATALOG_COLUMNS} FROM catalog_entries ${whereClause} ORDER BY name ASC${limitClause}`,
      parameters
    );
    return rows.map((row) => rowToCatalogEntry(row));
  }

  public async delete(projectId: string): Promise<void> {
    runWithBindings(this.db, "DELETE FROM catalog_entries WHERE id = ?", [projectId]);
  }

  public async setLifecycle(
    projectId: string,
    lifecycle: ProjectLifecycleState
  ): Promise<void> {
    runWithBindings(
      this.db,
      "UPDATE catalog_entries SET lifecycle = ?, updated_at = ? WHERE id = ?",
      [lifecycle, new Date().toISOString(), projectId]
    );
  }
}

// ---------------------------------------------------------------------------
// ScanRepository
// ---------------------------------------------------------------------------

class SqlJsScanRepository implements ScanRepository {
  public constructor(private readonly db: Database) {}

  public async recordScanStart(
    record: Omit<ScanRecord, "completedAt" | "durationMs" | "entryCount">
  ): Promise<void> {
    runWithBindings(
      this.db,
      `INSERT INTO scans (id, root, started_at, completed_at, duration_ms, entry_count, status)
       VALUES (?, ?, ?, NULL, NULL, NULL, ?)`,
      [record.id, record.root, record.startedAt, record.status]
    );
  }

  public async recordScanComplete(
    scanId: string,
    completedAt: string,
    durationMs: number,
    entryCount: number
  ): Promise<void> {
    runWithBindings(
      this.db,
      `UPDATE scans
         SET completed_at = ?,
             duration_ms = ?,
             entry_count = ?,
             status = 'complete'
       WHERE id = ?`,
      [completedAt, durationMs, entryCount, scanId]
    );
  }

  public async recordScanEntry(snapshot: ScanEntrySnapshot): Promise<void> {
    // Append-only invariant: scan_entries has no UPDATE path. The PRIMARY KEY
    // (scan_id, project_id) prevents accidental rewrites of an immutable
    // scan snapshot.
    runWithBindings(
      this.db,
      `INSERT INTO scan_entries (scan_id, project_id, entry_snapshot_json, snapshot_at)
       VALUES (?, ?, ?, ?)`,
      [
        snapshot.scanId,
        snapshot.projectId,
        JSON.stringify(snapshot.entrySnapshot),
        snapshot.snapshotAt
      ]
    );
  }

  public async listScans(limit?: number): Promise<readonly ScanRecord[]> {
    const limitClause = limit !== undefined ? ` LIMIT ${Math.max(0, Math.floor(limit))}` : "";
    const rows = selectRows(
      this.db,
      `SELECT id, root, started_at, completed_at, duration_ms, entry_count, status
         FROM scans
         ORDER BY started_at DESC${limitClause}`,
      []
    );
    return rows.map((row) => ({
      id: asString(row["id"]),
      root: asString(row["root"]),
      startedAt: asString(row["started_at"]),
      completedAt: asNullableString(row["completed_at"]),
      durationMs: asNullableNumber(row["duration_ms"]),
      entryCount: asNullableNumber(row["entry_count"]),
      status: asString(row["status"]) as ScanRunStatus
    }));
  }

  public async listScanEntries(scanId: string): Promise<readonly ScanEntrySnapshot[]> {
    const rows = selectRows(
      this.db,
      `SELECT scan_id, project_id, entry_snapshot_json, snapshot_at
         FROM scan_entries
         WHERE scan_id = ?
         ORDER BY snapshot_at ASC, project_id ASC`,
      [scanId]
    );
    return rows.map((row) => {
      const projectId = asString(row["project_id"]);
      return {
        scanId: asString(row["scan_id"]),
        projectId,
        entrySnapshot: parseJson<ProjectCatalogEntry>(
          asString(row["entry_snapshot_json"]),
          `scan_entries.entry_snapshot_json projectId=${projectId}`
        ),
        snapshotAt: asString(row["snapshot_at"])
      };
    });
  }
}

// ---------------------------------------------------------------------------
// SettingsRepository
// ---------------------------------------------------------------------------

class SqlJsSettingsRepository implements SettingsRepository {
  public constructor(private readonly db: Database) {}

  public async get<T>(key: string): Promise<T | null> {
    const rows = selectRows(this.db, "SELECT value_json FROM settings WHERE key = ?", [key]);
    if (rows.length === 0) {
      return null;
    }
    const row = rows[0] as Readonly<Record<string, SqlValue>>;
    return parseJson<T>(asString(row["value_json"]), `settings.value_json key=${key}`);
  }

  public async set<T>(key: string, value: T): Promise<void> {
    runWithBindings(
      this.db,
      `INSERT INTO settings (key, value_json, updated_at)
         VALUES (?, ?, ?)
         ON CONFLICT(key) DO UPDATE SET
           value_json = excluded.value_json,
           updated_at = excluded.updated_at`,
      [key, JSON.stringify(value), new Date().toISOString()]
    );
  }

  public async delete(key: string): Promise<void> {
    runWithBindings(this.db, "DELETE FROM settings WHERE key = ?", [key]);
  }

  public async entries(): Promise<ReadonlyArray<readonly [string, unknown]>> {
    const rows = selectRows(this.db, "SELECT key, value_json FROM settings ORDER BY key ASC", []);
    return rows.map((row) => {
      const key = asString(row["key"]);
      const valueJson = asString(row["value_json"]);
      const value = parseJson<unknown>(valueJson, `settings.value_json key=${key}`);
      return [key, value] as const;
    });
  }
}

// ---------------------------------------------------------------------------
// EventRepository
// ---------------------------------------------------------------------------

class SqlJsEventRepository implements EventRepository {
  public constructor(private readonly db: Database) {}

  public async append(event: AndromedaEvent): Promise<void> {
    runWithBindings(
      this.db,
      `INSERT INTO events (id, kind, occurred_at, project_id, mission_id, worker_id, payload_json)
         VALUES (?, ?, ?, ?, ?, ?, ?)`,
      [
        event.id,
        event.kind,
        event.occurredAt,
        event.projectId,
        event.missionId,
        event.workerId,
        JSON.stringify(event.payload)
      ]
    );
  }

  public async list(filter?: EventFilter): Promise<readonly AndromedaEvent[]> {
    const clauses: string[] = [];
    const parameters: BindValue[] = [];

    if (filter?.kinds && filter.kinds.length > 0) {
      const placeholders = filter.kinds.map(() => "?").join(", ");
      clauses.push(`kind IN (${placeholders})`);
      for (const kind of filter.kinds) {
        parameters.push(kind);
      }
    }
    if (filter?.projectId !== undefined) {
      clauses.push("project_id = ?");
      parameters.push(filter.projectId);
    }
    if (filter?.missionId !== undefined) {
      clauses.push("mission_id = ?");
      parameters.push(filter.missionId);
    }
    if (filter?.workerId !== undefined) {
      clauses.push("worker_id = ?");
      parameters.push(filter.workerId);
    }
    if (filter?.since !== undefined) {
      // Strictly-greater so callers can pass the last seen timestamp without
      // re-receiving the boundary entry. MissionDetailView's incremental
      // poll relies on this.
      clauses.push("occurred_at > ?");
      parameters.push(filter.since);
    }
    if (filter?.until !== undefined) {
      clauses.push("occurred_at <= ?");
      parameters.push(filter.until);
    }
    const whereClause = clauses.length > 0 ? `WHERE ${clauses.join(" AND ")}` : "";
    const limitClause =
      filter?.limit !== undefined ? ` LIMIT ${Math.max(0, Math.floor(filter.limit))}` : "";

    const rows = selectRows(
      this.db,
      `SELECT id, kind, occurred_at, project_id, mission_id, worker_id, payload_json
         FROM events
         ${whereClause}
         ORDER BY occurred_at ASC, id ASC${limitClause}`,
      parameters
    );
    return rows.map((row) => {
      const id = asString(row["id"]);
      return {
        id,
        kind: asString(row["kind"]) as AndromedaEventKind,
        occurredAt: asString(row["occurred_at"]),
        projectId: asNullableString(row["project_id"]),
        missionId: asNullableString(row["mission_id"]),
        workerId: asNullableString(row["worker_id"]),
        payload: parseJson<Record<string, unknown>>(
          asString(row["payload_json"]),
          `events.payload_json id=${id}`
        )
      };
    });
  }
}

// ---------------------------------------------------------------------------
// SelectedStarRepository
// ---------------------------------------------------------------------------

class SqlJsSelectedStarRepository implements SelectedStarRepository {
  public constructor(private readonly db: Database) {}

  public async select(projectId: string, selectedAt: string): Promise<void> {
    runWithBindings(
      this.db,
      `INSERT INTO selected_stars (project_id, selected_at, pinned, dormant, hidden, archived)
         VALUES (?, ?, 0, 0, 0, 0)
         ON CONFLICT(project_id) DO UPDATE SET selected_at = excluded.selected_at`,
      [projectId, selectedAt]
    );
  }

  public async deselect(projectId: string): Promise<void> {
    runWithBindings(this.db, "DELETE FROM selected_stars WHERE project_id = ?", [projectId]);
  }

  public async pin(projectId: string): Promise<void> {
    await this.setFlag(projectId, "pinned", true);
  }

  public async unpin(projectId: string): Promise<void> {
    await this.setFlag(projectId, "pinned", false);
  }

  public async markDormant(projectId: string, dormant: boolean): Promise<void> {
    await this.setFlag(projectId, "dormant", dormant);
  }

  public async markHidden(projectId: string, hidden: boolean): Promise<void> {
    await this.setFlag(projectId, "hidden", hidden);
  }

  public async markArchived(projectId: string, archived: boolean): Promise<void> {
    await this.setFlag(projectId, "archived", archived);
  }

  public async list(
    options?: SelectedStarListOptions
  ): Promise<readonly SelectedStarRecord[]> {
    const clauses: string[] = [];
    const includeDormant = options?.includeDormant ?? false;
    const includeHidden = options?.includeHidden ?? false;
    const includeArchived = options?.includeArchived ?? false;
    const onlyPinned = options?.onlyPinned ?? false;

    if (!includeDormant) {
      clauses.push("dormant = 0");
    }
    if (!includeHidden) {
      clauses.push("hidden = 0");
    }
    if (!includeArchived) {
      clauses.push("archived = 0");
    }
    if (onlyPinned) {
      clauses.push("pinned = 1");
    }
    const whereClause = clauses.length > 0 ? `WHERE ${clauses.join(" AND ")}` : "";

    const rows = selectRows(
      this.db,
      `SELECT project_id, selected_at, pinned, dormant, hidden, archived
         FROM selected_stars
         ${whereClause}
         ORDER BY selected_at DESC`,
      []
    );
    return rows.map((row) => ({
      projectId: asString(row["project_id"]),
      selectedAt: asString(row["selected_at"]),
      pinned: asBoolean(row["pinned"]),
      dormant: asBoolean(row["dormant"]),
      hidden: asBoolean(row["hidden"]),
      archived: asBoolean(row["archived"])
    }));
  }

  private async setFlag(
    projectId: string,
    column: "pinned" | "dormant" | "hidden" | "archived",
    value: boolean
  ): Promise<void> {
    // Inserts a base row if missing; this lets a caller `pin` a project
    // without first calling `select`. The selected_at fallback uses now().
    const nowIso = new Date().toISOString();
    const flagInt = value ? 1 : 0;
    runWithBindings(
      this.db,
      `INSERT INTO selected_stars (project_id, selected_at, pinned, dormant, hidden, archived)
         VALUES (?, ?, ?, ?, ?, ?)
         ON CONFLICT(project_id) DO UPDATE SET ${column} = excluded.${column}`,
      [
        projectId,
        nowIso,
        column === "pinned" ? flagInt : 0,
        column === "dormant" ? flagInt : 0,
        column === "hidden" ? flagInt : 0,
        column === "archived" ? flagInt : 0
      ]
    );
  }
}

// ---------------------------------------------------------------------------
// LayoutRepository
// ---------------------------------------------------------------------------

class SqlJsLayoutRepository implements LayoutRepository {
  public constructor(private readonly db: Database) {}

  public async upsert(record: LayoutRecord): Promise<void> {
    runWithBindings(
      this.db,
      `INSERT INTO layouts (project_id, position_x, position_y, position_z, radius,
         surface_density, lod_state, layout_version, updated_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)
         ON CONFLICT(project_id) DO UPDATE SET
           position_x = excluded.position_x,
           position_y = excluded.position_y,
           position_z = excluded.position_z,
           radius = excluded.radius,
           surface_density = excluded.surface_density,
           lod_state = excluded.lod_state,
           layout_version = excluded.layout_version,
           updated_at = excluded.updated_at`,
      [
        record.projectId,
        record.position.x,
        record.position.y,
        record.position.z,
        record.radius,
        record.surfaceDensity,
        record.lodState,
        record.layoutVersion,
        record.updatedAt
      ]
    );
  }

  public async get(projectId: string): Promise<LayoutRecord | null> {
    const rows = selectRows(
      this.db,
      `SELECT project_id, position_x, position_y, position_z, radius, surface_density,
              lod_state, layout_version, updated_at
         FROM layouts
         WHERE project_id = ?`,
      [projectId]
    );
    if (rows.length === 0) {
      return null;
    }
    return rowToLayout(rows[0] as Readonly<Record<string, SqlValue>>);
  }

  public async list(): Promise<readonly LayoutRecord[]> {
    const rows = selectRows(
      this.db,
      `SELECT project_id, position_x, position_y, position_z, radius, surface_density,
              lod_state, layout_version, updated_at
         FROM layouts
         ORDER BY project_id ASC`,
      []
    );
    return rows.map((row) => rowToLayout(row));
  }
}

function rowToLayout(row: Readonly<Record<string, SqlValue>>): LayoutRecord {
  return {
    projectId: asString(row["project_id"]),
    position: {
      x: asNumber(row["position_x"]),
      y: asNumber(row["position_y"]),
      z: asNumber(row["position_z"])
    },
    radius: asNumber(row["radius"]),
    surfaceDensity: asNumber(row["surface_density"]),
    lodState: asString(row["lod_state"]) as LevelOfDetailState,
    layoutVersion: asNumber(row["layout_version"]),
    updatedAt: asString(row["updated_at"])
  };
}

// ---------------------------------------------------------------------------
// ActionRepository
// ---------------------------------------------------------------------------

class SqlJsActionRepository implements ActionRepository {
  public constructor(private readonly db: Database) {}

  public async recordRequest(
    record: Omit<ActionRecord, "status" | "completedAt" | "deniedReason"> & {
      readonly status: Extract<ActionRecordStatus, "requested">;
    }
  ): Promise<void> {
    runWithBindings(
      this.db,
      `INSERT INTO actions (id, project_id, kind, payload_json, status, requested_at, completed_at, denied_reason)
         VALUES (?, ?, ?, ?, ?, ?, NULL, NULL)`,
      [
        record.id,
        record.projectId,
        record.kind,
        JSON.stringify(record.payload),
        record.status,
        record.requestedAt
      ]
    );
  }

  public async recordCompletion(
    actionId: string,
    completedAt: string,
    status: Extract<ActionRecordStatus, "executed" | "failed">
  ): Promise<void> {
    runWithBindings(
      this.db,
      "UPDATE actions SET status = ?, completed_at = ? WHERE id = ?",
      [status, completedAt, actionId]
    );
  }

  public async recordDenial(
    actionId: string,
    deniedReason: string,
    completedAt: string
  ): Promise<void> {
    runWithBindings(
      this.db,
      `UPDATE actions
         SET status = 'denied-by-policy',
             completed_at = ?,
             denied_reason = ?
         WHERE id = ?`,
      [completedAt, deniedReason, actionId]
    );
  }

  public async listForProject(
    projectId: string,
    limit?: number
  ): Promise<readonly ActionRecord[]> {
    const limitClause = limit !== undefined ? ` LIMIT ${Math.max(0, Math.floor(limit))}` : "";
    const rows = selectRows(
      this.db,
      `SELECT id, project_id, kind, payload_json, status, requested_at, completed_at, denied_reason
         FROM actions
         WHERE project_id = ?
         ORDER BY requested_at DESC${limitClause}`,
      [projectId]
    );
    return rows.map((row) => {
      const id = asString(row["id"]);
      return {
        id,
        projectId: asString(row["project_id"]),
        kind: asString(row["kind"]),
        payload: parseJson<Record<string, unknown>>(
          asString(row["payload_json"]),
          `actions.payload_json id=${id}`
        ),
        status: asString(row["status"]) as ActionRecordStatus,
        requestedAt: asString(row["requested_at"]),
        completedAt: asNullableString(row["completed_at"]),
        deniedReason: asNullableString(row["denied_reason"])
      };
    });
  }
}

// ---------------------------------------------------------------------------
// GrowthRepository
// ---------------------------------------------------------------------------

class SqlJsGrowthRepository implements GrowthRepository {
  public constructor(private readonly db: Database) {}

  public async appendSnapshot(snapshot: GrowthSnapshotRecord): Promise<void> {
    runWithBindings(
      this.db,
      `INSERT INTO growth_snapshots (id, project_id, captured_at, file_count, lines_of_code, lines_by_language_json)
         VALUES (?, ?, ?, ?, ?, ?)`,
      [
        snapshot.id,
        snapshot.projectId,
        snapshot.capturedAt,
        snapshot.fileCount,
        snapshot.linesOfCode,
        JSON.stringify(snapshot.linesByLanguage)
      ]
    );
  }

  public async latestForProject(projectId: string): Promise<GrowthSnapshotRecord | null> {
    const rows = selectRows(
      this.db,
      `SELECT id, project_id, captured_at, file_count, lines_of_code, lines_by_language_json
         FROM growth_snapshots
         WHERE project_id = ?
         ORDER BY captured_at DESC
         LIMIT 1`,
      [projectId]
    );
    if (rows.length === 0) {
      return null;
    }
    return rowToGrowthSnapshot(rows[0] as Readonly<Record<string, SqlValue>>);
  }

  public async historyForProject(
    projectId: string,
    limit?: number
  ): Promise<readonly GrowthSnapshotRecord[]> {
    const limitClause = limit !== undefined ? ` LIMIT ${Math.max(0, Math.floor(limit))}` : "";
    const rows = selectRows(
      this.db,
      `SELECT id, project_id, captured_at, file_count, lines_of_code, lines_by_language_json
         FROM growth_snapshots
         WHERE project_id = ?
         ORDER BY captured_at DESC${limitClause}`,
      [projectId]
    );
    return rows.map((row) => rowToGrowthSnapshot(row));
  }
}

function rowToGrowthSnapshot(
  row: Readonly<Record<string, SqlValue>>
): GrowthSnapshotRecord {
  const id = asString(row["id"]);
  return {
    id,
    projectId: asString(row["project_id"]),
    capturedAt: asString(row["captured_at"]),
    fileCount: asNumber(row["file_count"]),
    linesOfCode: asNumber(row["lines_of_code"]),
    linesByLanguage: parseJson<Record<string, number>>(
      asString(row["lines_by_language_json"]),
      `growth_snapshots.lines_by_language_json id=${id}`
    )
  };
}

// ---------------------------------------------------------------------------
// Factories
// ---------------------------------------------------------------------------

export function createCatalogRepository(db: Database): CatalogRepository {
  return new SqlJsCatalogRepository(db);
}

export function createScanRepository(db: Database): ScanRepository {
  return new SqlJsScanRepository(db);
}

export function createSettingsRepository(db: Database): SettingsRepository {
  return new SqlJsSettingsRepository(db);
}

export function createEventRepository(db: Database): EventRepository {
  return new SqlJsEventRepository(db);
}

export function createSelectedStarRepository(db: Database): SelectedStarRepository {
  return new SqlJsSelectedStarRepository(db);
}

export function createLayoutRepository(db: Database): LayoutRepository {
  return new SqlJsLayoutRepository(db);
}

export function createActionRepository(db: Database): ActionRepository {
  return new SqlJsActionRepository(db);
}

export function createGrowthRepository(db: Database): GrowthRepository {
  return new SqlJsGrowthRepository(db);
}
