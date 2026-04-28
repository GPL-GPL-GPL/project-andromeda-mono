import { describe, expect, it } from "vitest";

import type { EventLedgerFilter } from "@andromeda/shared/db/eventLedger";
import type {
  AndromedaEvent,
  AndromedaEventKind,
  TelemetryCorrelation
} from "@andromeda/shared/domain/types";

import {
  LedgerTelemetryReconciliationService,
  type TelemetryReconciliationProjectionService
} from "./telemetryReconciliationService";
import type {
  TelemetryProjectionBatch,
  TelemetryProjectionRecordBase,
  TelemetryProjectionQuery,
  TelemetryProjectionRecord
} from "./telemetryProjectionService";

const generatedAt = "2026-04-28T12:00:00.000Z";
const since = "2026-04-28T11:00:00.000Z";
const until = "2026-04-28T12:00:00.000Z";

class InMemoryTelemetryLedger {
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

class MissingSourceProjectionService implements TelemetryReconciliationProjectionService {
  public readonly queries: TelemetryProjectionQuery[] = [];

  public async reconcile(
    query: TelemetryProjectionQuery = {}
  ): Promise<TelemetryProjectionBatch> {
    this.queries.push(query);
    return {
      records: [usageProjectionWithoutSource(), auditProjectionWithoutSource()],
      cursor: null,
      scannedEventCount: 1
    };
  }
}

describe("LedgerTelemetryReconciliationService", () => {
  it("collects passing counters and evidence from ledger and projection output", async () => {
    const ledger = new InMemoryTelemetryLedger([
      event({
        id: "turn-1",
        occurredAt: "2026-04-28T11:10:00.000Z",
        kind: "telemetry",
        correlation: correlation({ actionKind: "runtime.telemetry" }),
        payload: {
          subkind: "turn-end",
          subtype: "success",
          resultUuid: "result-1",
          usage: { input_tokens: 20, output_tokens: 10 }
        }
      }),
      event({
        id: "review-1",
        occurredAt: "2026-04-28T11:11:00.000Z",
        kind: "review",
        correlation: correlation({ actionKind: "runtime.review" }),
        payload: {
          kind: "assistant-turn",
          sessionId: "session-1",
          assistantMessageId: "assistant-1",
          toolUses: [{ id: "tool-1", index: 0, name: "Read", input: {} }]
        }
      })
    ]);
    const service = new LedgerTelemetryReconciliationService({
      ledger,
      now: () => generatedAt
    });

    const report = await service.collect({
      scope: {
        projectId: "star-1",
        missionId: "mission-1",
        executionRunId: "run-1",
        since,
        until
      },
      ledgerFilter: {
        projectId: "star-1",
        missionId: "mission-1",
        since,
        until
      },
      recoveryReferences: [
        {
          id: "recovery-1",
          kind: "recovery",
          label: "Crash recovery replay evidence"
        }
      ],
      auditReferences: [
        {
          id: "audit-1",
          kind: "audit",
          label: "Mission audit projection inspection"
        }
      ]
    });

    expect(ledger.filters).toEqual([
      { projectId: "star-1", missionId: "mission-1", since, until },
      {
        projectId: "star-1",
        missionId: "mission-1",
        executionRunId: "run-1",
        since,
        until
      }
    ]);
    expect(report.status).toBe("pass");
    expect(report.generatedAt).toBe(generatedAt);
    expect(report.counters).toEqual({
      ledgerAppendCount: 2,
      runScopedEventCount: 2,
      runCorrelatedEventCount: 2,
      nodeScopedEventCount: 2,
      nodeCorrelatedEventCount: 2,
      usageProjectionCount: 2,
      usageProjectionSourceIdCount: 2,
      auditProjectionCount: 2,
      auditProjectionSourceIdCount: 2
    });
    expect(report.evidence).toMatchObject({
      uncorrelatedRequiredEventIds: [],
      missingUsageSourceProjectionIds: [],
      missingAuditSourceProjectionIds: [],
      recoveryReferences: [{ id: "recovery-1" }],
      auditReferences: [{ id: "audit-1" }]
    });
  });

  it("fails when ledger rows are missing required run or node correlation", async () => {
    const ledger = new InMemoryTelemetryLedger([
      event({
        id: "good-turn",
        occurredAt: "2026-04-28T11:10:00.000Z",
        kind: "telemetry",
        correlation: correlation({ actionKind: "runtime.telemetry" }),
        payload: { subkind: "turn-end", subtype: "success" }
      }),
      event({
        id: "missing-node",
        occurredAt: "2026-04-28T11:11:00.000Z",
        kind: "review",
        correlation: {
          traceId: "trace-1",
          executionRunId: "run-1",
          actionKind: "runtime.review"
        },
        payload: { kind: "assistant-turn", sessionId: "session-1" }
      }),
      event({
        id: "missing-correlation",
        occurredAt: "2026-04-28T11:12:00.000Z",
        kind: "telemetry",
        payload: { subkind: "turn-end", subtype: "success" }
      })
    ]);
    const service = new LedgerTelemetryReconciliationService({
      ledger,
      now: () => generatedAt
    });

    const report = await service.collect({
      scope: {
        projectId: "star-1",
        missionId: "mission-1",
        executionRunId: "run-1",
        since,
        until
      },
      ledgerFilter: {
        projectId: "star-1",
        missionId: "mission-1",
        since,
        until
      }
    });

    expect(report.status).toBe("fail");
    expect(report.counters).toEqual({
      ledgerAppendCount: 3,
      runScopedEventCount: 3,
      runCorrelatedEventCount: 2,
      nodeScopedEventCount: 3,
      nodeCorrelatedEventCount: 1,
      usageProjectionCount: 1,
      usageProjectionSourceIdCount: 1,
      auditProjectionCount: 2,
      auditProjectionSourceIdCount: 2
    });
    expect(report.evidence.uncorrelatedRequiredEventIds).toEqual([
      "missing-correlation"
    ]);
    expect(report.failures.map((failure) => failure.code)).toEqual([
      "missing-run-correlation",
      "missing-node-correlation",
      "uncorrelated-required-event"
    ]);
  });

  it("reports projection records that do not preserve source event ids", async () => {
    const projectionService = new MissingSourceProjectionService();
    const ledger = new InMemoryTelemetryLedger([
      event({
        id: "source-1",
        occurredAt: "2026-04-28T11:10:00.000Z",
        kind: "telemetry",
        correlation: correlation({ actionKind: "runtime.telemetry" }),
        payload: { subkind: "turn-end", subtype: "success" }
      })
    ]);
    const service = new LedgerTelemetryReconciliationService({
      ledger,
      projectionService,
      now: () => generatedAt
    });

    const report = await service.collect({
      scope: {
        projectId: "star-1",
        missionId: "mission-1",
        executionRunId: "run-1"
      }
    });

    expect(projectionService.queries).toEqual([
      { projectId: "star-1", missionId: "mission-1", executionRunId: "run-1" }
    ]);
    expect(report.status).toBe("fail");
    expect(report.counters).toMatchObject({
      usageProjectionCount: 1,
      usageProjectionSourceIdCount: 0,
      auditProjectionCount: 1,
      auditProjectionSourceIdCount: 0
    });
    expect(report.evidence.missingUsageSourceProjectionIds).toEqual([
      "usage:sdk-turn:broken"
    ]);
    expect(report.evidence.missingAuditSourceProjectionIds).toEqual([
      "audit:broken"
    ]);
    expect(report.failures.map((failure) => failure.code)).toEqual([
      "missing-usage-source-traceability",
      "missing-audit-source-traceability"
    ]);
  });
});

function event(input: {
  readonly id: string;
  readonly occurredAt: string;
  readonly kind: AndromedaEventKind;
  readonly payload: Record<string, unknown>;
  readonly correlation?: TelemetryCorrelation | undefined;
}): AndromedaEvent {
  const output: AndromedaEvent = {
    id: input.id,
    kind: input.kind,
    occurredAt: input.occurredAt,
    projectId: "star-1",
    missionId: "mission-1",
    workerId: "worker-1",
    payload: input.payload
  };
  return input.correlation === undefined ? output : { ...output, correlation: input.correlation };
}

function correlation(overrides: Partial<TelemetryCorrelation>): TelemetryCorrelation {
  const base: TelemetryCorrelation = {
    traceId: "trace-1",
    executionRunId: "run-1",
    executionNodeId: "node-1"
  };
  return {
    ...base,
    ...overrides
  };
}

function usageProjectionWithoutSource(): TelemetryProjectionRecord {
  return {
    ...projectionBase("usage:sdk-turn:broken", "usage"),
    projectionKind: "sdk-turn",
    input: {
      missionId: "mission-1",
      projectId: "star-1",
      workerId: "worker-1",
      auditEntryId: null,
      occurredAt: "2026-04-28T11:10:00.000Z",
      result: {},
      source: "audit-reconciliation"
    }
  };
}

function auditProjectionWithoutSource(): TelemetryProjectionRecord {
  return {
    ...projectionBase("audit:broken", "audit"),
    projectionKind: "audit-entry",
    entry: {
      id: "audit-projection:source-1",
      kind: "telemetry",
      occurredAt: "2026-04-28T11:10:00.000Z",
      projectId: "star-1",
      missionId: "mission-1",
      workerId: "worker-1",
      correlation: { traceId: "trace-1" },
      payload: {},
      actor: { kind: "system", id: null },
      actionKind: "runtime.telemetry"
    }
  };
}

function projectionBase<TConsumer extends TelemetryProjectionRecord["consumer"]>(
  id: string,
  consumer: TConsumer
): TelemetryProjectionRecordBase & {
  readonly consumer: TConsumer;
} {
  return {
    id,
    consumer,
    ledgerEventId: "source-1",
    eventKind: "telemetry",
    occurredAt: "2026-04-28T11:10:00.000Z",
    projectId: "star-1",
    missionId: "mission-1",
    workerId: "worker-1",
    correlation: { traceId: "trace-1" },
    actionKind: "runtime.telemetry"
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
