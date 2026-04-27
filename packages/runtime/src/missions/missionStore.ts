import { randomUUID } from "node:crypto";

import type { Mission, MissionStatus, WorkerRole, WorkerRuntime } from "@andromeda/shared/domain/types";

/**
 * Lifecycle transitions for `Mission.status`.
 *
 * `running -> awaiting` is the SDK-backed parked-between-turns terminus:
 * the model emitted `end_turn` and the agent waits at the planet for a
 * follow-up. `running -> complete` is retained for legacy one-shot CLI
 * adapters (codex, openai) that auto-promote on subprocess exit.
 *
 * The "ship orbits until the user explicitly says complete" guarantee for
 * SDK missions is enforced at the *adapter* layer (the SDK adapter picks
 * `awaiting`, not `complete`, on turn end), not at the transition table
 * layer. `awaiting -> complete` is the explicit-user-action path.
 */
export const validMissionTransitions = {
  draft: ["planned", "cancelled"],
  planned: ["running", "cancelled"],
  running: ["awaiting", "reviewing", "blocked", "cancelled", "complete"],
  awaiting: ["running", "complete", "cancelled", "blocked"],
  reviewing: ["running", "complete", "blocked", "cancelled"],
  blocked: ["running", "awaiting", "cancelled"],
  complete: [],
  cancelled: []
} as const satisfies Readonly<Record<MissionStatus, readonly MissionStatus[]>>;

export interface MissionCreateInput {
  readonly targetStarId: string;
  readonly prompt: string;
  readonly runtime: WorkerRuntime;
  readonly role: WorkerRole;
  readonly sandboxMode: Mission["sandboxMode"];
  readonly worktreePath: string | null;
  readonly contextPolicyId?: string;
  readonly memoryLinkIds?: readonly string[];
}

export interface MissionFilter {
  readonly status?: MissionStatus;
  readonly runtime?: WorkerRuntime;
  readonly targetStarId?: string;
}

export interface MissionStore {
  create(input: MissionCreateInput): Promise<Mission>;
  get(id: string): Promise<Mission | null>;
  list(filter: MissionFilter): Promise<readonly Mission[]>;
  transition(id: string, nextStatus: MissionStatus): Promise<Mission>;
  /**
   * Update the worktreePath on an existing mission record. Called from
   * `mission:start` after the WorktreeManager allocates a fresh worktree
   * so the renderer's mission row picks up Open/Merge/Discard affordances
   * (which key off `worktreePath !== null`). Without this update the
   * store keeps the create-time `null` and the row falls into its
   * "Resolved" branch even while the worktree is live on disk.
   */
  setWorktreePath(id: string, path: string | null): Promise<Mission>;
}

/**
 * Returns whether a transition between two `MissionStatus` values is permitted by
 * `validMissionTransitions`. Exported so other layers (renderer/preload) can mirror the
 * legality check without reimplementing the table.
 */
export function isValidMissionTransition(from: MissionStatus, to: MissionStatus): boolean {
  const allowed = validMissionTransitions[from];
  return (allowed as readonly MissionStatus[]).includes(to);
}

export class InMemoryMissionStore implements MissionStore {
  private readonly missions = new Map<string, Mission>();

  public async create(input: MissionCreateInput): Promise<Mission> {
    const id = randomUUID();
    const eventStreamId = randomUUID();

    const mission: Mission = {
      id,
      targetStarId: input.targetStarId,
      prompt: input.prompt,
      runtime: input.runtime,
      role: input.role,
      sandboxMode: input.sandboxMode,
      worktreePath: input.worktreePath,
      status: "draft",
      eventStreamId,
      reviewBundleId: null,
      memoryLinkIds: input.memoryLinkIds ?? [],
      lastTurnAt: null
    };

    this.missions.set(id, mission);
    return mission;
  }

  public async get(id: string): Promise<Mission | null> {
    return this.missions.get(id) ?? null;
  }

  public async list(filter: MissionFilter): Promise<readonly Mission[]> {
    const all = Array.from(this.missions.values());
    return all.filter((mission) => {
      if (filter.status !== undefined && mission.status !== filter.status) {
        return false;
      }
      if (filter.runtime !== undefined && mission.runtime !== filter.runtime) {
        return false;
      }
      if (filter.targetStarId !== undefined && mission.targetStarId !== filter.targetStarId) {
        return false;
      }
      return true;
    });
  }

  public async transition(id: string, nextStatus: MissionStatus): Promise<Mission> {
    const existing = this.missions.get(id);
    if (existing === undefined) {
      throw new Error(`MissionStore.transition: no mission with id "${id}".`);
    }

    if (existing.status === nextStatus) {
      return existing;
    }

    if (!isValidMissionTransition(existing.status, nextStatus)) {
      throw new Error(
        `MissionStore.transition: illegal transition "${existing.status}" -> "${nextStatus}" for mission "${id}".`
      );
    }

    const updated: Mission = { ...existing, status: nextStatus };
    this.missions.set(id, updated);
    return updated;
  }

  public async setWorktreePath(id: string, path: string | null): Promise<Mission> {
    const existing = this.missions.get(id);
    if (existing === undefined) {
      throw new Error(`MissionStore.setWorktreePath: no mission with id "${id}".`);
    }
    if (existing.worktreePath === path) {
      return existing;
    }
    const updated: Mission = { ...existing, worktreePath: path };
    this.missions.set(id, updated);
    return updated;
  }
}
