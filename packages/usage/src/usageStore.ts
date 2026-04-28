import type { Database, SqlValue } from "sql.js";

import type { UsageEvent, UsageQueryFilter } from "./types";

/**
 * Append-only persistence for usage events.
 *
 * Contract: `add` / `addBatch` are the only normal mutations. There is no
 * `update` surface, so corrections are recorded as additional events. This
 * aligns with the history-store realm guarantees from Phase 0 and lets
 * rollups be recomputed deterministically from the raw event log.
 *
 * `SqliteUsageStore` below stays usable as an in-memory implementation for
 * tests, and switches to persisted `usage_events` rows when constructed with a
 * sql.js database.
 */
export interface UsageStore {
  add(event: UsageEvent): void;
  addBatch(events: Iterable<UsageEvent>): void;
  query(filter: UsageQueryFilter): readonly UsageEvent[];
  /**
   * Phase 7 retention sweeper hook. Removes events whose `occurredAt` is
   * strictly less than `thresholdIso` and returns the deletion count.
   * `add`/`addBatch` remain the only mutation paths in normal operation; this
   * method is documented for the retention sweeper only.
   */
  purgeOlderThan(thresholdIso: string): number;
}

/**
 * Optional callback invoked after persisted rows are inserted or purged. The
 * store surface is synchronous, so async persist failures are logged rather
 * than propagated.
 */
export type UsageStorePersistCallback = () => void | Promise<void>;

export interface SqliteUsageStoreOptions {
  readonly database?: Database | null;
  readonly persist?: UsageStorePersistCallback;
}

/**
 * `UsageStore` keyed by event id. With no constructor args it uses an in-memory
 * map. When supplied a sql.js database, it reads/writes the `usage_events`
 * table and preserves first-write-wins via `INSERT OR IGNORE`.
 */
export class SqliteUsageStore implements UsageStore {
  private readonly events = new Map<string, UsageEvent>();
  private readonly database: Database | null;
  private readonly persist: UsageStorePersistCallback | null;

  public constructor();
  public constructor(database: Database, persist?: UsageStorePersistCallback);
  public constructor(options: SqliteUsageStoreOptions);
  public constructor(
    databaseOrOptions?: Database | SqliteUsageStoreOptions,
    persist?: UsageStorePersistCallback
  ) {
    if (databaseOrOptions === undefined) {
      this.database = null;
      this.persist = null;
      return;
    }
    if (isDatabase(databaseOrOptions)) {
      this.database = databaseOrOptions;
      this.persist = persist ?? null;
      return;
    }
    this.database = databaseOrOptions.database ?? null;
    this.persist = databaseOrOptions.persist ?? null;
  }

  public add(event: UsageEvent): void {
    if (this.database !== null) {
      const inserted = insertEvent(this.database, event);
      if (inserted) {
        this.persistQuietly();
      }
      return;
    }
    if (this.events.has(event.id)) {
      return;
    }
    this.events.set(event.id, event);
  }

  public addBatch(events: Iterable<UsageEvent>): void {
    if (this.database !== null) {
      let inserted = false;
      const statement = this.database.prepare(INSERT_USAGE_EVENT_SQL);
      try {
        for (const event of events) {
          statement.run(eventToSqlParameters(event));
          inserted = safeRowsModified(this.database) > 0 || inserted;
        }
      } finally {
        statement.free();
      }
      if (inserted) {
        this.persistQuietly();
      }
      return;
    }
    for (const event of events) {
      this.add(event);
    }
  }

  public purgeOlderThan(thresholdIso: string): number {
    if (this.database !== null) {
      const statement = this.database.prepare(
        "DELETE FROM usage_events WHERE occurred_at < ?"
      );
      try {
        statement.run([thresholdIso]);
        const removed = safeRowsModified(this.database);
        if (removed > 0) {
          this.persistQuietly();
        }
        return removed;
      } finally {
        statement.free();
      }
    }

    let removed = 0;
    for (const [id, event] of this.events) {
      if (event.occurredAt < thresholdIso) {
        this.events.delete(id);
        removed += 1;
      }
    }
    return removed;
  }

  public query(filter: UsageQueryFilter): readonly UsageEvent[] {
    if (this.database !== null) {
      return queryDatabase(this.database, filter);
    }

    const results: UsageEvent[] = [];
    for (const event of this.events.values()) {
      if (!matchesFilter(event, filter)) {
        continue;
      }
      results.push(event);
    }
    // Stable chronological order is the most useful default for downstream
    // rollups; ties broken by id so the result is deterministic.
    results.sort((a, b) => {
      if (a.occurredAt !== b.occurredAt) {
        return a.occurredAt < b.occurredAt ? -1 : 1;
      }
      return a.id < b.id ? -1 : a.id > b.id ? 1 : 0;
    });
    return results;
  }

  private persistQuietly(): void {
    if (this.persist === null) {
      return;
    }
    try {
      const result = this.persist();
      if (isPromiseLike(result)) {
        result.catch((error: unknown) => {
          console.error("SqliteUsageStore: persist callback failed", error);
        });
      }
    } catch (error) {
      console.error("SqliteUsageStore: persist callback failed", error);
    }
  }
}

const INSERT_USAGE_EVENT_SQL = `INSERT OR IGNORE INTO usage_events (
  id,
  kind,
  runtime,
  provider,
  mission_id,
  project_id,
  occurred_at,
  input_tokens,
  output_tokens,
  cache_read_tokens,
  cache_write_tokens,
  reasoning_tokens,
  cost_usd,
  model,
  payload_json
) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`;

interface UsageEventRow {
  readonly id: SqlValue;
  readonly kind: SqlValue;
  readonly runtime: SqlValue;
  readonly provider: SqlValue;
  readonly mission_id: SqlValue;
  readonly project_id: SqlValue;
  readonly occurred_at: SqlValue;
  readonly input_tokens: SqlValue;
  readonly output_tokens: SqlValue;
  readonly cache_read_tokens: SqlValue;
  readonly cache_write_tokens: SqlValue;
  readonly reasoning_tokens: SqlValue;
  readonly cost_usd: SqlValue;
  readonly model: SqlValue;
  readonly payload_json: SqlValue;
}

function insertEvent(database: Database, event: UsageEvent): boolean {
  const statement = database.prepare(INSERT_USAGE_EVENT_SQL);
  try {
    statement.run(eventToSqlParameters(event));
    return safeRowsModified(database) > 0;
  } finally {
    statement.free();
  }
}

function eventToSqlParameters(event: UsageEvent): SqlValue[] {
  return [
    event.id,
    event.kind,
    event.runtime,
    event.provider,
    event.missionId,
    event.projectId,
    event.occurredAt,
    event.inputTokens,
    event.outputTokens,
    event.cacheReadTokens,
    event.cacheWriteTokens,
    event.reasoningTokens,
    event.costUsd,
    event.model,
    JSON.stringify(event.payload)
  ];
}

function queryDatabase(database: Database, filter: UsageQueryFilter): readonly UsageEvent[] {
  const clauses: string[] = [];
  const parameters: SqlValue[] = [];

  if (filter.missionId !== undefined) {
    clauses.push("mission_id = ?");
    parameters.push(filter.missionId);
  }
  if (filter.projectId !== undefined) {
    clauses.push("project_id = ?");
    parameters.push(filter.projectId);
  }
  if (filter.runtime !== undefined) {
    clauses.push("runtime = ?");
    parameters.push(filter.runtime);
  }
  if (filter.provider !== undefined) {
    clauses.push("provider = ?");
    parameters.push(filter.provider);
  }
  if (filter.model !== undefined) {
    clauses.push("model = ?");
    parameters.push(filter.model);
  }
  if (filter.dateRange !== undefined) {
    clauses.push("occurred_at >= ?");
    parameters.push(filter.dateRange.start);
    clauses.push("occurred_at <= ?");
    parameters.push(filter.dateRange.end);
  }

  const whereClause = clauses.length > 0 ? `WHERE ${clauses.join(" AND ")}` : "";
  const statement = database.prepare(
    `SELECT
       id,
       kind,
       runtime,
       provider,
       mission_id,
       project_id,
       occurred_at,
       input_tokens,
       output_tokens,
       cache_read_tokens,
       cache_write_tokens,
       reasoning_tokens,
       cost_usd,
       model,
       payload_json
     FROM usage_events
     ${whereClause}
     ORDER BY occurred_at ASC, id ASC`
  );

  const results: UsageEvent[] = [];
  try {
    statement.bind(parameters);
    while (statement.step()) {
      results.push(rowToUsageEvent(statement.getAsObject() as unknown as UsageEventRow));
    }
  } finally {
    statement.free();
  }
  return results;
}

function rowToUsageEvent(row: UsageEventRow): UsageEvent {
  return {
    id: sqlString(row.id),
    kind: sqlString(row.kind) as UsageEvent["kind"],
    runtime: sqlString(row.runtime) as UsageEvent["runtime"],
    provider: sqlString(row.provider) as UsageEvent["provider"],
    missionId: sqlNullableString(row.mission_id),
    projectId: sqlNullableString(row.project_id),
    occurredAt: sqlString(row.occurred_at),
    inputTokens: sqlNumber(row.input_tokens),
    outputTokens: sqlNumber(row.output_tokens),
    cacheReadTokens: sqlNumber(row.cache_read_tokens),
    cacheWriteTokens: sqlNumber(row.cache_write_tokens),
    reasoningTokens: sqlNumber(row.reasoning_tokens),
    costUsd: sqlNullableNumber(row.cost_usd),
    model: sqlNullableString(row.model),
    payload: parsePayload(sqlString(row.payload_json), sqlString(row.id))
  };
}

function parsePayload(value: string, id: string): Readonly<Record<string, unknown>> {
  try {
    const parsed = JSON.parse(value) as unknown;
    if (parsed !== null && typeof parsed === "object" && !Array.isArray(parsed)) {
      return parsed as Readonly<Record<string, unknown>>;
    }
  } catch (error) {
    console.error(`SqliteUsageStore: failed to parse payload for event ${id}`, error);
  }
  return {};
}

function safeRowsModified(database: Database): number {
  const rowsModified = database.getRowsModified();
  return Number.isFinite(rowsModified) ? rowsModified : 0;
}

function sqlString(value: SqlValue): string {
  if (typeof value === "string") {
    return value;
  }
  if (typeof value === "number") {
    return String(value);
  }
  if (value instanceof Uint8Array) {
    return new TextDecoder().decode(value);
  }
  return "";
}

function sqlNullableString(value: SqlValue): string | null {
  if (value === null) {
    return null;
  }
  return sqlString(value);
}

function sqlNumber(value: SqlValue): number {
  if (typeof value === "number") {
    return value;
  }
  if (typeof value === "string") {
    const parsed = Number(value);
    return Number.isFinite(parsed) ? parsed : 0;
  }
  return 0;
}

function sqlNullableNumber(value: SqlValue): number | null {
  if (value === null) {
    return null;
  }
  return sqlNumber(value);
}

function isDatabase(value: Database | SqliteUsageStoreOptions): value is Database {
  return typeof (value as Database).prepare === "function";
}

function isPromiseLike(value: unknown): value is PromiseLike<void> {
  return (
    value !== null &&
    typeof value === "object" &&
    typeof (value as PromiseLike<void>).then === "function"
  );
}

function matchesFilter(event: UsageEvent, filter: UsageQueryFilter): boolean {
  if (filter.missionId !== undefined && event.missionId !== filter.missionId) {
    return false;
  }
  if (filter.projectId !== undefined && event.projectId !== filter.projectId) {
    return false;
  }
  if (filter.runtime !== undefined && event.runtime !== filter.runtime) {
    return false;
  }
  if (filter.provider !== undefined && event.provider !== filter.provider) {
    return false;
  }
  if (filter.model !== undefined && event.model !== filter.model) {
    return false;
  }
  if (filter.dateRange !== undefined) {
    if (event.occurredAt < filter.dateRange.start) {
      return false;
    }
    if (event.occurredAt > filter.dateRange.end) {
      return false;
    }
  }
  return true;
}
