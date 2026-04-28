import { describe, expect, it } from "vitest";

import type { AndromedaEvent, MissionAuditEntry } from "@andromeda/shared/domain/types";

import { InMemoryMissionAuditLog, type MissionAuditLog } from "../missions/auditLog";

import {
  ANDROMEDA_SESSION_CLOSED_MARKER,
  ANDROMEDA_TURN_END_MARKER
} from "./adapters";
import {
  AgentSessionService,
  type AgentSessionStatus,
  type AgentSessionStatusController
} from "./agentSessionService";

class StatusController implements AgentSessionStatusController {
  public readonly transitions: AgentSessionStatus[] = [];

  public constructor(private status: AgentSessionStatus | null) {}

  public async getStatus(): Promise<AgentSessionStatus | null> {
    return this.status;
  }

  public async transition(nextStatus: AgentSessionStatus): Promise<AgentSessionStatus> {
    this.status = nextStatus;
    this.transitions.push(nextStatus);
    return nextStatus;
  }
}

class ThrowingAuditLog implements MissionAuditLog {
  public async append(_entry: MissionAuditEntry): Promise<void> {
    throw new Error("audit down");
  }

  public query(): AsyncIterable<MissionAuditEntry> {
    return {
      [Symbol.asyncIterator]: async function* (): AsyncGenerator<MissionAuditEntry> {}
    };
  }

  public async purgeOlderThan(): Promise<number> {
    return 0;
  }
}

function telemetry(payload: Record<string, unknown>): AndromedaEvent {
  return {
    id: `event-${Object.keys(payload).join("-") || "plain"}`,
    kind: "telemetry",
    occurredAt: "2026-04-28T10:00:00.000Z",
    projectId: "star-1",
    missionId: "mission-1",
    workerId: "worker-1",
    payload
  };
}

function blocker(): AndromedaEvent {
  return {
    id: "event-blocker",
    kind: "blocker",
    occurredAt: "2026-04-28T10:00:01.000Z",
    projectId: "star-1",
    missionId: "mission-1",
    workerId: "worker-1",
    payload: { [ANDROMEDA_TURN_END_MARKER]: true, reason: "failed" }
  };
}

function stream(events: readonly AndromedaEvent[]): AsyncIterable<AndromedaEvent> {
  return {
    [Symbol.asyncIterator]: async function* (): AsyncGenerator<AndromedaEvent> {
      yield* events;
    }
  };
}

async function collect(log: InMemoryMissionAuditLog): Promise<MissionAuditEntry[]> {
  const entries: MissionAuditEntry[] = [];
  for await (const entry of log.query({})) {
    entries.push(entry);
  }
  return entries;
}

describe("AgentSessionService", () => {
  it("parks a running session in awaiting on turn end and records correlated audit", async () => {
    const auditLog = new InMemoryMissionAuditLog();
    const service = new AgentSessionService({
      auditLog,
      idFactory: () => "audit-1"
    });
    const status = new StatusController("running");

    const result = await service.consume({
      stream: stream([telemetry({ [ANDROMEDA_TURN_END_MARKER]: true })]),
      status,
      stopOnTurnEnd: true,
      audit: {
        missionId: "mission-1",
        workerId: "worker-1",
        projectId: "star-1",
        correlation: {
          traceId: "trace-1",
          executionRunId: "run-1",
          executionNodeId: "node-1"
        }
      }
    });

    const entries = await collect(auditLog);
    expect(result.finalStatus).toBe("awaiting");
    expect(result.sawTurnEnd).toBe(true);
    expect(status.transitions).toEqual(["awaiting"]);
    expect(entries[0]?.correlation?.sourceEventId).toBe("event-__andromedaTurnEnd");
    expect(entries[0]?.correlation?.executionRunId).toBe("run-1");
  });

  it("moves active sessions to blocked on blocker turn end", async () => {
    const service = new AgentSessionService({
      auditLog: new InMemoryMissionAuditLog(),
      idFactory: () => "audit-blocker"
    });
    const status = new StatusController("running");

    const result = await service.consume({
      stream: stream([blocker()]),
      status,
      stopOnTurnEnd: true,
      audit: {
        missionId: "mission-1",
        workerId: "worker-1",
        projectId: "star-1",
        correlation: { traceId: "trace-1" }
      }
    });

    expect(result.finalStatus).toBe("blocked");
    expect(result.sawBlocker).toBe(true);
    expect(status.transitions).toEqual(["blocked"]);
  });

  it("can treat session-closed markers as terminal for fleet-style consumers", async () => {
    const service = new AgentSessionService({
      auditLog: new InMemoryMissionAuditLog(),
      idFactory: () => "audit-closed"
    });
    const status = new StatusController("awaiting");

    const result = await service.consume({
      stream: stream([telemetry({ [ANDROMEDA_SESSION_CLOSED_MARKER]: true })]),
      status,
      stopOnSessionClosed: true,
      audit: {
        missionId: "mission-1",
        workerId: "worker-1",
        projectId: "star-1",
        correlation: { traceId: "trace-1" }
      }
    });

    expect(result.finalStatus).toBe("succeeded");
    expect(result.sawSessionClosed).toBe(true);
  });

  it("does not complete a blocked session when a later closed marker arrives", async () => {
    const service = new AgentSessionService({
      auditLog: new InMemoryMissionAuditLog(),
      idFactory: () => "audit-blocked-close"
    });
    const status = new StatusController("running");

    const result = await service.consume({
      stream: stream([
        {
          ...blocker(),
          payload: { reason: "failed" }
        },
        telemetry({ [ANDROMEDA_SESSION_CLOSED_MARKER]: true })
      ]),
      status,
      stopOnSessionClosed: true,
      audit: {
        missionId: "mission-1",
        workerId: "worker-1",
        projectId: "star-1",
        correlation: { traceId: "trace-1" }
      }
    });

    expect(result.finalStatus).toBe("blocked");
    expect(result.sawBlocker).toBe(true);
    expect(result.sawSessionClosed).toBe(true);
    expect(status.transitions).toEqual(["blocked"]);
  });

  it("blocks the session when stream consumption fails", async () => {
    const service = new AgentSessionService({
      auditLog: new ThrowingAuditLog(),
      idFactory: () => "audit-fail"
    });
    const status = new StatusController("running");

    const result = await service.consume({
      stream: stream([telemetry({ ok: true })]),
      status,
      audit: {
        missionId: "mission-1",
        workerId: "worker-1",
        projectId: "star-1",
        correlation: { traceId: "trace-1" }
      }
    });

    expect(result.finalStatus).toBe("blocked");
    expect(result.sawBlocker).toBe(true);
  });
});
