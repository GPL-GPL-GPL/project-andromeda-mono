import { randomUUID } from "node:crypto";

import type {
  FleetRun,
  FleetRunCreateInput,
  FleetRunStatus,
  FleetWaveState
} from "@andromeda/shared/domain/types";

/**
 * Lifecycle transitions for `FleetRun.status`.
 *
 * `pending`: created but the runner has not begun executing the first wave.
 * `running`: at least one wave is in flight.
 * `blocked`: execution is parked by an external blocker and can be inspected.
 * `succeeded`: every wave landed on the integration branch.
 * `failed`: a lane failed or a wave failed to merge; siblings may still
 * have completed but the integration is not whole.
 * `aborted`: explicit operator action (`abortRun`) cancelled the run.
 *
 * Mirror of `validMissionTransitions` in `missionStore.ts`.
 */
export const validFleetRunTransitions = {
  pending: ["running", "blocked", "aborted"],
  running: ["blocked", "succeeded", "failed", "aborted"],
  blocked: [],
  succeeded: [],
  failed: [],
  aborted: []
} as const satisfies Readonly<Record<FleetRunStatus, readonly FleetRunStatus[]>>;

export function isValidFleetRunTransition(
  from: FleetRunStatus,
  to: FleetRunStatus
): boolean {
  const allowed = validFleetRunTransitions[from];
  return (allowed as readonly FleetRunStatus[]).includes(to);
}

export interface FleetStore {
  create(input: FleetRunCreateInput): Promise<FleetRun>;
  get(id: string): Promise<FleetRun | null>;
  list(): Promise<readonly FleetRun[]>;
  transition(id: string, nextStatus: FleetRunStatus): Promise<FleetRun>;
  recordMissionForLane(
    fleetRunId: string,
    waveIndex: number,
    laneId: string,
    missionId: string
  ): Promise<FleetRun>;
  markWaveMerged(fleetRunId: string, waveIndex: number): Promise<FleetRun>;
}

export class InMemoryFleetStore implements FleetStore {
  private readonly fleets = new Map<string, FleetRun>();

  public async create(input: FleetRunCreateInput): Promise<FleetRun> {
    const id = randomUUID();
    const fleet: FleetRun = {
      id,
      specPath: input.specPath,
      integrationBranch: input.integrationBranch,
      baseSha: input.baseSha,
      status: "pending",
      waves: input.waves,
      missionIds: [],
      target: input.target,
      createdAt: new Date().toISOString()
    };
    this.fleets.set(id, fleet);
    return fleet;
  }

  public async get(id: string): Promise<FleetRun | null> {
    return this.fleets.get(id) ?? null;
  }

  public async list(): Promise<readonly FleetRun[]> {
    return Array.from(this.fleets.values());
  }

  public async transition(
    id: string,
    nextStatus: FleetRunStatus
  ): Promise<FleetRun> {
    const existing = this.fleets.get(id);
    if (existing === undefined) {
      throw new Error(`FleetStore.transition: no fleet with id "${id}".`);
    }
    if (existing.status === nextStatus) {
      return existing;
    }
    if (!isValidFleetRunTransition(existing.status, nextStatus)) {
      throw new Error(
        `FleetStore.transition: illegal transition "${existing.status}" -> "${nextStatus}" for fleet "${id}".`
      );
    }
    const finishedAt =
      nextStatus === "succeeded" ||
      nextStatus === "failed" ||
      nextStatus === "blocked" ||
      nextStatus === "aborted"
        ? new Date().toISOString()
        : existing.finishedAt;
    const updated: FleetRun = {
      ...existing,
      status: nextStatus,
      ...(finishedAt !== undefined ? { finishedAt } : {})
    };
    this.fleets.set(id, updated);
    return updated;
  }

  public async recordMissionForLane(
    fleetRunId: string,
    waveIndex: number,
    laneId: string,
    missionId: string
  ): Promise<FleetRun> {
    const existing = this.fleets.get(fleetRunId);
    if (existing === undefined) {
      throw new Error(
        `FleetStore.recordMissionForLane: no fleet with id "${fleetRunId}".`
      );
    }
    const waves = existing.waves.map<FleetWaveState>((wave) => {
      if (wave.index !== waveIndex) return wave;
      const idx = wave.laneIds.indexOf(laneId);
      if (idx === -1) {
        throw new Error(
          `FleetStore.recordMissionForLane: lane "${laneId}" not in wave ${waveIndex} of fleet "${fleetRunId}".`
        );
      }
      const nextMissionIds = [...wave.missionIds];
      nextMissionIds[idx] = missionId;
      return { ...wave, missionIds: nextMissionIds };
    });
    const updated: FleetRun = {
      ...existing,
      waves,
      missionIds: [...existing.missionIds, missionId]
    };
    this.fleets.set(fleetRunId, updated);
    return updated;
  }

  public async markWaveMerged(
    fleetRunId: string,
    waveIndex: number
  ): Promise<FleetRun> {
    const existing = this.fleets.get(fleetRunId);
    if (existing === undefined) {
      throw new Error(
        `FleetStore.markWaveMerged: no fleet with id "${fleetRunId}".`
      );
    }
    let found = false;
    const waves = existing.waves.map<FleetWaveState>((wave) => {
      if (wave.index !== waveIndex) return wave;
      found = true;
      return { ...wave, merged: true };
    });
    if (!found) {
      throw new Error(
        `FleetStore.markWaveMerged: no wave ${waveIndex} in fleet "${fleetRunId}".`
      );
    }
    const updated: FleetRun = { ...existing, waves };
    this.fleets.set(fleetRunId, updated);
    return updated;
  }
}
