import { randomUUID } from "node:crypto";

import type { AndromedaEvent, Mission, WorkerUnit } from "@andromeda/shared/domain/types";

import {
  CollaborationOrchestratorBase,
  type CollaborationMode,
  type CollaborationRoleAssignment,
  type CollaborationSessionRecord
} from "./collaborationMode";
import type { MissionStore } from "../missions";
import type { RuntimeRegistry } from "../runtime";

/**
 * Mode-specific role labels for adversarial review. The proposer drafts a
 * change; the critic stress-tests it. Alternation continues until the critic
 * signals satisfaction or the orchestrator's max-rounds budget is exhausted.
 */
export type AdversarialReviewRole = "proposer" | "critic";

/**
 * Alternation contract for adversarial review. Each round contains one
 * proposer turn followed by one critic turn. The orchestrator tags each
 * `AndromedaEvent` it emits with the active role so the renderer can color
 * them via `runtimeIdentity` tokens.
 */
export interface AdversarialAlternation {
  readonly maxRounds: number;
  readonly roundOrder: readonly AdversarialReviewRole[];
}

/**
 * Real-data constant: default alternation contract. Eight rounds is enough to
 * surface most disagreements while still bounded so a runaway critic cannot
 * stall a session indefinitely.
 */
export const defaultAdversarialAlternation: AdversarialAlternation = {
  maxRounds: 8,
  roundOrder: ["proposer", "critic"]
} as const;

/**
 * Sentinel payload key used to mark a critic event as "satisfied", which
 * triggers early termination of the alternation loop. Renderer/UI surfaces
 * may set this via the `RuntimeAdapter`.
 */
export const ADVERSARIAL_CRITIC_SATISFIED_KEY = "criticSatisfied" as const;

export interface AdversarialReviewModeOrchestratorDependencies {
  readonly missionStore: MissionStore;
  readonly runtimeRegistry: RuntimeRegistry;
  readonly alternation?: AdversarialAlternation;
}

export class AdversarialReviewModeOrchestrator extends CollaborationOrchestratorBase {
  private readonly missionStore: MissionStore;
  private readonly runtimeRegistry: RuntimeRegistry;
  private readonly alternation: AdversarialAlternation;
  private readonly activeWorkers = new Map<string, WorkerUnit[]>();

  public constructor(deps: AdversarialReviewModeOrchestratorDependencies) {
    super();
    this.missionStore = deps.missionStore;
    this.runtimeRegistry = deps.runtimeRegistry;
    this.alternation = deps.alternation ?? defaultAdversarialAlternation;
  }

  protected modeLabel(_mode: CollaborationMode): string {
    return "adversarial-review";
  }

  protected buildAssignments(
    _mode: CollaborationMode,
    missions: readonly Mission[]
  ): readonly CollaborationRoleAssignment[] {
    if (missions.length !== 2) {
      throw new Error(
        `AdversarialReviewModeOrchestrator: requires exactly 2 missions (got ${missions.length})`
      );
    }
    const order = this.alternation.roundOrder;
    return missions.map((mission, idx): CollaborationRoleAssignment => {
      const role = order[idx % order.length];
      if (role === undefined) {
        throw new Error("AdversarialReviewModeOrchestrator: empty roundOrder");
      }
      return {
        workerId: mission.id,
        missionId: mission.id,
        baseRole: mission.role,
        modeRole: role
      };
    });
  }

  protected async runSession(record: CollaborationSessionRecord): Promise<void> {
    const workersByRole = new Map<AdversarialReviewRole, CollaborationRoleAssignment>();
    for (const assignment of record.assignments) {
      workersByRole.set(assignment.modeRole as AdversarialReviewRole, assignment);
    }
    const proposer = workersByRole.get("proposer");
    const critic = workersByRole.get("critic");
    if (proposer === undefined || critic === undefined) {
      this.emit(record, this.errorEvent(null, "missing proposer or critic in role assignments"));
      this.closeStream(record);
      return;
    }

    // Move both missions through planning -> running.
    if (!(await this.advanceMission(record, proposer, "planned"))) return;
    if (!(await this.advanceMission(record, critic, "planned"))) return;
    if (record.cancelled) {
      await this.cancelAll(record);
      return;
    }
    if (!(await this.advanceMission(record, proposer, "running"))) return;
    if (!(await this.advanceMission(record, critic, "running"))) return;
    this.advancePhase(record, "writing", "adversarial review writing");

    let criticSatisfied = false;
    for (let round = 1; round <= this.alternation.maxRounds; round++) {
      if (record.cancelled) {
        await this.cancelAll(record);
        return;
      }

      for (const role of this.alternation.roundOrder) {
        if (record.cancelled) {
          await this.cancelAll(record);
          return;
        }
        const assignment = workersByRole.get(role);
        if (assignment === undefined) continue;
        const turnSatisfied = await this.runTurn(record, assignment, round);
        if (role === "critic" && turnSatisfied) {
          criticSatisfied = true;
        }
      }

      if (criticSatisfied) {
        this.emit(record, {
          id: randomUUID(),
          kind: "telemetry",
          occurredAt: new Date().toISOString(),
          projectId: null,
          missionId: null,
          workerId: null,
          payload: {
            mode: "adversarial-review",
            terminated: "critic-satisfied",
            roundsRun: round
          }
        });
        break;
      }
    }

    if (record.cancelled) {
      await this.cancelAll(record);
      return;
    }

    // Phase 3: reviewing.
    this.advancePhase(record, "reviewing", "adversarial review settled");
    await this.advanceMission(record, proposer, "reviewing");
    await this.advanceMission(record, critic, "reviewing");
    this.closeStream(record);
  }

  protected override async onStop(record: CollaborationSessionRecord): Promise<void> {
    await this.cancelAll(record);
  }

  private async runTurn(
    record: CollaborationSessionRecord,
    assignment: CollaborationRoleAssignment,
    round: number
  ): Promise<boolean> {
    const mission = await this.missionStore.get(assignment.missionId);
    if (mission === null) {
      this.emit(record, this.errorEvent(assignment, `mission not found`));
      return false;
    }

    let worker: WorkerUnit | null = null;
    try {
      const adapter = this.runtimeRegistry.get(mission.runtime);
      worker = await adapter.spawn(mission);
      const list = this.activeWorkers.get(record.id) ?? [];
      list.push(worker);
      this.activeWorkers.set(record.id, list);

      // Drain the adapter's event stream, tag each with the active role.
      let satisfied = false;
      for await (const event of adapter.streamEvents(worker.id)) {
        if (record.cancelled) break;
        const tagged: AndromedaEvent = {
          ...event,
          payload: {
            ...event.payload,
            mode: "adversarial-review",
            modeRole: assignment.modeRole,
            round
          }
        };
        this.emit(record, tagged);
        if (
          assignment.modeRole === "critic" &&
          (tagged.payload as Record<string, unknown>)[ADVERSARIAL_CRITIC_SATISFIED_KEY] === true
        ) {
          satisfied = true;
        }
      }
      return satisfied;
    } catch (error) {
      console.error(
        `[adversarial-review] turn failed for ${assignment.modeRole} mission ${assignment.missionId}`,
        error
      );
      this.emit(record, this.errorEvent(assignment, `turn failed: ${stringifyError(error)}`));
      return false;
    } finally {
      if (worker !== null) {
        try {
          const adapter = this.runtimeRegistry.get(mission.runtime);
          await adapter.stop(worker.id);
        } catch (error) {
          console.error(`[adversarial-review] stop worker ${worker.id} failed`, error);
        }
      }
    }
  }

  private async advanceMission(
    record: CollaborationSessionRecord,
    assignment: CollaborationRoleAssignment,
    next: Mission["status"]
  ): Promise<boolean> {
    try {
      const mission = await this.missionStore.get(assignment.missionId);
      if (mission === null) {
        this.emit(record, this.errorEvent(assignment, "mission not found"));
        this.closeStream(record);
        return false;
      }
      if (mission.status === next) return true;
      await this.missionStore.transition(assignment.missionId, next);
      return true;
    } catch (error) {
      console.error(
        `[adversarial-review] advance mission ${assignment.missionId} -> ${next} failed`,
        error
      );
      this.emit(record, this.errorEvent(assignment, `advance failed: ${stringifyError(error)}`));
      this.closeStream(record);
      return false;
    }
  }

  private async cancelAll(record: CollaborationSessionRecord): Promise<void> {
    const workers = this.activeWorkers.get(record.id) ?? [];
    for (const worker of workers) {
      try {
        const adapter = this.runtimeRegistry.get(worker.runtime);
        await adapter.stop(worker.id);
      } catch (error) {
        console.error(`[adversarial-review] cancel worker ${worker.id} failed`, error);
      }
    }
    this.activeWorkers.delete(record.id);
    for (const assignment of record.assignments) {
      try {
        const mission = await this.missionStore.get(assignment.missionId);
        if (mission === null) continue;
        if (mission.status === "complete" || mission.status === "cancelled") continue;
        await this.missionStore.transition(assignment.missionId, "cancelled");
      } catch (error) {
        console.error(`[adversarial-review] cancel mission ${assignment.missionId} failed`, error);
      }
    }
  }

  private errorEvent(
    assignment: CollaborationRoleAssignment | null,
    message: string
  ): AndromedaEvent {
    return {
      id: randomUUID(),
      kind: "blocker",
      occurredAt: new Date().toISOString(),
      projectId: null,
      missionId: assignment === null ? null : assignment.missionId,
      workerId: assignment === null ? null : assignment.workerId,
      payload: {
        mode: "adversarial-review",
        modeRole: assignment === null ? null : assignment.modeRole,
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
