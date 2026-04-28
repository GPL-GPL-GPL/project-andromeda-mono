import type { Database } from "sql.js";

import type {
  AndromedaEvent,
  AndromedaEventKind,
  TelemetryCorrelation
} from "@andromeda/shared/domain/types";

export interface EventLedgerFilter {
  readonly kinds?: readonly AndromedaEventKind[];
  readonly projectId?: string;
  readonly missionId?: string;
  readonly workerId?: string;
  readonly executionRunId?: string;
  readonly executionNodeId?: string;
  readonly sourceEventId?: string;
  readonly traceId?: string;
  readonly fleetRunId?: string;
  readonly laneId?: string;
  readonly since?: string;
  readonly until?: string;
}

/**
 * Append-only ledger for AndromedaEvents. There is intentionally no `update`,
 * `delete`, or `clear` method — once written, an event is immutable. The
 * SQL-bound surface (EventRepository) supplies the storage; this ledger is
 * the storage-agnostic facade callers depend on.
 */
export interface EventLedger {
  append(event: AndromedaEvent): Promise<void>;
  query(filter?: EventLedgerFilter): AsyncIterable<AndromedaEvent>;
}

const INSERT_EVENT_SQL = `INSERT INTO events (
  id,
  kind,
  occurred_at,
  project_id,
  mission_id,
  worker_id,
  payload_json
) VALUES (?, ?, ?, ?, ?, ?, ?)`;

const INSERT_EVENT_CORRELATION_SQL = `INSERT OR REPLACE INTO event_correlations (
  event_id,
  trace_id,
  execution_run_id,
  execution_node_id,
  source_event_id,
  parent_event_id,
  fleet_run_id,
  lane_id,
  wave_index,
  action_kind
) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`;

interface EventRow {
  readonly id: string;
  readonly kind: string;
  readonly occurred_at: string;
  readonly project_id: string | null;
  readonly mission_id: string | null;
  readonly worker_id: string | null;
  readonly payload_json: string;
  readonly trace_id?: string | null;
  readonly execution_run_id?: string | null;
  readonly execution_node_id?: string | null;
  readonly source_event_id?: string | null;
  readonly parent_event_id?: string | null;
  readonly fleet_run_id?: string | null;
  readonly lane_id?: string | null;
  readonly wave_index?: number | null;
  readonly action_kind?: string | null;
}

function readOptionalString(value: string | null | undefined): string | undefined {
  return typeof value === "string" && value.length > 0 ? value : undefined;
}

function rowToCorrelation(row: EventRow): TelemetryCorrelation | undefined {
  const traceId = readOptionalString(row.trace_id);
  if (traceId === undefined) {
    return undefined;
  }
  const executionRunId = readOptionalString(row.execution_run_id);
  const executionNodeId = readOptionalString(row.execution_node_id);
  const sourceEventId = readOptionalString(row.source_event_id);
  const parentEventId = readOptionalString(row.parent_event_id);
  const fleetRunId = readOptionalString(row.fleet_run_id);
  const laneId = readOptionalString(row.lane_id);
  const actionKind = readOptionalString(row.action_kind);
  return {
    traceId,
    ...(executionRunId !== undefined ? { executionRunId } : {}),
    ...(executionNodeId !== undefined ? { executionNodeId } : {}),
    ...(sourceEventId !== undefined ? { sourceEventId } : {}),
    ...(parentEventId !== undefined ? { parentEventId } : {}),
    ...(fleetRunId !== undefined ? { fleetRunId } : {}),
    ...(laneId !== undefined ? { laneId } : {}),
    ...(typeof row.wave_index === "number" ? { waveIndex: row.wave_index } : {}),
    ...(actionKind !== undefined ? { actionKind } : {})
  };
}

function rowToEvent(row: EventRow): AndromedaEvent {
  let payload: Record<string, unknown>;
  try {
    payload = JSON.parse(row.payload_json) as Record<string, unknown>;
  } catch (error) {
    console.error(
      `eventLedger: failed to parse payload_json for event ${row.id}`,
      error
    );
    payload = {};
  }
  const correlation = rowToCorrelation(row);
  return {
    id: row.id,
    kind: row.kind as AndromedaEventKind,
    occurredAt: row.occurred_at,
    projectId: row.project_id,
    missionId: row.mission_id,
    workerId: row.worker_id,
    ...(correlation !== undefined ? { correlation } : {}),
    payload
  };
}

class SqlJsEventLedger implements EventLedger {
  public constructor(private readonly db: Database) {}

  public async append(event: AndromedaEvent): Promise<void> {
    const statement = this.db.prepare(INSERT_EVENT_SQL);
    try {
      statement.run([
        event.id,
        event.kind,
        event.occurredAt,
        event.projectId,
        event.missionId,
        event.workerId,
        JSON.stringify(event.payload)
      ]);
      if (event.correlation !== undefined) {
        this.appendCorrelation(event.id, event.correlation);
      }
    } catch (error) {
      console.error(
        `eventLedger: failed to append event ${event.id} (${event.kind})`,
        error
      );
      throw error;
    } finally {
      statement.free();
    }
  }

  public query(filter?: EventLedgerFilter): AsyncIterable<AndromedaEvent> {
    const events = this.collect(filter);
    return {
      [Symbol.asyncIterator](): AsyncIterator<AndromedaEvent> {
        let index = 0;
        return {
          async next(): Promise<IteratorResult<AndromedaEvent>> {
            if (index >= events.length) {
              return { done: true, value: undefined };
            }
            const value = events[index] as AndromedaEvent;
            index += 1;
            return { done: false, value };
          }
        };
      }
    };
  }

  private collect(filter?: EventLedgerFilter): readonly AndromedaEvent[] {
    const clauses: string[] = [];
    const parameters: Array<string | number | null> = [];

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
    if (filter?.executionRunId !== undefined) {
      clauses.push("c.execution_run_id = ?");
      parameters.push(filter.executionRunId);
    }
    if (filter?.executionNodeId !== undefined) {
      clauses.push("c.execution_node_id = ?");
      parameters.push(filter.executionNodeId);
    }
    if (filter?.sourceEventId !== undefined) {
      clauses.push("c.source_event_id = ?");
      parameters.push(filter.sourceEventId);
    }
    if (filter?.traceId !== undefined) {
      clauses.push("c.trace_id = ?");
      parameters.push(filter.traceId);
    }
    if (filter?.fleetRunId !== undefined) {
      clauses.push("c.fleet_run_id = ?");
      parameters.push(filter.fleetRunId);
    }
    if (filter?.laneId !== undefined) {
      clauses.push("c.lane_id = ?");
      parameters.push(filter.laneId);
    }
    if (filter?.since !== undefined) {
      clauses.push("occurred_at >= ?");
      parameters.push(filter.since);
    }
    if (filter?.until !== undefined) {
      clauses.push("occurred_at <= ?");
      parameters.push(filter.until);
    }

    const whereClause = clauses.length > 0 ? `WHERE ${clauses.join(" AND ")}` : "";
    const sql = `SELECT
                   events.id,
                   events.kind,
                   events.occurred_at,
                   events.project_id,
                   events.mission_id,
                   events.worker_id,
                   events.payload_json,
                   c.trace_id,
                   c.execution_run_id,
                   c.execution_node_id,
                   c.source_event_id,
                   c.parent_event_id,
                   c.fleet_run_id,
                   c.lane_id,
                   c.wave_index,
                   c.action_kind
                 FROM events
                 LEFT JOIN event_correlations c ON c.event_id = events.id
                 ${whereClause}
                 ORDER BY events.occurred_at ASC, events.id ASC`;

    const statement = this.db.prepare(sql);
    const collected: AndromedaEvent[] = [];
    try {
      statement.bind(parameters);
      while (statement.step()) {
        const row = statement.getAsObject() as unknown as EventRow;
        collected.push(rowToEvent(row));
      }
    } catch (error) {
      console.error("eventLedger: failed to query events", error);
      throw error;
    } finally {
      statement.free();
    }
    return collected;
  }

  private appendCorrelation(eventId: string, correlation: TelemetryCorrelation): void {
    const statement = this.db.prepare(INSERT_EVENT_CORRELATION_SQL);
    try {
      statement.run([
        eventId,
        correlation.traceId,
        correlation.executionRunId ?? null,
        correlation.executionNodeId ?? null,
        correlation.sourceEventId ?? null,
        correlation.parentEventId ?? null,
        correlation.fleetRunId ?? null,
        correlation.laneId ?? null,
        correlation.waveIndex ?? null,
        correlation.actionKind ?? null
      ]);
    } finally {
      statement.free();
    }
  }
}

export function createEventLedger(db: Database): EventLedger {
  return new SqlJsEventLedger(db);
}
