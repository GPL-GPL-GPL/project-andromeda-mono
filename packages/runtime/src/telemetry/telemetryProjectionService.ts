import type { EventLedgerFilter } from "@andromeda/shared/db/eventLedger";
import type {
  AndromedaEvent,
  AndromedaEventKind,
  MissionAuditActor,
  MissionAuditEntry,
  TelemetryCorrelation
} from "@andromeda/shared/domain/types";

const AUDIT_PAYLOAD_ENVELOPE_KEY = "__missionAudit" as const;
const AUDIT_RECONCILIATION_SOURCE = "audit-reconciliation" as const;

export type TelemetryProjectionConsumer = "audit" | "usage";

export interface TelemetryProjectionCursor {
  readonly occurredAt: string;
  readonly eventId: string;
}

export interface TelemetryProjectionQuery {
  readonly after?: TelemetryProjectionCursor;
  readonly since?: string;
  readonly until?: string;
  readonly consumers?: readonly TelemetryProjectionConsumer[];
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
}

export interface TelemetryProjectionLedgerPort {
  query(filter?: EventLedgerFilter): AsyncIterable<AndromedaEvent>;
}

export interface LedgerTelemetryProjectionServiceDependencies {
  readonly ledger: TelemetryProjectionLedgerPort;
}

export interface TelemetryProjectionRecordBase {
  readonly id: string;
  readonly consumer: TelemetryProjectionConsumer;
  readonly ledgerEventId: string;
  readonly eventKind: AndromedaEventKind;
  readonly occurredAt: string;
  readonly projectId: string | null;
  readonly missionId: string | null;
  readonly workerId: string | null;
  readonly correlation: TelemetryCorrelation;
  readonly actionKind: string;
}

export interface TelemetryAuditProjectionRecord extends TelemetryProjectionRecordBase {
  readonly consumer: "audit";
  readonly projectionKind: "audit-entry";
  readonly entry: MissionAuditEntry;
}

export interface TelemetrySdkTurnUsageProjectionInput {
  readonly missionId: string | null;
  readonly projectId: string | null;
  readonly workerId: string | null;
  readonly auditEntryId: string | null;
  readonly occurredAt: string;
  readonly result: Readonly<Record<string, unknown>>;
  readonly source: typeof AUDIT_RECONCILIATION_SOURCE;
}

export interface TelemetrySdkToolCallUsagePayload extends Readonly<Record<string, unknown>> {
  readonly id: string | null;
  readonly index: number;
  readonly name: string;
  readonly input: unknown;
}

export interface TelemetrySdkToolCallUsageProjectionInput {
  readonly missionId: string | null;
  readonly projectId: string | null;
  readonly workerId: string | null;
  readonly auditEntryId: string | null;
  readonly occurredAt: string;
  readonly sessionId: string | null;
  readonly assistantMessageId: string | null;
  readonly toolCalls: readonly TelemetrySdkToolCallUsagePayload[];
  readonly source: typeof AUDIT_RECONCILIATION_SOURCE;
}

export interface TelemetrySdkTurnUsageProjectionRecord
  extends TelemetryProjectionRecordBase {
  readonly consumer: "usage";
  readonly projectionKind: "sdk-turn";
  readonly input: TelemetrySdkTurnUsageProjectionInput;
}

export interface TelemetrySdkToolCallUsageProjectionRecord
  extends TelemetryProjectionRecordBase {
  readonly consumer: "usage";
  readonly projectionKind: "sdk-tool-call";
  readonly input: TelemetrySdkToolCallUsageProjectionInput;
}

export type TelemetryUsageProjectionRecord =
  | TelemetrySdkTurnUsageProjectionRecord
  | TelemetrySdkToolCallUsageProjectionRecord;

export type TelemetryProjectionRecord =
  | TelemetryAuditProjectionRecord
  | TelemetryUsageProjectionRecord;

export interface TelemetryProjectionBatch {
  readonly records: readonly TelemetryProjectionRecord[];
  readonly cursor: TelemetryProjectionCursor | null;
  readonly scannedEventCount: number;
}

interface AuditPayloadEnvelope {
  readonly actor: MissionAuditActor;
  readonly actionKind: string;
  readonly originalKind: string;
  readonly inner: Readonly<Record<string, unknown>>;
}

interface ProjectableLedgerEvent {
  readonly source: AndromedaEvent;
  readonly kind: AndromedaEventKind;
  readonly payload: Readonly<Record<string, unknown>>;
  readonly correlation: TelemetryCorrelation;
  readonly actionKind: string;
  readonly actor: MissionAuditActor;
  readonly auditEntryId: string | null;
}

/**
 * Reconciles durable correlated ledger rows into read-model records. The
 * service is intentionally storage-agnostic: callers inject a query-only port,
 * consume the deterministic records, and own any downstream writes.
 */
export class LedgerTelemetryProjectionService {
  public constructor(private readonly deps: LedgerTelemetryProjectionServiceDependencies) {}

  public async reconcile(
    query: TelemetryProjectionQuery = {}
  ): Promise<TelemetryProjectionBatch> {
    const events = await collectEvents(this.deps.ledger.query(buildLedgerFilter(query)));
    events.sort(compareEvents);

    const records: TelemetryProjectionRecord[] = [];
    let cursor = query.after ?? null;
    let scannedEventCount = 0;
    for (const event of events) {
      if (query.after !== undefined && compareEventToCursor(event, query.after) <= 0) {
        continue;
      }
      scannedEventCount += 1;
      cursor = cursorFromEvent(event);

      const projectable = toProjectableLedgerEvent(event);
      if (projectable === null) {
        continue;
      }
      if (shouldProject(query, "audit")) {
        records.push(projectAudit(projectable));
      }
      if (shouldProject(query, "usage")) {
        records.push(...projectUsage(projectable));
      }
    }

    return {
      records,
      cursor,
      scannedEventCount
    };
  }
}

async function collectEvents(
  events: AsyncIterable<AndromedaEvent>
): Promise<AndromedaEvent[]> {
  const collected: AndromedaEvent[] = [];
  for await (const event of events) {
    collected.push(event);
  }
  return collected;
}

function buildLedgerFilter(query: TelemetryProjectionQuery): EventLedgerFilter {
  const filter: { -readonly [K in keyof EventLedgerFilter]?: EventLedgerFilter[K] } = {};
  if (query.kinds !== undefined && query.kinds.length > 0) filter.kinds = query.kinds;
  if (query.projectId !== undefined) filter.projectId = query.projectId;
  if (query.missionId !== undefined) filter.missionId = query.missionId;
  if (query.workerId !== undefined) filter.workerId = query.workerId;
  if (query.executionRunId !== undefined) filter.executionRunId = query.executionRunId;
  if (query.executionNodeId !== undefined) filter.executionNodeId = query.executionNodeId;
  if (query.sourceEventId !== undefined) filter.sourceEventId = query.sourceEventId;
  if (query.traceId !== undefined) filter.traceId = query.traceId;
  if (query.fleetRunId !== undefined) filter.fleetRunId = query.fleetRunId;
  if (query.laneId !== undefined) filter.laneId = query.laneId;
  if (query.after !== undefined) {
    filter.since = query.after.occurredAt;
  } else if (query.since !== undefined) {
    filter.since = query.since;
  }
  if (query.until !== undefined) filter.until = query.until;
  return filter as EventLedgerFilter;
}

function toProjectableLedgerEvent(event: AndromedaEvent): ProjectableLedgerEvent | null {
  if (event.correlation === undefined) {
    return null;
  }

  const envelope = readAuditEnvelope(event.payload);
  if (envelope !== null) {
    return {
      source: event,
      kind: envelope.originalKind as AndromedaEventKind,
      payload: envelope.inner,
      correlation: event.correlation,
      actionKind: envelope.actionKind,
      actor: envelope.actor,
      auditEntryId: event.id
    };
  }

  const actionKind = event.correlation.actionKind ?? `runtime.${event.kind}`;
  return {
    source: event,
    kind: event.kind,
    payload: event.payload,
    correlation: event.correlation,
    actionKind,
    actor: inferActor(event),
    auditEntryId: null
  };
}

function projectAudit(event: ProjectableLedgerEvent): TelemetryAuditProjectionRecord {
  const entry: MissionAuditEntry = {
    id: event.auditEntryId ?? `audit-projection:${event.source.id}`,
    kind: event.kind,
    occurredAt: event.source.occurredAt,
    projectId: event.source.projectId,
    missionId: event.source.missionId,
    workerId: event.source.workerId,
    correlation: withSourceEventId(event.correlation, event.source.id),
    payload: event.payload,
    actor: event.actor,
    actionKind: event.actionKind
  };
  return {
    ...baseRecord(event, "audit", `audit:${entry.id}`),
    projectionKind: "audit-entry",
    entry
  };
}

function projectUsage(event: ProjectableLedgerEvent): readonly TelemetryUsageProjectionRecord[] {
  const turn = projectSdkTurnUsage(event);
  if (turn !== null) {
    return [turn];
  }

  const toolCall = projectSdkToolCallUsage(event);
  return toolCall === null ? [] : [toolCall];
}

function projectSdkTurnUsage(
  event: ProjectableLedgerEvent
): TelemetrySdkTurnUsageProjectionRecord | null {
  if (event.kind !== "telemetry" || !isSuccessfulSdkTurnPayload(event.payload)) {
    return null;
  }
  return {
    ...baseRecord(event, "usage", `usage:sdk-turn:${event.source.id}`),
    projectionKind: "sdk-turn",
    input: {
      missionId: event.source.missionId,
      projectId: event.source.projectId,
      workerId: event.source.workerId,
      auditEntryId: event.auditEntryId,
      occurredAt: event.source.occurredAt,
      result: event.payload,
      source: AUDIT_RECONCILIATION_SOURCE
    }
  };
}

function projectSdkToolCallUsage(
  event: ProjectableLedgerEvent
): TelemetrySdkToolCallUsageProjectionRecord | null {
  if (event.kind !== "review" || readString(event.payload, "kind") !== "assistant-turn") {
    return null;
  }
  const toolCalls = readToolCalls(event.payload["toolUses"]);
  if (toolCalls.length === 0) {
    return null;
  }
  return {
    ...baseRecord(event, "usage", `usage:sdk-tool-call:${event.source.id}`),
    projectionKind: "sdk-tool-call",
    input: {
      missionId: event.source.missionId,
      projectId: event.source.projectId,
      workerId: event.source.workerId,
      auditEntryId: event.auditEntryId,
      occurredAt: event.source.occurredAt,
      sessionId: readString(event.payload, "sessionId"),
      assistantMessageId: readString(event.payload, "assistantMessageId"),
      toolCalls,
      source: AUDIT_RECONCILIATION_SOURCE
    }
  };
}

function baseRecord<TConsumer extends TelemetryProjectionConsumer>(
  event: ProjectableLedgerEvent,
  consumer: TConsumer,
  id: string
): TelemetryProjectionRecordBase & { readonly consumer: TConsumer } {
  return {
    id,
    consumer,
    ledgerEventId: event.source.id,
    eventKind: event.kind,
    occurredAt: event.source.occurredAt,
    projectId: event.source.projectId,
    missionId: event.source.missionId,
    workerId: event.source.workerId,
    correlation: withSourceEventId(event.correlation, event.source.id),
    actionKind: event.actionKind
  };
}

function isSuccessfulSdkTurnPayload(payload: Readonly<Record<string, unknown>>): boolean {
  return readString(payload, "subkind") === "turn-end" && readString(payload, "subtype") === "success";
}

function readToolCalls(value: unknown): readonly TelemetrySdkToolCallUsagePayload[] {
  if (!Array.isArray(value)) {
    return [];
  }
  return value.map((toolCall, fallbackIndex) => normalizeToolCall(toolCall, fallbackIndex));
}

function normalizeToolCall(
  value: unknown,
  fallbackIndex: number
): TelemetrySdkToolCallUsagePayload {
  const record = asRecord(value);
  if (record === null) {
    return {
      id: null,
      index: fallbackIndex,
      name: "unknown",
      input: null
    };
  }
  return {
    id: readString(record, "id"),
    index: readInteger(record, "index") ?? fallbackIndex,
    name: readString(record, "name") ?? "unknown",
    input: record["input"] ?? null
  };
}

function readAuditEnvelope(
  payload: Readonly<Record<string, unknown>>
): AuditPayloadEnvelope | null {
  const envelope = asRecord(payload[AUDIT_PAYLOAD_ENVELOPE_KEY]);
  if (envelope === null) {
    return null;
  }
  const actor = readAuditActor(envelope["actor"]);
  const actionKind = readString(envelope, "actionKind");
  const originalKind = readString(envelope, "originalKind");
  const inner = asRecord(envelope["inner"]);
  if (
    actor === null ||
    actionKind === null ||
    originalKind === null ||
    inner === null
  ) {
    return null;
  }
  return {
    actor,
    actionKind,
    originalKind,
    inner
  };
}

function readAuditActor(value: unknown): MissionAuditActor | null {
  const record = asRecord(value);
  if (record === null) {
    return null;
  }
  const kind = record["kind"];
  const id = record["id"];
  if (kind !== "worker" && kind !== "user" && kind !== "system") {
    return null;
  }
  if (id !== null && typeof id !== "string") {
    return null;
  }
  return { kind, id };
}

function inferActor(event: AndromedaEvent): MissionAuditActor {
  if (event.workerId !== null) {
    return { kind: "worker", id: event.workerId };
  }
  return { kind: "system", id: null };
}

function withSourceEventId(
  correlation: TelemetryCorrelation,
  sourceEventId: string
): TelemetryCorrelation {
  return {
    ...correlation,
    sourceEventId: correlation.sourceEventId ?? sourceEventId
  };
}

function shouldProject(
  query: TelemetryProjectionQuery,
  consumer: TelemetryProjectionConsumer
): boolean {
  return query.consumers === undefined || query.consumers.includes(consumer);
}

function compareEvents(left: AndromedaEvent, right: AndromedaEvent): number {
  const timeOrder = left.occurredAt.localeCompare(right.occurredAt);
  if (timeOrder !== 0) {
    return timeOrder;
  }
  return left.id.localeCompare(right.id);
}

function compareEventToCursor(
  event: AndromedaEvent,
  cursor: TelemetryProjectionCursor
): number {
  const timeOrder = event.occurredAt.localeCompare(cursor.occurredAt);
  if (timeOrder !== 0) {
    return timeOrder;
  }
  return event.id.localeCompare(cursor.eventId);
}

function cursorFromEvent(event: AndromedaEvent): TelemetryProjectionCursor {
  return {
    occurredAt: event.occurredAt,
    eventId: event.id
  };
}

function readString(
  record: Readonly<Record<string, unknown>>,
  key: string
): string | null {
  const value = record[key];
  if (typeof value !== "string") {
    return null;
  }
  return value.length > 0 ? value : null;
}

function readInteger(
  record: Readonly<Record<string, unknown>>,
  key: string
): number | null {
  const value = record[key];
  if (typeof value !== "number" || !Number.isFinite(value)) {
    return null;
  }
  return Math.trunc(value);
}

function asRecord(value: unknown): Readonly<Record<string, unknown>> | null {
  if (value === null || typeof value !== "object" || Array.isArray(value)) {
    return null;
  }
  return value as Readonly<Record<string, unknown>>;
}
