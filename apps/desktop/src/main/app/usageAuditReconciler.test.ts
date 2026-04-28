import { describe, expect, it } from "vitest";

import {
  ANDROMEDA_TURN_END_MARKER,
  InMemoryMissionAuditLog
} from "@andromeda/runtime";
import type { MissionAuditEntry } from "@andromeda/shared/domain/types";
import {
  sdkToolCallsToUsageEvents,
  sdkResultToUsageEvents,
  SqliteUsageStore
} from "@andromeda/usage";

import { UsageAuditReconciler } from "./usageAuditReconciler";

function auditEntry(overrides: Partial<MissionAuditEntry> = {}): MissionAuditEntry {
  return {
    id: "audit-1",
    kind: "telemetry",
    occurredAt: "2026-04-26T12:00:00.000Z",
    projectId: "project-1",
    missionId: "mission-1",
    workerId: "worker-1",
    actor: { kind: "worker", id: "worker-1" },
    actionKind: "runtime.telemetry",
    payload: {
      [ANDROMEDA_TURN_END_MARKER]: true,
      subkind: "turn-end",
      subtype: "success",
      resultUuid: "result-1",
      sessionId: "session-1",
      numTurns: 1,
      totalCostUsd: 0.01,
      durationMs: 1000,
      durationApiMs: 900,
      turnEndedAt: "2026-04-26T12:00:01.000Z",
      modelUsage: {
        "claude-sonnet-4-6": {
          inputTokens: 12,
          outputTokens: 6,
          cacheReadInputTokens: 2,
          cacheCreationInputTokens: 3,
          costUSD: 0.01
        }
      }
    },
    ...overrides
  };
}

describe("UsageAuditReconciler", () => {
  it("backfills SDK turn-end audit payloads into the usage store", async () => {
    const auditLog = new InMemoryMissionAuditLog();
    await auditLog.append(auditEntry());
    await auditLog.append(
      auditEntry({
        id: "audit-other",
        payload: { subkind: "system", sessionId: "session-1" }
      })
    );
    const usageStore = new SqliteUsageStore();

    const result = await new UsageAuditReconciler({ auditLog, usageStore }).reconcile();

    expect(result).toEqual({
      auditEntriesScanned: 2,
      turnEndEntriesMatched: 1,
      toolCallEntriesMatched: 0,
      usageEventsPrepared: 1,
      toolCallEventsPrepared: 0,
      missingTelemetryFallbacks: 0
    });
    expect(usageStore.query({}).map((event) => event.id)).toEqual([
      "sdk-turn:result:result-1:model~3Aclaude-sonnet-4-6"
    ]);
    expect(usageStore.query({})[0]).toMatchObject({
      missionId: "mission-1",
      projectId: "project-1",
      occurredAt: "2026-04-26T12:00:01.000Z",
      inputTokens: 12,
      outputTokens: 6,
      cacheReadTokens: 2,
      cacheWriteTokens: 3,
      costUsd: 0.01,
      model: "claude-sonnet-4-6"
    });
  });

  it("suppresses duplicates when live writes and audit reconciliation see the same SDK result", async () => {
    const auditLog = new InMemoryMissionAuditLog();
    const entry = auditEntry();
    await auditLog.append(entry);

    const usageStore = new SqliteUsageStore();
    usageStore.addBatch(
      sdkResultToUsageEvents({
        missionId: entry.missionId,
        projectId: entry.projectId,
        workerId: entry.workerId,
        occurredAt: "2026-04-26T12:00:00.000Z",
        result: entry.payload,
        source: "live"
      })
    );

    await new UsageAuditReconciler({ auditLog, usageStore }).reconcile();
    await new UsageAuditReconciler({ auditLog, usageStore }).reconcile();

    const events = usageStore.query({});
    expect(events).toHaveLength(1);
    expect(events[0]?.payload).toMatchObject({ recordSource: "live" });
    expect(events[0]?.occurredAt).toBe("2026-04-26T12:00:00.000Z");
  });

  it("backfills SDK tool-call audit payloads into the usage store", async () => {
    const auditLog = new InMemoryMissionAuditLog();
    await auditLog.append(
      auditEntry({
        id: "audit-tool",
        kind: "review",
        actionKind: "runtime.review",
        payload: {
          kind: "assistant-turn",
          sessionId: "session-1",
          assistantMessageId: "assistant-1",
          observedAt: "2026-04-26T12:00:02.000Z",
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
    );
    const usageStore = new SqliteUsageStore();

    const result = await new UsageAuditReconciler({ auditLog, usageStore }).reconcile();

    expect(result).toMatchObject({
      auditEntriesScanned: 1,
      turnEndEntriesMatched: 0,
      toolCallEntriesMatched: 1,
      usageEventsPrepared: 0,
      toolCallEventsPrepared: 1,
      missingTelemetryFallbacks: 0
    });
    expect(usageStore.query({})).toEqual([
      expect.objectContaining({
        id: "sdk-tool-call:assistant:assistant-1:tool:tool-1",
        kind: "sdk-tool-call",
        missionId: "mission-1",
        projectId: "project-1",
        occurredAt: "2026-04-26T12:00:02.000Z",
        inputTokens: 0,
        outputTokens: 0,
        costUsd: null,
        model: null
      })
    ]);
  });

  it("suppresses duplicate tool-call rows between live writes and audit reconciliation", async () => {
    const auditLog = new InMemoryMissionAuditLog();
    const entry = auditEntry({
      id: "audit-tool",
      kind: "review",
      actionKind: "runtime.review",
      payload: {
        kind: "assistant-turn",
        sessionId: "session-1",
        assistantMessageId: "assistant-1",
        observedAt: "2026-04-26T12:00:02.000Z",
        toolUses: [
          {
            id: "tool-1",
            index: 0,
            name: "Read",
            input: { file_path: "README.md" }
          }
        ]
      }
    });
    await auditLog.append(entry);

    const usageStore = new SqliteUsageStore();
    usageStore.addBatch(
      sdkToolCallsToUsageEvents({
        missionId: entry.missionId,
        projectId: entry.projectId,
        workerId: entry.workerId,
        occurredAt: "2026-04-26T12:00:01.000Z",
        sessionId: "session-1",
        assistantMessageId: "assistant-1",
        toolCalls: [{ id: "tool-1", index: 0, name: "Read", input: {} }],
        source: "live"
      })
    );

    await new UsageAuditReconciler({ auditLog, usageStore }).reconcile();

    const events = usageStore.query({});
    expect(events).toHaveLength(1);
    expect(events[0]?.payload).toMatchObject({ recordSource: "live" });
    expect(events[0]?.occurredAt).toBe("2026-04-26T12:00:01.000Z");
  });

  it("creates a zero-token fallback event when usage telemetry is missing", async () => {
    const auditLog = new InMemoryMissionAuditLog();
    await auditLog.append(
      auditEntry({
        id: "audit-missing",
        payload: {
          [ANDROMEDA_TURN_END_MARKER]: true,
          subkind: "turn-end",
          subtype: "success",
          resultUuid: "result-missing",
          sessionId: "session-1",
          numTurns: 3,
          totalCostUsd: 0,
          durationMs: 500,
          turnEndedAt: "2026-04-26T12:00:03.000Z"
        }
      })
    );
    const usageStore = new SqliteUsageStore();

    const result = await new UsageAuditReconciler({ auditLog, usageStore }).reconcile();

    expect(result).toMatchObject({
      toolCallEntriesMatched: 0,
      toolCallEventsPrepared: 0
    });
    expect(result.missingTelemetryFallbacks).toBe(1);
    expect(usageStore.query({})[0]).toMatchObject({
      id: "sdk-turn:result:result-missing:aggregate",
      inputTokens: 0,
      outputTokens: 0,
      cacheReadTokens: 0,
      cacheWriteTokens: 0,
      reasoningTokens: 0,
      costUsd: 0,
      model: null
    });
    expect(usageStore.query({})[0]?.payload).toMatchObject({
      missingTelemetry: true,
      missingTelemetryReason: "sdk-result-usage-and-modelUsage-absent"
    });
  });
});
