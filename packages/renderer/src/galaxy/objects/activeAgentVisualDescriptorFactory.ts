import type { WorkerRuntime } from "@andromeda/shared/domain/types";

import {
  buildActiveAgentShipDescriptor,
  buildMissionTrailDescriptor,
  type ActiveAgentShipVisualDescriptor,
  type GalaxyVisualObjectDescriptor,
  type MissionTrailVisualDescriptor
} from "./visualObjectDescriptors";

export interface ActiveAgentVisualDescriptorInput {
  readonly missionId: string;
  readonly targetStarId: string;
  readonly runtime: WorkerRuntime;
  readonly fleetRunId?: string;
}

/**
 * Builds the descriptor pair owned by one active mission. The scene still
 * owns animation state; this factory keeps registry reconciliation focused on
 * visual object descriptors instead of inline ad hoc descriptor assembly.
 */
export class ActiveAgentVisualDescriptorFactory {
  public createDescriptors(
    input: ActiveAgentVisualDescriptorInput
  ): readonly [ActiveAgentShipVisualDescriptor, MissionTrailVisualDescriptor] {
    return [
      buildActiveAgentShipDescriptor(input),
      buildMissionTrailDescriptor({
        missionId: input.missionId,
        runtime: input.runtime
      })
    ];
  }

  public createManyDescriptors(
    inputs: readonly ActiveAgentVisualDescriptorInput[]
  ): readonly GalaxyVisualObjectDescriptor[] {
    const descriptors: GalaxyVisualObjectDescriptor[] = [];

    for (const input of inputs) {
      descriptors.push(...this.createDescriptors(input));
    }

    return descriptors;
  }
}
