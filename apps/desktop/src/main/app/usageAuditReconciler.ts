import {
  ANDROMEDA_TURN_END_MARKER,
  type MissionAuditLog,
  type TelemetryProjectionQuery,
  type TelemetryProjectionRecord,
  type TelemetryUsageProjectionRecord
} from "@andromeda/runtime";
import {
  sdkToolCallsToUsageEvents,
  sdkResultToUsageEvents,
  type UsageEvent,
  type UsageStore
} from "@andromeda/usage";

export interface UsageAuditReconcilerDependencies {
  readonly auditLog: MissionAuditLog;
  readonly projectionRecords?: UsageProjectionRecordsPort;
  readonly usageStore: UsageStore;
}

export interface UsageProjectionRecordsPort {
  reconcile(
    query?: TelemetryProjectionQuery
  ): Promise<UsageProjectionRecordsResult>;
}

export interface UsageProjectionRecordsResult {
  readonly records: readonly TelemetryProjectionRecord[];
  readonly scannedEventCount?: number;
}

export interface UsageAuditReconcileFilter {
  readonly since?: string;
  readonly until?: string;
}

export interface UsageAuditReconcileResult {
  readonly auditEntriesScanned: number;
  readonly turnEndEntriesMatched: number;
  readonly toolCallEntriesMatched: number;
  readonly usageEventsPrepared: number;
  readonly toolCallEventsPrepared: number;
  readonly missingTelemetryFallbacks: number;
  readonly projectionRecordsScanned?: number;
  readonly projectionRecordsMatched?: number;
}

/**
 * Replays SDK turn-end audit payloads into the usage store. The conversion path
 * is deterministic, so rows written live by the adapter and rows discovered
 * later through audit reconciliation use the same ids and dedupe at the store.
 */
export class UsageAuditReconciler {
  public constructor(private readonly deps: UsageAuditReconcilerDependencies) {}

  public async reconcile(
    filter: UsageAuditReconcileFilter = {}
  ): Promise<UsageAuditReconcileResult> {
    const projectionRecords = this.deps.projectionRecords;
    if (projectionRecords !== undefined) {
      return this.reconcileProjectionRecords(projectionRecords, filter);
    }

    return this.reconcileAuditLog(filter);
  }

  private async reconcileProjectionRecords(
    projectionRecords: UsageProjectionRecordsPort,
    filter: UsageAuditReconcileFilter
  ): Promise<UsageAuditReconcileResult> {
    let turnEndEntriesMatched = 0;
    let toolCallEntriesMatched = 0;
    let usageEventsPrepared = 0;
    let toolCallEventsPrepared = 0;
    let missingTelemetryFallbacks = 0;
    let projectionRecordsMatched = 0;

    const batch = await projectionRecords.reconcile({
      consumers: ["usage"],
      ...(filter.since !== undefined ? { since: filter.since } : {}),
      ...(filter.until !== undefined ? { until: filter.until } : {})
    });

    for (const record of batch.records) {
      if (!isUsageProjectionRecord(record)) {
        continue;
      }
      projectionRecordsMatched += 1;

      if (record.projectionKind === "sdk-turn") {
        turnEndEntriesMatched += 1;
        const events = sdkResultToUsageEvents(record.input);
        usageEventsPrepared += events.length;
        missingTelemetryFallbacks += countMissingTelemetry(events);
        this.deps.usageStore.addBatch(events);
        continue;
      }

      toolCallEntriesMatched += 1;
      const events = sdkToolCallsToUsageEvents(record.input);
      toolCallEventsPrepared += events.length;
      this.deps.usageStore.addBatch(events);
    }

    return {
      auditEntriesScanned: 0,
      turnEndEntriesMatched,
      toolCallEntriesMatched,
      usageEventsPrepared,
      toolCallEventsPrepared,
      missingTelemetryFallbacks,
      projectionRecordsScanned: batch.scannedEventCount ?? batch.records.length,
      projectionRecordsMatched
    };
  }

  private async reconcileAuditLog(
    filter: UsageAuditReconcileFilter
  ): Promise<UsageAuditReconcileResult> {
    let auditEntriesScanned = 0;
    let turnEndEntriesMatched = 0;
    let toolCallEntriesMatched = 0;
    let usageEventsPrepared = 0;
    let toolCallEventsPrepared = 0;
    let missingTelemetryFallbacks = 0;

    const query = {
      ...(filter.since !== undefined ? { since: filter.since } : {}),
      ...(filter.until !== undefined ? { until: filter.until } : {})
    };

    for await (const entry of this.deps.auditLog.query(query)) {
      auditEntriesScanned += 1;
      if (!isSdkTurnEndPayload(entry.payload)) {
        if (isSdkToolCallPayload(entry.payload)) {
          toolCallEntriesMatched += 1;
          const occurredAt = readString(entry.payload, "observedAt") ?? entry.occurredAt;
          const events = sdkToolCallsToUsageEvents({
            missionId: entry.missionId,
            projectId: entry.projectId,
            workerId: entry.workerId,
            auditEntryId: entry.id,
            occurredAt,
            sessionId: readString(entry.payload, "sessionId"),
            assistantMessageId: readString(entry.payload, "assistantMessageId"),
            toolCalls: readToolCalls(entry.payload),
            source: "audit-reconciliation"
          });
          toolCallEventsPrepared += events.length;
          this.deps.usageStore.addBatch(events);
        }
        continue;
      }

      turnEndEntriesMatched += 1;
      const occurredAt = readString(entry.payload, "turnEndedAt") ?? entry.occurredAt;
      const events = sdkResultToUsageEvents({
        missionId: entry.missionId,
        projectId: entry.projectId,
        workerId: entry.workerId,
        auditEntryId: entry.id,
        occurredAt,
        result: entry.payload,
        source: "audit-reconciliation"
      });

      usageEventsPrepared += events.length;
      missingTelemetryFallbacks += countMissingTelemetry(events);
      this.deps.usageStore.addBatch(events);
    }

    return {
      auditEntriesScanned,
      turnEndEntriesMatched,
      toolCallEntriesMatched,
      usageEventsPrepared,
      toolCallEventsPrepared,
      missingTelemetryFallbacks
    };
  }
}

function isUsageProjectionRecord(
  record: TelemetryProjectionRecord
): record is TelemetryUsageProjectionRecord {
  return (
    record.consumer === "usage" &&
    (record.projectionKind === "sdk-turn" ||
      record.projectionKind === "sdk-tool-call")
  );
}

function isSdkTurnEndPayload(payload: Readonly<Record<string, unknown>>): boolean {
  return payload[ANDROMEDA_TURN_END_MARKER] === true;
}

function isSdkToolCallPayload(payload: Readonly<Record<string, unknown>>): boolean {
  return payload["kind"] === "assistant-turn" && Array.isArray(payload["toolUses"]);
}

function readToolCalls(payload: Readonly<Record<string, unknown>>) {
  const raw = payload["toolUses"];
  if (!Array.isArray(raw)) {
    return [];
  }
  return raw
    .filter((item): item is Readonly<Record<string, unknown>> =>
      item !== null && typeof item === "object" && !Array.isArray(item)
    )
    .map((item, index) => ({
      id: readString(item, "id"),
      index: readNumber(item, "index") ?? index,
      name: readString(item, "name") ?? "unknown",
      input: item["input"]
    }));
}

function countMissingTelemetry(events: readonly UsageEvent[]): number {
  return events.filter((event) => event.payload["missingTelemetry"] === true).length;
}

function readString(record: Readonly<Record<string, unknown>>, key: string): string | null {
  const value = record[key];
  return typeof value === "string" && value.length > 0 ? value : null;
}

function readNumber(record: Readonly<Record<string, unknown>>, key: string): number | null {
  const value = record[key];
  return typeof value === "number" && Number.isFinite(value) ? value : null;
}
