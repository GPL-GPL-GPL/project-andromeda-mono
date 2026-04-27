import type { Database } from "sql.js";

import type { AndromedaEvent, AndromedaEventKind } from "@andromeda/shared/domain/types";

export interface EventLedgerFilter {
  readonly kinds?: readonly AndromedaEventKind[];
  readonly projectId?: string;
  readonly missionId?: string;
  readonly workerId?: string;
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

interface EventRow {
  readonly id: string;
  readonly kind: string;
  readonly occurred_at: string;
  readonly project_id: string | null;
  readonly mission_id: string | null;
  readonly worker_id: string | null;
  readonly payload_json: string;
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
  return {
    id: row.id,
    kind: row.kind as AndromedaEventKind,
    occurredAt: row.occurred_at,
    projectId: row.project_id,
    missionId: row.mission_id,
    workerId: row.worker_id,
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
    if (filter?.since !== undefined) {
      clauses.push("occurred_at >= ?");
      parameters.push(filter.since);
    }
    if (filter?.until !== undefined) {
      clauses.push("occurred_at <= ?");
      parameters.push(filter.until);
    }

    const whereClause = clauses.length > 0 ? `WHERE ${clauses.join(" AND ")}` : "";
    const sql = `SELECT id, kind, occurred_at, project_id, mission_id, worker_id, payload_json
                 FROM events
                 ${whereClause}
                 ORDER BY occurred_at ASC, id ASC`;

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
}

export function createEventLedger(db: Database): EventLedger {
  return new SqlJsEventLedger(db);
}
