import type {
  ExecutionNodeStatus,
  ExecutionRun,
  ExecutionRunNode,
  ExecutionRunStatus,
  FleetTarget,
  WorkerRuntime
} from "@andromeda/shared/domain/types";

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

export interface ExecutionRunVisualDescriptorInput {
  readonly run: ExecutionRun;
  readonly nodes: readonly ExecutionRunNode[];
}

export const ANDROMEDA_HOME_TARGET_STAR_ID = "andromeda-home";

const activeExecutionRunStatuses = new Set<ExecutionRunStatus>([
  "running",
  "awaiting",
  "blocked"
]);

const activeExecutionNodeStatuses = new Set<ExecutionNodeStatus>([
  "running",
  "awaiting",
  "reviewing",
  "blocked"
]);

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

  public createExecutionRunDescriptors(
    input: ExecutionRunVisualDescriptorInput
  ): readonly GalaxyVisualObjectDescriptor[] {
    if (!isActiveExecutionRunStatus(input.run.status)) {
      return [];
    }

    const descriptors: GalaxyVisualObjectDescriptor[] = [];

    for (const node of input.nodes) {
      if (node.executionRunId !== input.run.id || !isActiveExecutionNodeStatus(node.status)) {
        continue;
      }

      descriptors.push(
        ...this.createDescriptors({
          missionId: executionRunNodeMissionId(input.run.id, node.id),
          targetStarId: resolveExecutionRunTargetStarId(input.run.target, node.targetStarId),
          runtime: node.runtime,
          ...resolveExecutionRunFleetRunId(input.run)
        })
      );
    }

    return descriptors;
  }

  public createManyExecutionRunDescriptors(
    inputs: readonly ExecutionRunVisualDescriptorInput[]
  ): readonly GalaxyVisualObjectDescriptor[] {
    const descriptors: GalaxyVisualObjectDescriptor[] = [];

    for (const input of inputs) {
      descriptors.push(...this.createExecutionRunDescriptors(input));
    }

    return descriptors;
  }
}

export function executionRunNodeMissionId(executionRunId: string, executionNodeId: string): string {
  return `execution-run:${executionRunId}:node:${executionNodeId}`;
}

export function isActiveExecutionRunStatus(status: ExecutionRunStatus): boolean {
  return activeExecutionRunStatuses.has(status);
}

export function isActiveExecutionNodeStatus(status: ExecutionNodeStatus): boolean {
  return activeExecutionNodeStatuses.has(status);
}

function resolveExecutionRunTargetStarId(target: FleetTarget, nodeTargetStarId: string): string {
  switch (target.kind) {
    case "home":
      return ANDROMEDA_HOME_TARGET_STAR_ID;
    case "project":
      return target.starId;
    case "newProject":
      return nodeTargetStarId;
  }
}

function resolveExecutionRunFleetRunId(
  run: ExecutionRun
): { readonly fleetRunId?: string } {
  const fleetRunId = run.legacyFleetRunId ?? (run.kind === "fleet" ? run.id : undefined);
  return fleetRunId !== undefined ? { fleetRunId } : {};
}
