import type {
  ExecutionNodeSessionCompleteInput,
  ExecutionNodeSessionFollowUpInput,
  ExecutionNodeSessionPort,
  ExecutionNodeSessionStartInput,
  ExecutionNodeSessionStartResult,
  RuntimeRegistry
} from "@andromeda/runtime";
import type {
  ExecutionNodeStatus,
  ExecutionRun,
  ExecutionRunNode,
  Mission
} from "@andromeda/shared/domain/types";

export interface RuntimeRegistryExecutionNodeSessionPortDependencies {
  readonly runtimeRegistry: RuntimeRegistry;
}

/**
 * Desktop adapter from durable execution nodes to the existing runtime adapter
 * contract. RuntimeAdapter still speaks Mission-shaped inputs, so this port
 * provides only the fields current spawn/sendPrompt/stop semantics require.
 */
export class RuntimeRegistryExecutionNodeSessionPort
  implements ExecutionNodeSessionPort
{
  public constructor(
    private readonly deps: RuntimeRegistryExecutionNodeSessionPortDependencies
  ) {}

  public async start(
    input: ExecutionNodeSessionStartInput
  ): Promise<ExecutionNodeSessionStartResult> {
    const adapter = this.deps.runtimeRegistry.get(input.node.runtime);
    const worker = await adapter.spawn(executionNodeToMission(input.run, input.node));
    return {
      workerId: worker.id,
      stream: adapter.streamEvents(worker.id)
    };
  }

  public async followUp(input: ExecutionNodeSessionFollowUpInput): Promise<void> {
    const adapter = this.deps.runtimeRegistry.get(input.node.runtime);
    await adapter.sendPrompt(input.workerId, input.prompt);
  }

  public async complete(input: ExecutionNodeSessionCompleteInput): Promise<void> {
    const adapter = this.deps.runtimeRegistry.get(input.node.runtime);
    await adapter.stop(input.workerId);
  }
}

export function executionNodeToMission(
  run: ExecutionRun,
  node: ExecutionRunNode
): Mission {
  return {
    id: node.legacyMissionId ?? node.id,
    targetStarId: node.targetStarId,
    prompt: node.prompt,
    runtime: node.runtime,
    role: node.role,
    modelSelection: node.modelSelection,
    sandboxMode: node.sandboxMode,
    worktreePath: node.worktreePath,
    status: executionNodeStatusToMissionStatus(node.status),
    eventStreamId: `execution:${run.id}:node:${node.id}`,
    reviewBundleId: null,
    memoryLinkIds: [],
    lastTurnAt: null,
    ...(run.legacyFleetRunId !== undefined ? { fleetRunId: run.legacyFleetRunId } : {}),
    ...(node.laneId !== null ? { laneId: node.laneId } : {}),
    ...(node.waveIndex !== null ? { waveIndex: node.waveIndex } : {})
  };
}

function executionNodeStatusToMissionStatus(status: ExecutionNodeStatus): Mission["status"] {
  switch (status) {
    case "succeeded":
      return "complete";
    case "failed":
    case "aborted":
    case "cancelled":
      return "cancelled";
    default:
      return status;
  }
}
