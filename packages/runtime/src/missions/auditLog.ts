import type { Database } from "sql.js";

import type { AndromedaEvent, MissionAuditActor, MissionAuditEntry } from "@andromeda/shared/domain/types";
import type { EventLedger, EventLedgerFilter } from "@andromeda/shared/db/eventLedger";

export interface MissionAuditQuery {
  readonly missionId?: string;
  readonly workerId?: string;
  readonly actionKind?: string;
  readonly since?: string;
  readonly until?: string;
}

export interface MissionAuditLog {
  append(entry: MissionAuditEntry): Promise<void>;
  query(filter: MissionAuditQuery): AsyncIterable<MissionAuditEntry>;
  /**
   * Retention sweeper hook. Removes audit entries whose `occurredAt` is
   * strictly less than `thresholdIso`. Returns the count of entries deleted.
   *
   * Implementation note: the ledger-backed variant uses a raw sql.js DELETE
   * scoped to events tagged with the audit envelope kind. The append-only
   * `EventLedger` API is intentionally NOT extended — this purge bypass is
   * documented for retention-sweeper use only.
   */
  purgeOlderThan(thresholdIso: string): Promise<number>;
}

/**
 * Round-2 in-memory implementation of the mission audit log. Round 4 swaps
 * production callers to `LedgerMissionAuditLog` (sql.js EventLedger backed);
 * this implementation stays exported for unit tests that don't want to spin
 * up a real database.
 */
export class InMemoryMissionAuditLog implements MissionAuditLog {
  private readonly entries: MissionAuditEntry[] = [];

  public async append(entry: MissionAuditEntry): Promise<void> {
    this.entries.push(entry);
  }

  public async purgeOlderThan(thresholdIso: string): Promise<number> {
    let removed = 0;
    for (let i = this.entries.length - 1; i >= 0; i -= 1) {
      const candidate = this.entries[i];
      if (candidate !== undefined && candidate.occurredAt < thresholdIso) {
        this.entries.splice(i, 1);
        removed += 1;
      }
    }
    return removed;
  }

  public query(filter: MissionAuditQuery): AsyncIterable<MissionAuditEntry> {
    const snapshot = [...this.entries];
    return {
      [Symbol.asyncIterator]: async function* (): AsyncGenerator<MissionAuditEntry> {
        for (const entry of snapshot) {
          if (filter.missionId !== undefined && entry.missionId !== filter.missionId) {
            continue;
          }
          if (filter.workerId !== undefined && entry.workerId !== filter.workerId) {
            continue;
          }
          if (filter.actionKind !== undefined && entry.actionKind !== filter.actionKind) {
            continue;
          }
          if (filter.since !== undefined && entry.occurredAt <= filter.since) {
            // Strictly-greater so callers can pass the last seen timestamp
            // and not re-receive that boundary entry. MissionDetailView's
            // poll relies on this for incremental fetches.
            continue;
          }
          if (filter.until !== undefined && entry.occurredAt > filter.until) {
            continue;
          }
          yield entry;
        }
      }
    };
  }
}

/**
 * Back-compat alias for the previous class name. New call-sites should use
 * `InMemoryMissionAuditLog`. The class identity is preserved so existing
 * `instanceof` checks (none currently) wouldn't break.
 */
export const HistoryStoreMissionAuditLog = InMemoryMissionAuditLog;

// ---------------------------------------------------------------------------
// EventLedger-backed implementation (Round 4 production wiring).
// ---------------------------------------------------------------------------

/**
 * Sentinel kind used for AndromedaEvents that originate from the mission
 * audit log. Matches the union literal in `AndromedaEventKind` so we can
 * route through the existing event ledger schema without a migration.
 */
const AUDIT_EVENT_KIND = "review" as const;

/**
 * Payload key carrying the audit-specific extension fields (`actor`,
 * `actionKind`, and the original event kind so we can round-trip).
 */
const AUDIT_PAYLOAD_ENVELOPE_KEY = "__missionAudit" as const;

interface AuditPayloadEnvelope {
  readonly actor: MissionAuditActor;
  readonly actionKind: string;
  readonly originalKind: string;
  readonly inner: Readonly<Record<string, unknown>>;
}

function isAuditEnvelope(value: unknown): value is AuditPayloadEnvelope {
  if (value === null || typeof value !== "object") return false;
  const v = value as Record<string, unknown>;
  if (typeof v["actionKind"] !== "string") return false;
  if (typeof v["originalKind"] !== "string") return false;
  if (v["actor"] === null || typeof v["actor"] !== "object") return false;
  if (v["inner"] === null || typeof v["inner"] !== "object") return false;
  return true;
}

/**
 * sql.js `EventLedger`-backed audit log. Each `append(entry)` writes one row
 * to the events table tagged with `kind = "review"` and the audit-specific
 * fields embedded in `payload_json` under `__missionAudit`. `query` reads
 * back, filters in JS (the ledger already filters by mission/worker/time),
 * and re-projects to `MissionAuditEntry`.
 */
export class LedgerMissionAuditLog implements MissionAuditLog {
  /**
   * @param ledger Append-only ledger used for `append` and `query`.
   * @param database Optional raw sql.js handle. When supplied, retention
   *   sweeps issue a raw `DELETE FROM events WHERE ...` scoped to audit-kind
   *   rows whose JSON envelope marker is present. When omitted (e.g. callers
   *   that only need append/query), `purgeOlderThan` logs a warning and
   *   returns 0 — the caller can pass the database later by re-instantiating.
   */
  public constructor(
    private readonly ledger: EventLedger,
    private readonly database: Database | null = null
  ) {}

  public async purgeAuditLogEntriesOlderThan(thresholdIso: string): Promise<number> {
    // Retention-sweeper-only entry point. Documented separately from the
    // append-only ledger API so callers don't accidentally mutate history.
    return this.purgeOlderThan(thresholdIso);
  }

  public async purgeOlderThan(thresholdIso: string): Promise<number> {
    if (this.database === null) {
      console.warn(
        "LedgerMissionAuditLog.purgeOlderThan: no database handle wired; nothing purged."
      );
      return 0;
    }
    const sql = `DELETE FROM events
                 WHERE kind = ?
                   AND occurred_at < ?
                   AND payload_json LIKE ?`;
    // sql.js LIKE is glob-style with %. We match the audit envelope marker as
    // a substring inside payload_json — every audit entry written by
    // `append` carries this exact key.
    const marker = `%"${AUDIT_PAYLOAD_ENVELOPE_KEY}"%`;
    const statement = this.database.prepare(sql);
    try {
      statement.run([AUDIT_EVENT_KIND, thresholdIso, marker]);
      const changes = this.database.getRowsModified();
      return Number.isFinite(changes) ? changes : 0;
    } catch (error) {
      console.error(
        `LedgerMissionAuditLog.purgeOlderThan failed (threshold=${thresholdIso})`,
        error
      );
      if (error instanceof Error && error.stack !== undefined) {
        console.error(error.stack);
      }
      return 0;
    } finally {
      statement.free();
    }
  }

  public async append(entry: MissionAuditEntry): Promise<void> {
    try {
      const envelope: AuditPayloadEnvelope = {
        actor: entry.actor,
        actionKind: entry.actionKind,
        originalKind: entry.kind,
        inner: entry.payload
      };
      const event: AndromedaEvent = {
        id: entry.id,
        kind: AUDIT_EVENT_KIND,
        occurredAt: entry.occurredAt,
        projectId: entry.projectId,
        missionId: entry.missionId,
        workerId: entry.workerId,
        ...(entry.correlation !== undefined ? { correlation: entry.correlation } : {}),
        payload: { [AUDIT_PAYLOAD_ENVELOPE_KEY]: envelope }
      };
      await this.ledger.append(event);
    } catch (error) {
      console.error(
        `LedgerMissionAuditLog.append failed for entry ${entry.id} (mission=${
          entry.missionId ?? "<none>"
        })`,
        error
      );
      if (error instanceof Error && error.stack !== undefined) {
        console.error(error.stack);
      }
      throw error;
    }
  }

  public query(filter: MissionAuditQuery): AsyncIterable<MissionAuditEntry> {
    const ledger = this.ledger;
    const ledgerFilter: EventLedgerFilter = buildLedgerFilter(filter);
    return {
      [Symbol.asyncIterator]: async function* (): AsyncGenerator<MissionAuditEntry> {
        try {
          for await (const event of ledger.query(ledgerFilter)) {
            const projected = projectAuditEntry(event);
            if (projected === null) continue;
            if (
              filter.actionKind !== undefined &&
              projected.actionKind !== filter.actionKind
            ) {
              continue;
            }
            yield projected;
          }
        } catch (error) {
          console.error("LedgerMissionAuditLog.query iterator failed", error);
          if (error instanceof Error && error.stack !== undefined) {
            console.error(error.stack);
          }
          throw error;
        }
      }
    };
  }
}

function buildLedgerFilter(filter: MissionAuditQuery): EventLedgerFilter {
  // exactOptionalPropertyTypes: only include fields that are actually defined.
  const base: { -readonly [K in keyof EventLedgerFilter]?: EventLedgerFilter[K] } = {
    kinds: [AUDIT_EVENT_KIND]
  };
  if (filter.missionId !== undefined) base.missionId = filter.missionId;
  if (filter.workerId !== undefined) base.workerId = filter.workerId;
  if (filter.since !== undefined) base.since = filter.since;
  if (filter.until !== undefined) base.until = filter.until;
  return base as EventLedgerFilter;
}

function projectAuditEntry(event: AndromedaEvent): MissionAuditEntry | null {
  const envelope = (event.payload as Record<string, unknown>)[AUDIT_PAYLOAD_ENVELOPE_KEY];
  if (!isAuditEnvelope(envelope)) {
    // Foreign event — same kind but not written by us. Safe to skip.
    return null;
  }
  return {
    id: event.id,
    kind: envelope.originalKind as MissionAuditEntry["kind"],
    occurredAt: event.occurredAt,
    projectId: event.projectId,
    missionId: event.missionId,
    workerId: event.workerId,
    ...(event.correlation !== undefined ? { correlation: event.correlation } : {}),
    payload: envelope.inner,
    actor: envelope.actor,
    actionKind: envelope.actionKind
  };
}
