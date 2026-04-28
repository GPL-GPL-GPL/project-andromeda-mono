import type {
  AndromedaEvent,
  MissionAuditActor,
  MissionAuditEntry,
  MissionStatus,
  TelemetryCorrelation
} from "@andromeda/shared/domain/types";

import type { MissionAuditLog } from "../missions/auditLog";

import {
  ANDROMEDA_SESSION_CLOSED_MARKER,
  ANDROMEDA_TURN_END_MARKER
} from "./adapters";

export type AgentSessionStatus = MissionStatus | "succeeded" | "failed" | "aborted";

export function agentSessionStatusToMissionStatus(status: AgentSessionStatus): MissionStatus {
  switch (status) {
    case "succeeded":
      return "complete";
    case "failed":
    case "aborted":
      return "cancelled";
    default:
      return status;
  }
}

export interface AgentSessionStatusController {
  getStatus(): Promise<AgentSessionStatus | null>;
  transition(nextStatus: AgentSessionStatus): Promise<AgentSessionStatus>;
}

export interface AgentSessionAuditContext {
  readonly missionId: string | null;
  readonly workerId: string;
  readonly projectId: string | null;
  readonly actor?: MissionAuditActor;
  readonly correlation: TelemetryCorrelation;
}

export interface ConsumeAgentSessionInput {
  readonly stream: AsyncIterable<AndromedaEvent>;
  readonly status: AgentSessionStatusController;
  readonly audit: AgentSessionAuditContext;
  readonly stopOnTurnEnd?: boolean;
  readonly stopOnSessionClosed?: boolean;
}

export interface ConsumeAgentSessionResult {
  readonly finalStatus: AgentSessionStatus | null;
  readonly sawBlocker: boolean;
  readonly sawTurnEnd: boolean;
  readonly sawSessionClosed: boolean;
}

export interface AgentSessionServiceDependencies {
  readonly auditLog: MissionAuditLog;
  readonly now?: () => string;
  readonly idFactory?: () => string;
}

/**
 * Single owner for SDK stream interpretation. Mission and fleet orchestration
 * should call this service rather than reimplementing turn-end/blocker/session
 * marker handling in separate IPC/runtime paths.
 */
export class AgentSessionService {
  private readonly now: () => string;
  private readonly idFactory: () => string;

  public constructor(private readonly deps: AgentSessionServiceDependencies) {
    this.now = deps.now ?? defaultNow;
    this.idFactory = deps.idFactory ?? defaultIdFactory;
  }

  public async consume(input: ConsumeAgentSessionInput): Promise<ConsumeAgentSessionResult> {
    let sawBlocker = false;
    let sawTurnEnd = false;
    let sawSessionClosed = false;
    try {
      for await (const event of input.stream) {
        await this.appendRuntimeAudit(input.audit, event);
        if (event.kind === "blocker") {
          sawBlocker = true;
        }
        if (event.payload[ANDROMEDA_TURN_END_MARKER] === true) {
          sawTurnEnd = true;
          await this.applyTurnEndTransition(input.status, event.kind === "blocker");
          if (input.stopOnTurnEnd === true) {
            break;
          }
        }
        if (event.payload[ANDROMEDA_SESSION_CLOSED_MARKER] === true) {
          sawSessionClosed = true;
          if (input.stopOnSessionClosed === true) {
            if (!sawBlocker) {
              await this.transitionIfActive(input.status, "succeeded");
            }
            break;
          }
        }
      }
      await this.applyStreamEndTransition(input.status, sawBlocker);
    } catch (error) {
      console.error("AgentSessionService.consume: stream failed", error);
      await this.transitionIfActive(input.status, "blocked");
      return {
        finalStatus: await input.status.getStatus(),
        sawBlocker: true,
        sawTurnEnd,
        sawSessionClosed
      };
    }
    return {
      finalStatus: await input.status.getStatus(),
      sawBlocker,
      sawTurnEnd,
      sawSessionClosed
    };
  }

  private async appendRuntimeAudit(
    context: AgentSessionAuditContext,
    event: AndromedaEvent
  ): Promise<void> {
    const entry: MissionAuditEntry = {
      id: this.idFactory(),
      kind: event.kind,
      occurredAt: event.occurredAt || this.now(),
      projectId: event.projectId ?? context.projectId,
      missionId: event.missionId ?? context.missionId,
      workerId: event.workerId ?? context.workerId,
      correlation: {
        ...context.correlation,
        ...(event.correlation?.sourceEventId !== undefined
          ? { sourceEventId: event.correlation.sourceEventId }
          : { sourceEventId: event.id }),
        actionKind: event.correlation?.actionKind ?? `runtime.${event.kind}`
      },
      payload: event.payload,
      actor: context.actor ?? { kind: "worker", id: context.workerId },
      actionKind: event.correlation?.actionKind ?? `runtime.${event.kind}`
    };
    await this.deps.auditLog.append(entry);
  }

  private async applyTurnEndTransition(
    status: AgentSessionStatusController,
    blocker: boolean
  ): Promise<void> {
    if (blocker) {
      await this.transitionIfActive(status, "blocked");
      return;
    }
    const current = await status.getStatus();
    if (current === "running") {
      await status.transition("awaiting");
    }
  }

  private async applyStreamEndTransition(
    status: AgentSessionStatusController,
    sawBlocker: boolean
  ): Promise<void> {
    if (sawBlocker) {
      await this.transitionIfActive(status, "blocked");
      return;
    }
    const current = await status.getStatus();
    if (current === "running") {
      await status.transition("awaiting");
    }
  }

  private async transitionIfActive(
    status: AgentSessionStatusController,
    nextStatus: AgentSessionStatus
  ): Promise<void> {
    const current = await status.getStatus();
    if (current === nextStatus) {
      return;
    }
    if (
      current === "running" ||
      current === "awaiting" ||
      current === "reviewing" ||
      current === "blocked"
    ) {
      await status.transition(nextStatus);
    }
  }
}

function defaultNow(): string {
  return new Date().toISOString();
}

function defaultIdFactory(): string {
  return `session-audit-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 10)}`;
}
