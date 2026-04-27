import type { Mission } from "@andromeda/shared/domain/types";

import {
  DefaultMissionPhaseGate,
  type MissionPhaseDecision,
  type MissionPhaseGate
} from "./planWritePhases";
import type { CollaborationPhase } from "./collaborationMode";
import type { MissionStore } from "../missions";

/**
 * Glue between a `MissionPhaseGate` and a `MissionStore`. Sessions stay in
 * `planning` until every mission's status is permitted by the gate AND the
 * gate authorizes the next-phase transition (`planning -> writing`).
 *
 * `authorizeAdvance` returns `permitted` only when:
 * 1. The gate's `nextPhases(currentPhase)` includes `targetPhase`.
 * 2. Every mission's current `MissionStatus` is permitted by the gate
 *    against the target phase.
 */
export class MissionPlanningGate {
  private readonly missionStore: MissionStore;
  private readonly gate: MissionPhaseGate;

  public constructor(missionStore: MissionStore, gate?: MissionPhaseGate) {
    this.missionStore = missionStore;
    this.gate = gate ?? new DefaultMissionPhaseGate();
  }

  public evaluatePhase(
    phase: CollaborationPhase,
    missions: readonly Mission[]
  ): MissionPhaseDecision {
    for (const mission of missions) {
      const decision = this.gate.evaluate(phase, mission.status);
      if (decision.outcome === "blocked") {
        return {
          outcome: "blocked",
          reason: `mission ${mission.id}: ${decision.reason}`
        };
      }
    }
    return { outcome: "permitted" };
  }

  public async authorizeAdvance(
    fromPhase: CollaborationPhase,
    toPhase: CollaborationPhase,
    missionIds: readonly string[]
  ): Promise<MissionPhaseDecision> {
    const allowed = this.gate.nextPhases(fromPhase) as readonly CollaborationPhase[];
    if (!allowed.includes(toPhase)) {
      return {
        outcome: "blocked",
        reason: `gate forbids advance ${fromPhase} -> ${toPhase} (allowed: ${allowed.join(", ") || "none"})`
      };
    }
    const missions: Mission[] = [];
    for (const id of missionIds) {
      const mission = await this.missionStore.get(id);
      if (mission === null) {
        return { outcome: "blocked", reason: `mission ${id} not found` };
      }
      missions.push(mission);
    }
    return this.evaluatePhase(toPhase, missions);
  }

  public nextPhases(phase: CollaborationPhase): readonly CollaborationPhase[] {
    return this.gate.nextPhases(phase);
  }
}
