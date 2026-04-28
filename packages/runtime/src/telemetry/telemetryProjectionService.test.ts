import { describe, expect, it } from "vitest";

import type { EventLedgerFilter } from "@andromeda/shared/db/eventLedger";
import type {
  AndromedaEvent,
  AndromedaEventKind,
  MissionAuditActor,
  TelemetryCorrelation
} from "@andromeda/shared/domain/types";

import {
  LedgerTelemetryProjectionService,
  type TelemetryProjectionLedgerPort,
  type TelemetrySdkToolCallUsageProjectionRecord,
  type TelemetrySdkTurnUsageProjectionRecord
} from "./telemetryProjectionService";

class FakeProjectionLedger implements TelemetryProjectionLedgerPort {
  public readonly filters: EventLedgerFilter[] = [];

  public constructor(private readonly events: readonly AndromedaEvent[]) {}

  public query(filter?: EventLedgerFilter): AsyncIterable<AndromedaEvent> {
    this.filters.push(filter ?? {});
    const events = this.events.filter((event) => matchesFilter(event, filter));
    return {
      [Symbol.asyncIterator]: async function* (): AsyncGenerator<AndromedaEvent> {
        yield* events;
      }
    };
  }
}

describe("LedgerTelemetryProjectionService", () => {
  it("projects deterministic usage records from correlated ledger events", async () => {
    const ledger = new FakeProjectionLedger([
      event({
        id: "turn-2",
        occurredAt: "2026-04-28T10:00:01.000Z",
        kind: "telemetry",
        correlation: correlation({ executionRunId: "run-1", actionKind: "runtime.telemetry" }),
        payload: {
          subkind: "turn-end",
          subtype: "success",
          sessionId: "session-1",
          resultUuid: "result-1",
          numTurns: 2,
          usage: { input_tokens: 10, output_tokens: 5 }
        }
      }),
      event({
        id: "audit-1",
        occurredAt: "2026-04-28T10:00:00.000Z",
        kind: "review",
        correlation: correlation({ executionRunId: "run-1", actionKind: "runtime.review" }),
        payload: auditEnvelope({
          actor: { kind: "worker", id: "worker-1" },
          actionKind: "runtime.review",
          originalKind: "review",
          inner: {
            kind: "assistant-turn",
            sessionId: "session-1",
            assistantMessageId: "assistant-1",
            toolUses: [
              {
                id: "tool-1",
                index: 0,
                name: "Read",
                input: { file_path: "README.md" }
              }
            ]
          }
        })
      }),
      event({
        id: "other-run",
        occurredAt: "2026-04-28T10:00:02.000Z",
        kind: "telemetry",
        correlation: correlation({ executionRunId: "run-2" }),
        payload: { subkind: "turn-end", subtype: "success" }
      })
    ]);
    const service = new LedgerTelemetryProjectionService({ ledger });

    const batch = await service.reconcile({
      consumers: ["usage"],
      executionRunId: "run-1"
    });

    expect(ledger.filters[0]).toMatchObject({ executionRunId: "run-1" });
    expect(batch.records.map((record) => record.id)).toEqual([
      "usage:sdk-tool-call:audit-1",
      "usage:sdk-turn:turn-2"
    ]);
    expect(batch.cursor).toEqual({
      occurredAt: "2026-04-28T10:00:01.000Z",
      eventId: "turn-2"
    });
    expect(batch.scannedEventCount).toBe(2);

    const toolRecord = batch.records[0] as TelemetrySdkToolCallUsageProjectionRecord;
    expect(toolRecord.input).toMatchObject({
      missionId: "mission-1",
      projectId: "star-1",
      workerId: "worker-1",
      auditEntryId: "audit-1",
      occurredAt: "2026-04-28T10:00:00.000Z",
      sessionId: "session-1",
      assistantMessageId: "assistant-1",
      source: "audit-reconciliation"
    });
    expect(toolRecord.input.toolCalls).toEqual([
      {
        id: "tool-1",
        index: 0,
        name: "Read",
        input: { file_path: "README.md" }
      }
    ]);

    const turnRecord = batch.records[1] as TelemetrySdkTurnUsageProjectionRecord;
    expect(turnRecord.input).toMatchObject({
      missionId: "mission-1",
      projectId: "star-1",
      workerId: "worker-1",
      auditEntryId: null,
      occurredAt: "2026-04-28T10:00:01.000Z",
      source: "audit-reconciliation"
    });
    expect(turnRecord.input.result).toMatchObject({
      resultUuid: "result-1",
      usage: { input_tokens: 10, output_tokens: 5 }
    });
  });

  it("projects audit entries from raw telemetry and mission-audit envelopes", async () => {
    const ledger = new FakeProjectionLedger([
      event({
        id: "raw-1",
        occurredAt: "2026-04-28T10:00:00.000Z",
        kind: "blocker",
        correlation: correlation({
          executionRunId: "run-1",
          actionKind: "runtime.blocker"
        }),
        payload: { message: "blocked" }
      }),
      event({
        id: "audit-2",
        occurredAt: "2026-04-28T10:00:01.000Z",
        kind: "review",
        correlation: correlation({
          executionRunId: "run-1",
          sourceEventId: "source-2",
          actionKind: "runtime.telemetry"
        }),
        payload: auditEnvelope({
          actor: { kind: "system", id: null },
          actionKind: "runtime.telemetry",
          originalKind: "telemetry",
          inner: { ok: true }
        })
      })
    ]);
    const service = new LedgerTelemetryProjectionService({ ledger });

    const batch = await service.reconcile({ consumers: ["audit"] });

    expect(batch.records.map((record) => record.id)).toEqual([
      "audit:audit-projection:raw-1",
      "audit:audit-2"
    ]);
    expect(batch.records[0]?.projectionKind).toBe("audit-entry");
    expect(batch.records[0]).toMatchObject({
      ledgerEventId: "raw-1",
      actionKind: "runtime.blocker",
      entry: {
        id: "audit-projection:raw-1",
        kind: "blocker",
        actor: { kind: "worker", id: "worker-1" },
        actionKind: "runtime.blocker",
        payload: { message: "blocked" },
        correlation: { sourceEventId: "raw-1" }
      }
    });
    expect(batch.records[1]).toMatchObject({
      ledgerEventId: "audit-2",
      eventKind: "telemetry",
      entry: {
        id: "audit-2",
        kind: "telemetry",
        actor: { kind: "system", id: null },
        actionKind: "runtime.telemetry",
        payload: { ok: true },
        correlation: { sourceEventId: "source-2" }
      }
    });
  });

  it("uses occurredAt and id as an incremental cursor", async () => {
    const occurredAt = "2026-04-28T10:00:00.000Z";
    const ledger = new FakeProjectionLedger([
      event({
        id: "a",
        occurredAt,
        kind: "telemetry",
        payload: { subkind: "turn-end", subtype: "success", resultUuid: "result-a" }
      }),
      event({
        id: "b",
        occurredAt,
        kind: "telemetry",
        payload: { subkind: "turn-end", subtype: "success", resultUuid: "result-b" }
      }),
      event({
        id: "c",
        occurredAt,
        kind: "selection",
        payload: { selected: true }
      })
    ]);
    const service = new LedgerTelemetryProjectionService({ ledger });

    const batch = await service.reconcile({
      after: { occurredAt, eventId: "a" },
      consumers: ["usage"]
    });

    expect(ledger.filters[0]).toMatchObject({ since: occurredAt });
    expect(batch.records.map((record) => record.id)).toEqual(["usage:sdk-turn:b"]);
    expect(batch.cursor).toEqual({ occurredAt, eventId: "c" });
    expect(batch.scannedEventCount).toBe(2);

    const empty = await service.reconcile({
      after: batch.cursor!,
      consumers: ["usage"]
    });
    expect(empty.records).toEqual([]);
    expect(empty.cursor).toEqual(batch.cursor);
    expect(empty.scannedEventCount).toBe(0);
  });
});

function event(input: {
  readonly id: string;
  readonly occurredAt: string;
  readonly kind: AndromedaEventKind;
  readonly payload: Record<string, unknown>;
  readonly correlation?: TelemetryCorrelation;
}): AndromedaEvent {
  return {
    id: input.id,
    kind: input.kind,
    occurredAt: input.occurredAt,
    projectId: "star-1",
    missionId: "mission-1",
    workerId: "worker-1",
    correlation: input.correlation ?? correlation({}),
    payload: input.payload
  };
}

function correlation(overrides: Partial<TelemetryCorrelation>): TelemetryCorrelation {
  return {
    traceId: "trace-1",
    executionRunId: "run-1",
    executionNodeId: "node-1",
    ...overrides
  };
}

function auditEnvelope(input: {
  readonly actor: MissionAuditActor;
  readonly actionKind: string;
  readonly originalKind: AndromedaEventKind;
  readonly inner: Readonly<Record<string, unknown>>;
}): Record<string, unknown> {
  return {
    __missionAudit: {
      actor: input.actor,
      actionKind: input.actionKind,
      originalKind: input.originalKind,
      inner: input.inner
    }
  };
}

function matchesFilter(event: AndromedaEvent, filter?: EventLedgerFilter): boolean {
  if (filter?.kinds !== undefined && !filter.kinds.includes(event.kind)) {
    return false;
  }
  if (filter?.projectId !== undefined && event.projectId !== filter.projectId) {
    return false;
  }
  if (filter?.missionId !== undefined && event.missionId !== filter.missionId) {
    return false;
  }
  if (filter?.workerId !== undefined && event.workerId !== filter.workerId) {
    return false;
  }
  if (
    filter?.executionRunId !== undefined &&
    event.correlation?.executionRunId !== filter.executionRunId
  ) {
    return false;
  }
  if (
    filter?.executionNodeId !== undefined &&
    event.correlation?.executionNodeId !== filter.executionNodeId
  ) {
    return false;
  }
  if (
    filter?.sourceEventId !== undefined &&
    event.correlation?.sourceEventId !== filter.sourceEventId
  ) {
    return false;
  }
  if (filter?.traceId !== undefined && event.correlation?.traceId !== filter.traceId) {
    return false;
  }
  if (
    filter?.fleetRunId !== undefined &&
    event.correlation?.fleetRunId !== filter.fleetRunId
  ) {
    return false;
  }
  if (filter?.laneId !== undefined && event.correlation?.laneId !== filter.laneId) {
    return false;
  }
  if (filter?.since !== undefined && event.occurredAt < filter.since) {
    return false;
  }
  if (filter?.until !== undefined && event.occurredAt > filter.until) {
    return false;
  }
  return true;
}
