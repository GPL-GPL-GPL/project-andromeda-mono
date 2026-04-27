import { randomUUID } from "node:crypto";

import type { AndromedaEvent, Mission } from "@andromeda/shared/domain/types";

import {
  CollaborationOrchestratorBase,
  type CollaborationMode,
  type CollaborationRoleAssignment,
  type CollaborationSessionRecord
} from "./collaborationMode";
import { DefaultMissionPhaseGate, type MissionPhaseGate } from "./planWritePhases";
import type { MissionStore } from "../missions";

/**
 * Mode-specific role labels for pair programming. The driver issues the next
 * concrete write; the navigator reviews and refines the plan.
 */
export type PairModeRole = "driver" | "navigator";

/**
 * Real-data constant: every pair mode session must contain exactly one driver
 * and exactly one navigator. The orchestrator validates the missions list
 * against this shape before opening the session.
 */
export const pairModeRoleAssignment: Readonly<Record<PairModeRole, number>> = {
  driver: 1,
  navigator: 1
} as const;

export interface PairModeOrchestratorDependencies {
  readonly missionStore: MissionStore;
  readonly phaseGate?: MissionPhaseGate;
}

/**
 * Map each mission to a `PairModeRole` based on its `WorkerRole`. The first
 * mission with role `implementer` becomes the driver; the next mission with
 * role `reviewer`/`architect` becomes the navigator. Falls back to position
 * order if the explicit roles aren't present.
 */
function assignPairRoles(missions: readonly Mission[]): readonly PairModeRole[] | null {
  if (missions.length !== 2) {
    return null;
  }
  const [first, second] = missions;
  if (first === undefined || second === undefined) {
    return null;
  }

  // Heuristic: implementer drives, reviewer/architect navigates.
  if (first.role === "implementer" && second.role !== "implementer") {
    return ["driver", "navigator"];
  }
  if (second.role === "implementer" && first.role !== "implementer") {
    return ["navigator", "driver"];
  }
  // Default: index 0 is driver, index 1 is navigator.
  return ["driver", "navigator"];
}

export class PairModeOrchestrator extends CollaborationOrchestratorBase {
  private readonly missionStore: MissionStore;
  private readonly phaseGate: MissionPhaseGate;

  public constructor(deps: PairModeOrchestratorDependencies) {
    super();
    this.missionStore = deps.missionStore;
    this.phaseGate = deps.phaseGate ?? new DefaultMissionPhaseGate();
  }

  protected modeLabel(_mode: CollaborationMode): string {
    return "pair";
  }

  protected buildAssignments(
    _mode: CollaborationMode,
    missions: readonly Mission[]
  ): readonly CollaborationRoleAssignment[] {
    const roles = assignPairRoles(missions);
    if (roles === null) {
      throw new Error(
        `PairModeOrchestrator: pair mode requires exactly ${pairModeRoleAssignment.driver} driver and ${pairModeRoleAssignment.navigator} navigator (got ${missions.length} missions)`
      );
    }
    const driverCount = roles.filter((r) => r === "driver").length;
    const navigatorCount = roles.filter((r) => r === "navigator").length;
    if (driverCount !== pairModeRoleAssignment.driver || navigatorCount !== pairModeRoleAssignment.navigator) {
      throw new Error(
        `PairModeOrchestrator: invalid role distribution — drivers=${driverCount}, navigators=${navigatorCount}`
      );
    }
    return missions.map((mission, idx): CollaborationRoleAssignment => {
      const modeRole = roles[idx];
      if (modeRole === undefined) {
        throw new Error(`PairModeOrchestrator: missing role at index ${idx}`);
      }
      return {
        workerId: mission.id,
        missionId: mission.id,
        baseRole: mission.role,
        modeRole
      };
    });
  }

  protected async runSession(record: CollaborationSessionRecord): Promise<void> {
    // Phase 1 — planning. Wait for both missions to be at draft/planned and
    // gate-permitted before stepping forward.
    this.emitForAssignments(record, "planning", "pair planning opened");

    if (record.cancelled) {
      await this.cancelMissions(record);
      return;
    }

    const planOk = await this.transitionAll(record, "planned", "planning");
    if (!planOk || record.cancelled) {
      if (record.cancelled) await this.cancelMissions(record);
      return;
    }

    // Phase 2 — writing. Driver and navigator both go to running.
    if (!this.gateAllow(record, "writing")) {
      this.emitGateBlocked(record, "writing");
      return;
    }
    this.advancePhase(record, "writing", "pair writing started");
    const writingOk = await this.transitionAll(record, "running", "writing");
    if (!writingOk || record.cancelled) {
      if (record.cancelled) await this.cancelMissions(record);
      return;
    }
    this.emitForAssignments(record, "writing", "pair writing in progress");

    // Phase 3 — reviewing. Both missions transition to reviewing.
    if (!this.gateAllow(record, "reviewing")) {
      this.emitGateBlocked(record, "reviewing");
      return;
    }
    this.advancePhase(record, "reviewing", "pair review started");
    const reviewOk = await this.transitionAll(record, "reviewing", "reviewing");
    if (!reviewOk || record.cancelled) {
      if (record.cancelled) await this.cancelMissions(record);
      return;
    }
    this.emitForAssignments(record, "reviewing", "pair review opened");
    this.closeStream(record);
  }

  protected override async onStop(record: CollaborationSessionRecord): Promise<void> {
    await this.cancelMissions(record);
  }

  private gateAllow(record: CollaborationSessionRecord, nextPhase: "writing" | "reviewing"): boolean {
    const fromPhase = record.currentPhase;
    const allowed = this.phaseGate.nextPhases(fromPhase);
    return (allowed as readonly string[]).includes(nextPhase);
  }

  private async transitionAll(
    record: CollaborationSessionRecord,
    nextStatus: Mission["status"],
    contextPhase: "planning" | "writing" | "reviewing"
  ): Promise<boolean> {
    for (const assignment of record.assignments) {
      try {
        const mission = await this.missionStore.get(assignment.missionId);
        if (mission === null) {
          this.emit(record, this.errorEvent(assignment, `mission ${assignment.missionId} not found`));
          return false;
        }
        if (mission.status === nextStatus) continue;
        const decision = this.phaseGate.evaluate(contextPhase, nextStatus);
        if (decision.outcome === "blocked") {
          this.emit(record, this.errorEvent(assignment, `phase gate blocked: ${decision.reason}`));
          return false;
        }
        await this.missionStore.transition(assignment.missionId, nextStatus);
      } catch (error) {
        console.error(
          `[pair] mission ${assignment.missionId} transition to ${nextStatus} failed`,
          error
        );
        this.emit(record, this.errorEvent(assignment, `transition failed: ${stringifyError(error)}`));
        return false;
      }
    }
    return true;
  }

  private async cancelMissions(record: CollaborationSessionRecord): Promise<void> {
    for (const assignment of record.assignments) {
      try {
        const mission = await this.missionStore.get(assignment.missionId);
        if (mission === null) continue;
        if (mission.status === "complete" || mission.status === "cancelled") continue;
        await this.missionStore.transition(assignment.missionId, "cancelled");
      } catch (error) {
        console.error(`[pair] cancel for mission ${assignment.missionId} failed`, error);
      }
    }
  }

  private emitForAssignments(
    record: CollaborationSessionRecord,
    phase: "planning" | "writing" | "reviewing",
    message: string
  ): void {
    for (const assignment of record.assignments) {
      this.emit(record, {
        id: randomUUID(),
        kind: "telemetry",
        occurredAt: new Date().toISOString(),
        projectId: null,
        missionId: assignment.missionId,
        workerId: assignment.workerId,
        payload: {
          mode: "pair",
          phase,
          modeRole: assignment.modeRole,
          message
        }
      });
    }
  }

  private emitGateBlocked(
    record: CollaborationSessionRecord,
    phase: "writing" | "reviewing"
  ): void {
    this.emit(record, {
      id: randomUUID(),
      kind: "blocker",
      occurredAt: new Date().toISOString(),
      projectId: null,
      missionId: null,
      workerId: null,
      payload: {
        mode: "pair",
        phase,
        reason: `phase gate denied transition to ${phase}`
      }
    });
    this.closeStream(record);
  }

  private errorEvent(assignment: CollaborationRoleAssignment, message: string): AndromedaEvent {
    return {
      id: randomUUID(),
      kind: "blocker",
      occurredAt: new Date().toISOString(),
      projectId: null,
      missionId: assignment.missionId,
      workerId: assignment.workerId,
      payload: {
        mode: "pair",
        modeRole: assignment.modeRole,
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
