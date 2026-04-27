import { randomUUID } from "node:crypto";

import type { AndromedaEvent, Mission, WorkerUnit } from "@andromeda/shared/domain/types";

import {
  CollaborationOrchestratorBase,
  type CollaborationMode,
  type CollaborationRoleAssignment,
  type CollaborationSessionRecord
} from "./collaborationMode";
import type { MissionStore, WorktreeAllocation, WorktreeManager } from "../missions";
import type { RuntimeRegistry } from "../runtime";

/**
 * Path -> owner worker id. Swarm mode requires every monitored path to have
 * exactly one owner; non-owners may read but not write. Implementations
 * enforce this at file-touch time via the `SwarmCoordinator`.
 */
export type FileOwnership = Readonly<Record<string, string>>;

export type FileOwnershipDecision =
  | { readonly outcome: "permitted" }
  | { readonly outcome: "denied"; readonly reason: string; readonly ownerWorkerId: string };

export interface SwarmCoordinator {
  registerOwnership(missionId: string, ownership: FileOwnership): Promise<void>;
  releaseOwnership(missionId: string): Promise<void>;
  evaluateWrite(workerId: string, path: string): Promise<FileOwnershipDecision>;
  listOwnership(missionId: string): Promise<FileOwnership>;
}

export interface SwarmModeOrchestratorDependencies {
  readonly missionStore: MissionStore;
  readonly runtimeRegistry: RuntimeRegistry;
  readonly worktreeManager: WorktreeManager;
}

export class SwarmModeOrchestrator
  extends CollaborationOrchestratorBase
  implements SwarmCoordinator
{
  private readonly missionStore: MissionStore;
  private readonly runtimeRegistry: RuntimeRegistry;
  private readonly worktreeManager: WorktreeManager;

  // missionId -> { workerId, ownership }
  private readonly ownershipByMission = new Map<
    string,
    { readonly workerId: string; readonly ownership: FileOwnership }
  >();
  // path -> { workerId, missionId }
  private readonly pathOwners = new Map<string, { readonly workerId: string; readonly missionId: string }>();

  // session id -> active worker units (so stop() can stop them)
  private readonly activeWorkers = new Map<string, WorkerUnit[]>();

  public constructor(deps: SwarmModeOrchestratorDependencies) {
    super();
    this.missionStore = deps.missionStore;
    this.runtimeRegistry = deps.runtimeRegistry;
    this.worktreeManager = deps.worktreeManager;
  }

  protected modeLabel(_mode: CollaborationMode): string {
    return "swarm";
  }

  protected buildAssignments(
    _mode: CollaborationMode,
    missions: readonly Mission[]
  ): readonly CollaborationRoleAssignment[] {
    if (missions.length === 0) {
      throw new Error("SwarmModeOrchestrator: requires at least one mission");
    }
    return missions.map((mission): CollaborationRoleAssignment => ({
      workerId: mission.id,
      missionId: mission.id,
      baseRole: mission.role,
      modeRole: "swarm-member"
    }));
  }

  protected async runSession(record: CollaborationSessionRecord): Promise<void> {
    const allocations = new Map<string, WorktreeAllocation>();
    const workers: WorkerUnit[] = [];
    this.activeWorkers.set(record.id as string, workers);

    // Allocate worktrees per mission and spawn workers concurrently.
    for (const assignment of record.assignments) {
      if (record.cancelled) {
        await this.cancelAll(record);
        return;
      }
      try {
        const allocation = await this.worktreeManager.allocate(assignment.missionId);
        allocations.set(assignment.missionId, allocation);
      } catch (error) {
        console.error(
          `[swarm] worktree allocation failed for mission ${assignment.missionId}`,
          error
        );
        this.emit(record, this.errorEvent(assignment, `worktree allocation failed: ${stringifyError(error)}`));
        // Continue with other missions — partial swarms are acceptable.
        continue;
      }

      try {
        const mission = await this.missionStore.get(assignment.missionId);
        if (mission === null) {
          this.emit(record, this.errorEvent(assignment, "mission not found"));
          continue;
        }
        if (mission.status === "draft") {
          await this.missionStore.transition(assignment.missionId, "planned");
        }
        await this.missionStore.transition(assignment.missionId, "running");
        const adapter = this.runtimeRegistry.get(mission.runtime);
        const worker = await adapter.spawn(mission);
        workers.push(worker);
      } catch (error) {
        console.error(`[swarm] spawn failed for mission ${assignment.missionId}`, error);
        this.emit(record, this.errorEvent(assignment, `spawn failed: ${stringifyError(error)}`));
      }
    }

    this.advancePhase(record, "writing", "swarm members running");
    this.emit(record, {
      id: randomUUID(),
      kind: "telemetry",
      occurredAt: new Date().toISOString(),
      projectId: null,
      missionId: null,
      workerId: null,
      payload: {
        mode: "swarm",
        action: "swarm-spawned",
        memberCount: workers.length
      }
    });
    // Run-loop ends here — swarm members run concurrently and report via
    // their own adapter.streamEvents; the session stays open until stop().
  }

  protected override async onStop(record: CollaborationSessionRecord): Promise<void> {
    await this.cancelAll(record);
  }

  // -- SwarmCoordinator -------------------------------------------------------

  public async registerOwnership(missionId: string, ownership: FileOwnership): Promise<void> {
    // The first ownership entry establishes the workerId — every entry in the
    // ownership record must share the same workerId since one mission == one worker.
    const workerIds = new Set(Object.values(ownership));
    if (workerIds.size === 0) {
      this.ownershipByMission.set(missionId, { workerId: "", ownership: {} });
      return;
    }
    if (workerIds.size > 1) {
      throw new Error(
        `SwarmModeOrchestrator.registerOwnership: ownership for mission ${missionId} spans multiple workers (${[...workerIds].join(", ")})`
      );
    }
    const [workerId] = [...workerIds];
    if (workerId === undefined) {
      throw new Error(`SwarmModeOrchestrator.registerOwnership: empty workerId for mission ${missionId}`);
    }
    // Reject if any path is already owned by a DIFFERENT worker.
    for (const [path, candidateOwner] of Object.entries(ownership)) {
      const existing = this.pathOwners.get(path);
      if (existing !== undefined && existing.workerId !== candidateOwner) {
        throw new Error(
          `SwarmModeOrchestrator.registerOwnership: path "${path}" already owned by ${existing.workerId} (mission ${existing.missionId})`
        );
      }
    }
    for (const [path, candidateOwner] of Object.entries(ownership)) {
      this.pathOwners.set(path, { workerId: candidateOwner, missionId });
    }
    this.ownershipByMission.set(missionId, { workerId, ownership });
  }

  public async releaseOwnership(missionId: string): Promise<void> {
    const record = this.ownershipByMission.get(missionId);
    if (record === undefined) return;
    for (const path of Object.keys(record.ownership)) {
      const current = this.pathOwners.get(path);
      if (current !== undefined && current.missionId === missionId) {
        this.pathOwners.delete(path);
      }
    }
    this.ownershipByMission.delete(missionId);
  }

  public async evaluateWrite(workerId: string, path: string): Promise<FileOwnershipDecision> {
    const owner = this.pathOwners.get(path);
    if (owner === undefined) {
      // No owner registered for this path — permit. Callers wanting strict
      // ownership should pre-register every monitored path.
      return { outcome: "permitted" };
    }
    if (owner.workerId === workerId) {
      return { outcome: "permitted" };
    }
    return {
      outcome: "denied",
      reason: `path "${path}" is owned by worker ${owner.workerId}`,
      ownerWorkerId: owner.workerId
    };
  }

  public async listOwnership(missionId: string): Promise<FileOwnership> {
    const record = this.ownershipByMission.get(missionId);
    if (record === undefined) return {};
    return record.ownership;
  }

  // -- helpers ----------------------------------------------------------------

  private async cancelAll(record: CollaborationSessionRecord): Promise<void> {
    const workers = this.activeWorkers.get(record.id as string) ?? [];
    for (const worker of workers) {
      try {
        const adapter = this.runtimeRegistry.get(worker.runtime);
        await adapter.stop(worker.id);
      } catch (error) {
        console.error(`[swarm] cancel worker ${worker.id} failed`, error);
      }
    }
    this.activeWorkers.delete(record.id as string);
    for (const assignment of record.assignments) {
      try {
        const mission = await this.missionStore.get(assignment.missionId);
        if (mission !== null && mission.status !== "complete" && mission.status !== "cancelled") {
          await this.missionStore.transition(assignment.missionId, "cancelled");
        }
        await this.releaseOwnership(assignment.missionId);
        try {
          await this.worktreeManager.release(assignment.missionId);
        } catch (error) {
          console.error(`[swarm] worktree release for mission ${assignment.missionId} failed`, error);
        }
      } catch (error) {
        console.error(`[swarm] cancel mission ${assignment.missionId} failed`, error);
      }
    }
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
        mode: "swarm",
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
