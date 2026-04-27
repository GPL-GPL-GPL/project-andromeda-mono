import type { MissionStatus } from "@andromeda/shared/domain/types";

import type { CollaborationPhase } from "./collaborationMode";

/**
 * Decision returned by `MissionPhaseGate.evaluate`. Distinct from `boolean`
 * so callers can surface the blocker reason in the renderer.
 */
export type MissionPhaseDecision =
  | { readonly outcome: "permitted" }
  | { readonly outcome: "blocked"; readonly reason: string };

/**
 * Real-data constant: maps each `CollaborationPhase` to the `MissionStatus`
 * values that are valid while in that phase. This is the contract enforced
 * by Step 73 (planning before write).
 *
 * - `planning`: the mission must be in `draft` or `planned` (no live writes).
 * - `writing`: the mission must be `running`.
 * - `reviewing`: the mission must be `reviewing` or terminal.
 */
export const missionPhaseAllowedStatuses = {
  planning: ["draft", "planned"],
  writing: ["running"],
  reviewing: ["reviewing", "complete", "blocked", "cancelled"]
} as const satisfies Readonly<Record<CollaborationPhase, readonly MissionStatus[]>>;

/**
 * Real-data constant: the linear phase progression. The orchestrator drives a
 * session through `planning -> writing -> reviewing`. `reviewing` is terminal
 * for the phase machine — re-running a mission resets the mission state, not
 * the session phase.
 */
export const phaseTransitions = {
  planning: ["writing"],
  writing: ["reviewing"],
  reviewing: []
} as const satisfies Readonly<Record<CollaborationPhase, readonly CollaborationPhase[]>>;

export interface MissionPhaseGate {
  evaluate(phase: CollaborationPhase, status: MissionStatus): MissionPhaseDecision;
  /**
   * Returns the allowed phase transitions out of `phase`. Used by the
   * orchestrator to advance a session through planning -> writing -> reviewing.
   */
  nextPhases(phase: CollaborationPhase): readonly CollaborationPhase[];
}

export class DefaultMissionPhaseGate implements MissionPhaseGate {
  public evaluate(phase: CollaborationPhase, status: MissionStatus): MissionPhaseDecision {
    const allowed = missionPhaseAllowedStatuses[phase] as readonly MissionStatus[];
    if (allowed.includes(status)) {
      return { outcome: "permitted" };
    }
    return {
      outcome: "blocked",
      reason: `phase "${phase}" forbids mission status "${status}" (allowed: ${allowed.join(", ")})`
    };
  }

  public nextPhases(phase: CollaborationPhase): readonly CollaborationPhase[] {
    return phaseTransitions[phase];
  }
}
