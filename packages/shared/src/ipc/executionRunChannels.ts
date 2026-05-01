import type {
  AndromedaEvent,
  ExecutionNodeStatus,
  ExecutionRun,
  ExecutionRunCreateInput,
  ExecutionRunKind,
  ExecutionRunNode,
  ExecutionRunNodeCreateInput,
  ExecutionRunStatus,
  FleetTarget,
  MissionAuditEntry,
  ModelSelection,
  WorkerRole,
  WorkerRuntime
} from "@andromeda/shared/domain/types";
import type { MissionDiffSummaryFile } from "@andromeda/shared/ipc/missionChannels";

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
  previewGitInit: "andromeda:executionRun:previewGitInit",
  initializeGit: "andromeda:executionRun:initializeGit",
  compileFleetPlan: "andromeda:executionRun:compileFleetPlan",
  parseFleetPlan: "andromeda:executionRun:parseFleetPlan",
  startNode: "andromeda:executionRun:startNode",
  followUpNode: "andromeda:executionRun:followUpNode",
  completeNode: "andromeda:executionRun:completeNode",
  abortNode: "andromeda:executionRun:abortNode",
  abortRun: "andromeda:executionRun:abortRun",
  revealWorktree: "andromeda:executionRun:revealWorktree",
  summarizeWorktreeDiff: "andromeda:executionRun:summarizeWorktreeDiff",
  mergeWorktree: "andromeda:executionRun:mergeWorktree",
  discardWorktree: "andromeda:executionRun:discardWorktree",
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
  readonly modelSelection?: ModelSelection;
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
  readonly modelSelection?: ModelSelection;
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

export interface ExecutionRunPreviewGitInitRequestPayload {
  readonly projectId: string;
  readonly gitignoreContent: string;
  readonly maxFiles?: number;
}

export interface ExecutionRunInitializeGitRequestPayload {
  readonly projectId: string;
  readonly gitignoreContent: string;
  readonly commitMessage?: string;
}

export interface ExecutionRunFleetCompileRequestPayload {
  readonly prose: string;
  readonly model?: string;
}

export interface ExecutionRunFleetCompileLanePreview {
  readonly id: string;
  readonly title: string;
  readonly dependsOn: readonly string[];
  readonly softDeps: readonly string[];
  readonly ownedPaths: readonly string[];
  readonly agentBrief: string;
  readonly rawScope: string;
  readonly sourceLine: number;
  readonly modelSelection?: ModelSelection;
}

export interface ExecutionRunFleetParseSpecRequestPayload {
  readonly specMarkdown: string;
}

export type ExecutionRunFleetParseSpecResponsePayload =
  | {
      readonly ok: true;
      readonly lanesPreview: readonly ExecutionRunFleetCompileLanePreview[];
    }
  | {
      readonly ok: false;
      readonly error: string;
      readonly parseErrorLine?: number;
    };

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

export interface ExecutionRunNodeWorktreeRequestPayload
  extends ExecutionRunNodeCommandRequestPayload {}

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

export interface ExecutionRunPreviewGitInitResponsePayload {
  readonly projectId: string;
  readonly absolutePath: string;
  readonly suggestedGitignore: string;
  readonly filesToCommit: readonly string[];
  readonly totalBytes: number;
  readonly truncated: boolean;
}

export interface ExecutionRunInitializeGitResponsePayload {
  readonly projectId: string;
  readonly absolutePath: string;
  readonly initialCommitSha: string;
}

export type ExecutionRunFleetCompileResponsePayload =
  | {
      readonly ok: true;
      readonly specMarkdown: string;
      readonly specPath: string;
      readonly lanesPreview: readonly ExecutionRunFleetCompileLanePreview[];
      readonly promptVersion: string;
    }
  | {
      readonly ok: false;
      readonly error: string;
      readonly specMarkdown: string;
      readonly parseErrorLine?: number;
      readonly promptVersion: string;
    };

export interface ExecutionRunRevealWorktreeResponsePayload {
  readonly executionRunId: string;
  readonly executionNodeId: string;
  readonly revealedPath: string;
}

export interface ExecutionRunSummarizeWorktreeDiffResponsePayload {
  readonly executionRunId: string;
  readonly executionNodeId: string;
  readonly worktreeKey: string;
  readonly legacyMissionId?: string;
  readonly projectRepoPath: string;
  readonly projectBranch: string;
  readonly missionBranch: string;
  readonly baseCommitSha: string;
  readonly headCommitSha: string;
  readonly insertions: number;
  readonly deletions: number;
  readonly changedFiles: readonly MissionDiffSummaryFile[];
  readonly pendingWorktreeFiles: readonly MissionDiffSummaryFile[];
  readonly projectHasUncommittedChanges: boolean;
  readonly worktreeHasUncommittedChanges: boolean;
}

export interface ExecutionRunMergeWorktreeResponsePayload {
  readonly executionRunId: string;
  readonly executionNodeId: string;
  readonly worktreeKey: string;
  readonly legacyMissionId?: string;
  readonly projectRepoPath: string;
  readonly projectBranch: string;
  readonly missionBranch: string;
  readonly mergedCommitSha: string;
  readonly removedWorktree: boolean;
}

export interface ExecutionRunDiscardWorktreeResponsePayload {
  readonly executionRunId: string;
  readonly executionNodeId: string;
  readonly worktreeKey: string;
  readonly legacyMissionId?: string;
  readonly projectRepoPath: string;
  readonly missionBranch: string;
  readonly removedWorktree: boolean;
  readonly removedBranch: boolean;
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
      readonly channel: typeof executionRunIpcChannels.previewGitInit;
      readonly payload: ExecutionRunPreviewGitInitRequestPayload;
    }
  | {
      readonly channel: typeof executionRunIpcChannels.initializeGit;
      readonly payload: ExecutionRunInitializeGitRequestPayload;
    }
  | {
      readonly channel: typeof executionRunIpcChannels.compileFleetPlan;
      readonly payload: ExecutionRunFleetCompileRequestPayload;
    }
  | {
      readonly channel: typeof executionRunIpcChannels.parseFleetPlan;
      readonly payload: ExecutionRunFleetParseSpecRequestPayload;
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
      readonly channel: typeof executionRunIpcChannels.revealWorktree;
      readonly payload: ExecutionRunNodeWorktreeRequestPayload;
    }
  | {
      readonly channel: typeof executionRunIpcChannels.summarizeWorktreeDiff;
      readonly payload: ExecutionRunNodeWorktreeRequestPayload;
    }
  | {
      readonly channel: typeof executionRunIpcChannels.mergeWorktree;
      readonly payload: ExecutionRunNodeWorktreeRequestPayload;
    }
  | {
      readonly channel: typeof executionRunIpcChannels.discardWorktree;
      readonly payload: ExecutionRunNodeWorktreeRequestPayload;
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
  | ExecutionRunIpcSuccess<typeof executionRunIpcChannels.previewGitInit, ExecutionRunPreviewGitInitResponsePayload>
  | ExecutionRunIpcFailure<typeof executionRunIpcChannels.previewGitInit>
  | ExecutionRunIpcSuccess<typeof executionRunIpcChannels.initializeGit, ExecutionRunInitializeGitResponsePayload>
  | ExecutionRunIpcFailure<typeof executionRunIpcChannels.initializeGit>
  | ExecutionRunIpcSuccess<typeof executionRunIpcChannels.compileFleetPlan, ExecutionRunFleetCompileResponsePayload>
  | ExecutionRunIpcFailure<typeof executionRunIpcChannels.compileFleetPlan>
  | ExecutionRunIpcSuccess<typeof executionRunIpcChannels.parseFleetPlan, ExecutionRunFleetParseSpecResponsePayload>
  | ExecutionRunIpcFailure<typeof executionRunIpcChannels.parseFleetPlan>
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
  | ExecutionRunIpcSuccess<typeof executionRunIpcChannels.revealWorktree, ExecutionRunRevealWorktreeResponsePayload>
  | ExecutionRunIpcFailure<typeof executionRunIpcChannels.revealWorktree>
  | ExecutionRunIpcSuccess<typeof executionRunIpcChannels.summarizeWorktreeDiff, ExecutionRunSummarizeWorktreeDiffResponsePayload>
  | ExecutionRunIpcFailure<typeof executionRunIpcChannels.summarizeWorktreeDiff>
  | ExecutionRunIpcSuccess<typeof executionRunIpcChannels.mergeWorktree, ExecutionRunMergeWorktreeResponsePayload>
  | ExecutionRunIpcFailure<typeof executionRunIpcChannels.mergeWorktree>
  | ExecutionRunIpcSuccess<typeof executionRunIpcChannels.discardWorktree, ExecutionRunDiscardWorktreeResponsePayload>
  | ExecutionRunIpcFailure<typeof executionRunIpcChannels.discardWorktree>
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
    }
  | {
      readonly type: "node.sessionEvent";
      readonly executionRunId: string;
      readonly executionNodeId: string;
      readonly workerId: string;
      readonly event: AndromedaEvent;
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
  previewGitInit(
    payload: ExecutionRunPreviewGitInitRequestPayload
  ): Promise<
    | ExecutionRunIpcSuccess<typeof executionRunIpcChannels.previewGitInit, ExecutionRunPreviewGitInitResponsePayload>
    | ExecutionRunIpcFailure<typeof executionRunIpcChannels.previewGitInit>
  >;
  initializeGit(
    payload: ExecutionRunInitializeGitRequestPayload
  ): Promise<
    | ExecutionRunIpcSuccess<typeof executionRunIpcChannels.initializeGit, ExecutionRunInitializeGitResponsePayload>
    | ExecutionRunIpcFailure<typeof executionRunIpcChannels.initializeGit>
  >;
  compileFleetPlan(
    payload: ExecutionRunFleetCompileRequestPayload
  ): Promise<
    | ExecutionRunIpcSuccess<typeof executionRunIpcChannels.compileFleetPlan, ExecutionRunFleetCompileResponsePayload>
    | ExecutionRunIpcFailure<typeof executionRunIpcChannels.compileFleetPlan>
  >;
  parseFleetPlan(
    payload: ExecutionRunFleetParseSpecRequestPayload
  ): Promise<
    | ExecutionRunIpcSuccess<typeof executionRunIpcChannels.parseFleetPlan, ExecutionRunFleetParseSpecResponsePayload>
    | ExecutionRunIpcFailure<typeof executionRunIpcChannels.parseFleetPlan>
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
  revealWorktree(
    payload: ExecutionRunNodeWorktreeRequestPayload
  ): Promise<
    | ExecutionRunIpcSuccess<typeof executionRunIpcChannels.revealWorktree, ExecutionRunRevealWorktreeResponsePayload>
    | ExecutionRunIpcFailure<typeof executionRunIpcChannels.revealWorktree>
  >;
  summarizeWorktreeDiff(
    payload: ExecutionRunNodeWorktreeRequestPayload
  ): Promise<
    | ExecutionRunIpcSuccess<typeof executionRunIpcChannels.summarizeWorktreeDiff, ExecutionRunSummarizeWorktreeDiffResponsePayload>
    | ExecutionRunIpcFailure<typeof executionRunIpcChannels.summarizeWorktreeDiff>
  >;
  mergeWorktree(
    payload: ExecutionRunNodeWorktreeRequestPayload
  ): Promise<
    | ExecutionRunIpcSuccess<typeof executionRunIpcChannels.mergeWorktree, ExecutionRunMergeWorktreeResponsePayload>
    | ExecutionRunIpcFailure<typeof executionRunIpcChannels.mergeWorktree>
  >;
  discardWorktree(
    payload: ExecutionRunNodeWorktreeRequestPayload
  ): Promise<
    | ExecutionRunIpcSuccess<typeof executionRunIpcChannels.discardWorktree, ExecutionRunDiscardWorktreeResponsePayload>
    | ExecutionRunIpcFailure<typeof executionRunIpcChannels.discardWorktree>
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
