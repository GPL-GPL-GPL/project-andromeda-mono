import { randomUUID } from "node:crypto";

import type { AndromedaEvent, Mission, MissionAuditEntry } from "@andromeda/shared/domain/types";

import {
  CollaborationOrchestratorBase,
  type CollaborationMode,
  type CollaborationRoleAssignment,
  type CollaborationSessionRecord
} from "./collaborationMode";
import type { MissionAuditLog, MissionStore } from "../missions";

/**
 * The baton object handed off between sequential workers in relay mode.
 * It carries enough context for the next worker to resume without re-reading
 * the entire mission audit log: the prior worker's summary, the next worker's
 * scope hint, and any outstanding blockers.
 */
export interface RelayBaton {
  readonly fromWorkerId: string;
  readonly toWorkerId: string;
  readonly missionId: string;
  readonly summary: string;
  readonly nextScope: string;
  readonly outstandingBlockers: readonly string[];
  readonly handedOffAt: string;
}

/**
 * Real-data constant: maximum baton hops permitted before the orchestrator
 * forces a review checkpoint. Prevents an unbounded relay chain from
 * silently consuming budget.
 */
export const relayMaxHopsBeforeReview = 5 as const;

export const RELAY_BATON_ACTION_KIND = "relay.baton.passed" as const;

export interface RelayModeOrchestratorDependencies {
  readonly missionStore: MissionStore;
  readonly auditLog: MissionAuditLog;
  readonly maxHopsBeforeReview?: number;
}

interface RelaySessionState {
  readonly missionsByMissionId: Map<string, Mission>;
  readonly assignmentsByMissionId: Map<string, CollaborationRoleAssignment>;
  hops: number;
  reviewCheckpointPending: boolean;
}

export class RelayModeOrchestrator extends CollaborationOrchestratorBase {
  private readonly missionStore: MissionStore;
  private readonly auditLog: MissionAuditLog;
  private readonly maxHopsBeforeReview: number;
  private readonly stateBySession = new Map<string, RelaySessionState>();
  // ^ keyed by session id (string form of CollaborationSessionId) so passBaton can look up by mission alone.

  public constructor(deps: RelayModeOrchestratorDependencies) {
    super();
    this.missionStore = deps.missionStore;
    this.auditLog = deps.auditLog;
    this.maxHopsBeforeReview = deps.maxHopsBeforeReview ?? relayMaxHopsBeforeReview;
  }

  protected modeLabel(_mode: CollaborationMode): string {
    return "relay";
  }

  protected buildAssignments(
    _mode: CollaborationMode,
    missions: readonly Mission[]
  ): readonly CollaborationRoleAssignment[] {
    if (missions.length < 2) {
      throw new Error(
        `RelayModeOrchestrator: requires at least 2 missions for handoff (got ${missions.length})`
      );
    }
    return missions.map((mission, idx): CollaborationRoleAssignment => ({
      workerId: mission.id,
      missionId: mission.id,
      baseRole: mission.role,
      modeRole: idx === 0 ? "baton-holder" : "relay-pending"
    }));
  }

  protected async runSession(record: CollaborationSessionRecord): Promise<void> {
    const state: RelaySessionState = {
      missionsByMissionId: new Map(record.missions.map((m) => [m.id, m])),
      assignmentsByMissionId: new Map(record.assignments.map((a) => [a.missionId, a])),
      hops: 0,
      reviewCheckpointPending: false
    };
    this.stateBySession.set(record.id as string, state);

    // First worker: planning -> running.
    const first = record.assignments[0];
    if (first === undefined) {
      this.closeStream(record);
      return;
    }
    if (!(await this.advanceMission(record, first.missionId, "planned"))) return;
    if (record.cancelled) {
      await this.cancelAll(record);
      return;
    }
    if (!(await this.advanceMission(record, first.missionId, "running"))) return;
    this.advancePhase(record, "writing", "relay started: first worker running");
    this.emit(record, {
      id: randomUUID(),
      kind: "telemetry",
      occurredAt: new Date().toISOString(),
      projectId: null,
      missionId: first.missionId,
      workerId: first.workerId,
      payload: {
        mode: "relay",
        modeRole: first.modeRole,
        action: "first-worker-started"
      }
    });
    // Subsequent workers wait for `passBaton`. The session run-loop ends here;
    // `passBaton` drives the rest.
  }

  protected override async onStop(record: CollaborationSessionRecord): Promise<void> {
    await this.cancelAll(record);
    this.stateBySession.delete(record.id as string);
  }

  /**
   * Hand the baton from the current running worker to the next mission. The
   * next worker is transitioned to `running`. After `maxHopsBeforeReview`
   * hops, additional handoffs are rejected until the orchestrator observes a
   * review checkpoint via {@link clearReviewCheckpoint}.
   */
  public async passBaton(baton: RelayBaton): Promise<void> {
    // Locate the session containing this mission.
    let foundRecord: CollaborationSessionRecord | null = null;
    let foundState: RelaySessionState | null = null;
    for (const [, state] of this.stateBySession.entries()) {
      if (state.missionsByMissionId.has(baton.missionId)) {
        foundState = state;
        break;
      }
    }
    if (foundState !== null) {
      for (const record of this.sessions.values()) {
        if (record.missions.some((m) => m.id === baton.missionId)) {
          foundRecord = record;
          break;
        }
      }
    }
    if (foundRecord === null || foundState === null) {
      throw new Error(`RelayModeOrchestrator.passBaton: no active session contains mission ${baton.missionId}`);
    }

    if (foundState.reviewCheckpointPending) {
      throw new Error(
        `RelayModeOrchestrator.passBaton: review checkpoint required after ${this.maxHopsBeforeReview} hops`
      );
    }

    // Persist the baton handoff to the audit log.
    const auditEntry: MissionAuditEntry = {
      id: randomUUID(),
      kind: "telemetry",
      occurredAt: baton.handedOffAt,
      projectId: null,
      missionId: baton.missionId,
      workerId: baton.toWorkerId,
      payload: {
        mode: "relay",
        fromWorkerId: baton.fromWorkerId,
        toWorkerId: baton.toWorkerId,
        summary: baton.summary,
        nextScope: baton.nextScope,
        outstandingBlockers: baton.outstandingBlockers
      },
      actor: { kind: "system", id: null },
      actionKind: RELAY_BATON_ACTION_KIND
    };
    try {
      await this.auditLog.append(auditEntry);
    } catch (error) {
      console.error(`[relay] audit log append failed for baton ${baton.missionId}`, error);
      throw error;
    }

    // Transition the from-worker's mission to "reviewing", and the to-worker's
    // mission to running. The to-worker mission is identified by the assignment
    // whose `workerId` matches `baton.toWorkerId`.
    const fromAssignment = this.findAssignmentByWorkerId(foundState, baton.fromWorkerId);
    const toAssignment = this.findAssignmentByWorkerId(foundState, baton.toWorkerId);
    if (toAssignment === null) {
      throw new Error(`RelayModeOrchestrator.passBaton: no assignment for toWorkerId=${baton.toWorkerId}`);
    }

    if (fromAssignment !== null) {
      const fromMission = await this.missionStore.get(fromAssignment.missionId);
      if (fromMission !== null && fromMission.status === "running") {
        try {
          await this.missionStore.transition(fromAssignment.missionId, "reviewing");
        } catch (error) {
          console.error(`[relay] from-mission ${fromAssignment.missionId} -> reviewing failed`, error);
        }
      }
    }

    const toMission = await this.missionStore.get(toAssignment.missionId);
    if (toMission === null) {
      throw new Error(`RelayModeOrchestrator.passBaton: to-mission ${toAssignment.missionId} not found`);
    }
    if (toMission.status === "draft") {
      await this.missionStore.transition(toAssignment.missionId, "planned");
    }
    if (toMission.status !== "running") {
      const refreshed = await this.missionStore.get(toAssignment.missionId);
      if (refreshed !== null && refreshed.status === "planned") {
        await this.missionStore.transition(toAssignment.missionId, "running");
      }
    }

    foundState.hops += 1;
    this.emit(foundRecord, {
      id: randomUUID(),
      kind: "telemetry",
      occurredAt: baton.handedOffAt,
      projectId: null,
      missionId: baton.missionId,
      workerId: baton.toWorkerId,
      payload: {
        mode: "relay",
        action: "baton-passed",
        hops: foundState.hops,
        summary: baton.summary,
        nextScope: baton.nextScope
      }
    });

    if (foundState.hops >= this.maxHopsBeforeReview) {
      foundState.reviewCheckpointPending = true;
      this.advancePhase(foundRecord, "reviewing", "relay max hops reached");
      this.emit(foundRecord, {
        id: randomUUID(),
        kind: "blocker",
        occurredAt: new Date().toISOString(),
        projectId: null,
        missionId: null,
        workerId: null,
        payload: {
          mode: "relay",
          action: "review-checkpoint-required",
          hops: foundState.hops,
          maxHopsBeforeReview: this.maxHopsBeforeReview
        }
      });
    }
  }

  /**
   * Reset the review checkpoint flag after a reviewer has signed off.
   * Necessary for a continued relay past `maxHopsBeforeReview`.
   */
  public clearReviewCheckpoint(sessionId: string): void {
    const state = this.stateBySession.get(sessionId);
    if (state === undefined) return;
    state.reviewCheckpointPending = false;
    state.hops = 0;
  }

  private findAssignmentByWorkerId(
    state: RelaySessionState,
    workerId: string
  ): CollaborationRoleAssignment | null {
    for (const assignment of state.assignmentsByMissionId.values()) {
      if (assignment.workerId === workerId) return assignment;
    }
    return null;
  }

  private async advanceMission(
    record: CollaborationSessionRecord,
    missionId: string,
    next: Mission["status"]
  ): Promise<boolean> {
    try {
      const mission = await this.missionStore.get(missionId);
      if (mission === null) {
        this.emit(record, this.errorEvent(missionId, `mission not found`));
        this.closeStream(record);
        return false;
      }
      if (mission.status === next) return true;
      await this.missionStore.transition(missionId, next);
      return true;
    } catch (error) {
      console.error(`[relay] advance mission ${missionId} -> ${next} failed`, error);
      this.emit(record, this.errorEvent(missionId, `advance failed: ${stringifyError(error)}`));
      this.closeStream(record);
      return false;
    }
  }

  private async cancelAll(record: CollaborationSessionRecord): Promise<void> {
    for (const assignment of record.assignments) {
      try {
        const mission = await this.missionStore.get(assignment.missionId);
        if (mission === null) continue;
        if (mission.status === "complete" || mission.status === "cancelled") continue;
        await this.missionStore.transition(assignment.missionId, "cancelled");
      } catch (error) {
        console.error(`[relay] cancel mission ${assignment.missionId} failed`, error);
      }
    }
  }

  private errorEvent(missionId: string, message: string): AndromedaEvent {
    return {
      id: randomUUID(),
      kind: "blocker",
      occurredAt: new Date().toISOString(),
      projectId: null,
      missionId,
      workerId: null,
      payload: {
        mode: "relay",
        error: true,
        message
      }
    };
  }
}

function stringifyError(value: unknown): string {
  if (value instanceof Error) return value.message;
  return String(value);
}
