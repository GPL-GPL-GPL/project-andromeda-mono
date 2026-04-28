import type {
  ExecutionNodeStatus,
  ExecutionRun,
  ExecutionRunCreateInput,
  ExecutionRunKind,
  ExecutionRunNode,
  ExecutionRunNodeCreateInput,
  ExecutionRunStatus,
  FleetTarget,
  MissionAuditEntry,
  WorkerRole,
  WorkerRuntime
} from "@andromeda/shared/domain/types";

/**
 * Enterprise execution command API. This is the replacement surface for the
 * split mission/fleet IPC model; legacy channels remain migration inputs until
 * the unified operations workspace ships.
 */
export const executionRunIpcChannels = {
  createRun: "andromeda:executionRun:createRun",
  createSingleRun: "andromeda:executionRun:createSingleRun",
  createFleetRun: "andromeda:executionRun:createFleetRun",
  createFleetRunFromPlan: "andromeda:executionRun:createFleetRunFromPlan",
  createNode: "andromeda:executionRun:createNode",
  getRun: "andromeda:executionRun:getRun",
  listRuns: "andromeda:executionRun:listRuns",
  startNode: "andromeda:executionRun:startNode",
  followUpNode: "andromeda:executionRun:followUpNode",
  completeNode: "andromeda:executionRun:completeNode",
  abortNode: "andromeda:executionRun:abortNode",
  abortRun: "andromeda:executionRun:abortRun",
  inspectAudit: "andromeda:executionRun:inspectAudit"
} as const;

export type ExecutionRunIpcChannel =
  (typeof executionRunIpcChannels)[keyof typeof executionRunIpcChannels];

export interface ExecutionRunCreateRunRequestPayload {
  readonly input: ExecutionRunCreateInput;
}

export interface ExecutionRunWorkerDefaultsRequestPayload {
  readonly targetStarId?: string;
  readonly runtime?: WorkerRuntime;
  readonly role?: WorkerRole;
  readonly sandboxMode?: ExecutionRunNodeCreateInput["sandboxMode"];
  readonly worktreePath?: string | null;
}

export interface ExecutionRunCreateSingleRunRequestPayload
  extends ExecutionRunWorkerDefaultsRequestPayload {
  readonly title: string;
  readonly target: FleetTarget;
  readonly prompt: string;
  readonly nodeId?: string;
}

export interface ExecutionRunFleetLaneRequestPayload {
  readonly id: string;
  readonly title: string;
  readonly dependsOn: readonly string[];
  readonly softDeps: readonly string[];
  readonly ownedPaths: readonly string[];
  readonly agentBrief: string;
  readonly rawScope: string;
  readonly sourceLine: number;
  readonly maxTurns?: number;
}

export interface ExecutionRunFleetWaveRequestPayload {
  readonly index: number;
  readonly laneIds: readonly string[];
}

export interface ExecutionRunFleetPlanRequestPayload {
  readonly specPath: string;
  readonly lanes: readonly ExecutionRunFleetLaneRequestPayload[];
  readonly waves: readonly ExecutionRunFleetWaveRequestPayload[];
}

export interface ExecutionRunCreateFleetRunRequestPayload
  extends ExecutionRunWorkerDefaultsRequestPayload {
  readonly title: string;
  readonly target: FleetTarget;
  readonly lanes: readonly ExecutionRunFleetLaneRequestPayload[];
  readonly waves?: readonly ExecutionRunFleetWaveRequestPayload[];
  readonly worktreePathsByLaneId?: Readonly<Record<string, string | null>>;
}

export interface ExecutionRunCreateFleetRunFromPlanRequestPayload
  extends Omit<ExecutionRunCreateFleetRunRequestPayload, "lanes" | "waves"> {
  readonly plan: ExecutionRunFleetPlanRequestPayload;
}

export interface ExecutionRunCreateNodeRequestPayload {
  readonly input: ExecutionRunNodeCreateInput;
}

export interface ExecutionRunGetRunRequestPayload {
  readonly executionRunId: string;
}

export interface ExecutionRunListRunsRequestPayload {
  readonly kind?: ExecutionRunKind;
  readonly status?: ExecutionRunStatus;
  readonly legacyMissionId?: string;
  readonly legacyFleetRunId?: string;
}

export interface ExecutionRunNodeCommandRequestPayload {
  readonly executionRunId: string;
  readonly executionNodeId: string;
}

export interface ExecutionRunFollowUpNodeRequestPayload
  extends ExecutionRunNodeCommandRequestPayload {
  readonly prompt: string;
}

export interface ExecutionRunAbortRunRequestPayload {
  readonly executionRunId: string;
}

export interface ExecutionRunInspectAuditRequestPayload {
  readonly executionRunId: string;
  readonly executionNodeId?: string;
  readonly legacyMissionId?: string;
  readonly legacyFleetRunId?: string;
  readonly sinceIso?: string;
  readonly limit?: number;
}

export interface ExecutionRunWithNodesPayload {
  readonly run: ExecutionRun;
  readonly nodes: readonly ExecutionRunNode[];
}

export interface ExecutionRunNodeCommandResponsePayload {
  readonly run: ExecutionRun;
  readonly node: ExecutionRunNode;
}

export interface ExecutionRunAbortRunResponsePayload {
  readonly run: ExecutionRun;
  readonly abortedNodeIds: readonly string[];
}

export interface ExecutionRunInspectAuditResponsePayload {
  readonly entries: readonly MissionAuditEntry[];
}

export type ExecutionRunIpcRequest =
  | {
      readonly channel: typeof executionRunIpcChannels.createRun;
      readonly payload: ExecutionRunCreateRunRequestPayload;
    }
  | {
      readonly channel: typeof executionRunIpcChannels.createSingleRun;
      readonly payload: ExecutionRunCreateSingleRunRequestPayload;
    }
  | {
      readonly channel: typeof executionRunIpcChannels.createFleetRun;
      readonly payload: ExecutionRunCreateFleetRunRequestPayload;
    }
  | {
      readonly channel: typeof executionRunIpcChannels.createFleetRunFromPlan;
      readonly payload: ExecutionRunCreateFleetRunFromPlanRequestPayload;
    }
  | {
      readonly channel: typeof executionRunIpcChannels.createNode;
      readonly payload: ExecutionRunCreateNodeRequestPayload;
    }
  | {
      readonly channel: typeof executionRunIpcChannels.getRun;
      readonly payload: ExecutionRunGetRunRequestPayload;
    }
  | {
      readonly channel: typeof executionRunIpcChannels.listRuns;
      readonly payload: ExecutionRunListRunsRequestPayload;
    }
  | {
      readonly channel: typeof executionRunIpcChannels.startNode;
      readonly payload: ExecutionRunNodeCommandRequestPayload;
    }
  | {
      readonly channel: typeof executionRunIpcChannels.followUpNode;
      readonly payload: ExecutionRunFollowUpNodeRequestPayload;
    }
  | {
      readonly channel: typeof executionRunIpcChannels.completeNode;
      readonly payload: ExecutionRunNodeCommandRequestPayload;
    }
  | {
      readonly channel: typeof executionRunIpcChannels.abortNode;
      readonly payload: ExecutionRunNodeCommandRequestPayload;
    }
  | {
      readonly channel: typeof executionRunIpcChannels.abortRun;
      readonly payload: ExecutionRunAbortRunRequestPayload;
    }
  | {
      readonly channel: typeof executionRunIpcChannels.inspectAudit;
      readonly payload: ExecutionRunInspectAuditRequestPayload;
    };

export type ExecutionRunIpcSuccess<TChannel extends ExecutionRunIpcChannel, TData> = {
  readonly ok: true;
  readonly channel: TChannel;
  readonly data: TData;
};

export type ExecutionRunIpcFailure<TChannel extends ExecutionRunIpcChannel> = {
  readonly ok: false;
  readonly channel: TChannel;
  readonly error: string;
};

export type ExecutionRunIpcResponse =
  | ExecutionRunIpcSuccess<typeof executionRunIpcChannels.createRun, ExecutionRunWithNodesPayload>
  | ExecutionRunIpcFailure<typeof executionRunIpcChannels.createRun>
  | ExecutionRunIpcSuccess<typeof executionRunIpcChannels.createSingleRun, ExecutionRunWithNodesPayload>
  | ExecutionRunIpcFailure<typeof executionRunIpcChannels.createSingleRun>
  | ExecutionRunIpcSuccess<typeof executionRunIpcChannels.createFleetRun, ExecutionRunWithNodesPayload>
  | ExecutionRunIpcFailure<typeof executionRunIpcChannels.createFleetRun>
  | ExecutionRunIpcSuccess<typeof executionRunIpcChannels.createFleetRunFromPlan, ExecutionRunWithNodesPayload>
  | ExecutionRunIpcFailure<typeof executionRunIpcChannels.createFleetRunFromPlan>
  | ExecutionRunIpcSuccess<typeof executionRunIpcChannels.createNode, ExecutionRunNodeCommandResponsePayload>
  | ExecutionRunIpcFailure<typeof executionRunIpcChannels.createNode>
  | ExecutionRunIpcSuccess<typeof executionRunIpcChannels.getRun, ExecutionRunWithNodesPayload | null>
  | ExecutionRunIpcFailure<typeof executionRunIpcChannels.getRun>
  | ExecutionRunIpcSuccess<typeof executionRunIpcChannels.listRuns, { readonly runs: readonly ExecutionRun[] }>
  | ExecutionRunIpcFailure<typeof executionRunIpcChannels.listRuns>
  | ExecutionRunIpcSuccess<typeof executionRunIpcChannels.startNode, ExecutionRunNodeCommandResponsePayload>
  | ExecutionRunIpcFailure<typeof executionRunIpcChannels.startNode>
  | ExecutionRunIpcSuccess<typeof executionRunIpcChannels.followUpNode, ExecutionRunNodeCommandResponsePayload>
  | ExecutionRunIpcFailure<typeof executionRunIpcChannels.followUpNode>
  | ExecutionRunIpcSuccess<typeof executionRunIpcChannels.completeNode, ExecutionRunNodeCommandResponsePayload>
  | ExecutionRunIpcFailure<typeof executionRunIpcChannels.completeNode>
  | ExecutionRunIpcSuccess<typeof executionRunIpcChannels.abortNode, ExecutionRunNodeCommandResponsePayload>
  | ExecutionRunIpcFailure<typeof executionRunIpcChannels.abortNode>
  | ExecutionRunIpcSuccess<typeof executionRunIpcChannels.abortRun, ExecutionRunAbortRunResponsePayload>
  | ExecutionRunIpcFailure<typeof executionRunIpcChannels.abortRun>
  | ExecutionRunIpcSuccess<typeof executionRunIpcChannels.inspectAudit, ExecutionRunInspectAuditResponsePayload>
  | ExecutionRunIpcFailure<typeof executionRunIpcChannels.inspectAudit>;

export const EXECUTION_RUN_EVENT_CHANNEL = "andromeda:executionRun:event";

export type ExecutionRunEventPayload =
  | {
      readonly type: "run.changed";
      readonly executionRunId: string;
      readonly run: ExecutionRun;
      readonly previousStatus?: ExecutionRunStatus;
    }
  | {
      readonly type: "node.changed";
      readonly executionRunId: string;
      readonly executionNodeId: string;
      readonly run: ExecutionRun;
      readonly node: ExecutionRunNode;
      readonly previousStatus?: ExecutionNodeStatus;
    };

export interface ExecutionRunPreloadApi {
  createRun(
    payload: ExecutionRunCreateRunRequestPayload
  ): Promise<
    | ExecutionRunIpcSuccess<typeof executionRunIpcChannels.createRun, ExecutionRunWithNodesPayload>
    | ExecutionRunIpcFailure<typeof executionRunIpcChannels.createRun>
  >;
  createSingleRun(
    payload: ExecutionRunCreateSingleRunRequestPayload
  ): Promise<
    | ExecutionRunIpcSuccess<typeof executionRunIpcChannels.createSingleRun, ExecutionRunWithNodesPayload>
    | ExecutionRunIpcFailure<typeof executionRunIpcChannels.createSingleRun>
  >;
  createFleetRun(
    payload: ExecutionRunCreateFleetRunRequestPayload
  ): Promise<
    | ExecutionRunIpcSuccess<typeof executionRunIpcChannels.createFleetRun, ExecutionRunWithNodesPayload>
    | ExecutionRunIpcFailure<typeof executionRunIpcChannels.createFleetRun>
  >;
  createFleetRunFromPlan(
    payload: ExecutionRunCreateFleetRunFromPlanRequestPayload
  ): Promise<
    | ExecutionRunIpcSuccess<typeof executionRunIpcChannels.createFleetRunFromPlan, ExecutionRunWithNodesPayload>
    | ExecutionRunIpcFailure<typeof executionRunIpcChannels.createFleetRunFromPlan>
  >;
  createNode(
    payload: ExecutionRunCreateNodeRequestPayload
  ): Promise<
    | ExecutionRunIpcSuccess<typeof executionRunIpcChannels.createNode, ExecutionRunNodeCommandResponsePayload>
    | ExecutionRunIpcFailure<typeof executionRunIpcChannels.createNode>
  >;
  getRun(
    payload: ExecutionRunGetRunRequestPayload
  ): Promise<
    | ExecutionRunIpcSuccess<typeof executionRunIpcChannels.getRun, ExecutionRunWithNodesPayload | null>
    | ExecutionRunIpcFailure<typeof executionRunIpcChannels.getRun>
  >;
  listRuns(
    payload?: ExecutionRunListRunsRequestPayload
  ): Promise<
    | ExecutionRunIpcSuccess<typeof executionRunIpcChannels.listRuns, { readonly runs: readonly ExecutionRun[] }>
    | ExecutionRunIpcFailure<typeof executionRunIpcChannels.listRuns>
  >;
  startNode(
    payload: ExecutionRunNodeCommandRequestPayload
  ): Promise<
    | ExecutionRunIpcSuccess<typeof executionRunIpcChannels.startNode, ExecutionRunNodeCommandResponsePayload>
    | ExecutionRunIpcFailure<typeof executionRunIpcChannels.startNode>
  >;
  followUpNode(
    payload: ExecutionRunFollowUpNodeRequestPayload
  ): Promise<
    | ExecutionRunIpcSuccess<typeof executionRunIpcChannels.followUpNode, ExecutionRunNodeCommandResponsePayload>
    | ExecutionRunIpcFailure<typeof executionRunIpcChannels.followUpNode>
  >;
  completeNode(
    payload: ExecutionRunNodeCommandRequestPayload
  ): Promise<
    | ExecutionRunIpcSuccess<typeof executionRunIpcChannels.completeNode, ExecutionRunNodeCommandResponsePayload>
    | ExecutionRunIpcFailure<typeof executionRunIpcChannels.completeNode>
  >;
  abortNode(
    payload: ExecutionRunNodeCommandRequestPayload
  ): Promise<
    | ExecutionRunIpcSuccess<typeof executionRunIpcChannels.abortNode, ExecutionRunNodeCommandResponsePayload>
    | ExecutionRunIpcFailure<typeof executionRunIpcChannels.abortNode>
  >;
  abortRun(
    payload: ExecutionRunAbortRunRequestPayload
  ): Promise<
    | ExecutionRunIpcSuccess<typeof executionRunIpcChannels.abortRun, ExecutionRunAbortRunResponsePayload>
    | ExecutionRunIpcFailure<typeof executionRunIpcChannels.abortRun>
  >;
  inspectAudit(
    payload: ExecutionRunInspectAuditRequestPayload
  ): Promise<
    | ExecutionRunIpcSuccess<typeof executionRunIpcChannels.inspectAudit, ExecutionRunInspectAuditResponsePayload>
    | ExecutionRunIpcFailure<typeof executionRunIpcChannels.inspectAudit>
  >;
  onEvent(listener: (payload: ExecutionRunEventPayload) => void): () => void;
}

export function isTerminalExecutionNodeStatus(status: ExecutionNodeStatus): boolean {
  return (
    status === "succeeded" ||
    status === "failed" ||
    status === "aborted" ||
    status === "cancelled"
  );
}
