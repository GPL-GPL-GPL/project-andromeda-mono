import { randomUUID } from "node:crypto";

import type { FleetStore } from "@andromeda/runtime";
import type { EventLedger } from "@andromeda/shared/db";
import type {
  AndromedaEvent,
  FleetRunStatus
} from "@andromeda/shared/domain/types";

export interface FleetCrashRecoveryDependencies {
  readonly fleetStore: FleetStore;
  readonly eventLedger: EventLedger;
  readonly persistDatabase: () => Promise<void>;
}

const INTERRUPTED_FLEET_STATUSES: readonly FleetRunStatus[] = ["pending", "running"];

export async function blockInterruptedFleetRuns(
  deps: FleetCrashRecoveryDependencies
): Promise<number> {
  const fleets = await deps.fleetStore.list();
  let blockedCount = 0;
  let appendedAudit = false;

  for (const fleet of fleets) {
    if (!INTERRUPTED_FLEET_STATUSES.includes(fleet.status)) {
      continue;
    }

    const previousStatus = fleet.status;
    try {
      const blocked = await deps.fleetStore.transition(fleet.id, "blocked");
      const occurredAt = new Date().toISOString();
      const event: AndromedaEvent = {
        id: randomUUID(),
        kind: "telemetry",
        occurredAt,
        projectId: null,
        missionId: null,
        workerId: null,
        payload: {
          actionKind: "fleet.recovery.blocked",
          fleetRunId: fleet.id,
          from: previousStatus,
          to: blocked.status,
          reason: "crashed: app restarted",
          specPath: fleet.specPath,
          integrationBranch: fleet.integrationBranch,
          baseSha: fleet.baseSha
        }
      };
      await deps.eventLedger.append(event);
      appendedAudit = true;
      blockedCount += 1;
    } catch (error) {
      console.error(
        `andromedaMain: failed to block interrupted fleet "${fleet.id}"`,
        error
      );
      if (error instanceof Error && error.stack !== undefined) {
        console.error(error.stack);
      }
    }
  }

  if (appendedAudit) {
    await deps.persistDatabase();
  }
  return blockedCount;
}
