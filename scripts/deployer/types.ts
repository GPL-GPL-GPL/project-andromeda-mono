export interface Lane {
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

export interface Wave {
  readonly index: number;
  readonly laneIds: readonly string[];
}

export interface DeployPlan {
  readonly specPath: string;
  readonly lanes: readonly Lane[];
  readonly waves: readonly Wave[];
}

export type LaneOutcome =
  | "success"
  | "sdk_error"
  | "validation_failed"
  | "skipped";

export interface LaneResult {
  readonly laneId: string;
  readonly outcome: LaneOutcome;
  readonly worktreePath: string;
  readonly branchName: string;
  readonly durationMs: number;
  readonly errorMessage?: string;
  readonly costUsd?: number;
  readonly turnCount?: number;
}

export interface RunSummary {
  readonly runId: string;
  readonly specPath: string;
  readonly integrationBranch: string;
  readonly startedAt: string;
  readonly finishedAt: string;
  readonly waves: ReadonlyArray<{
    readonly index: number;
    readonly results: readonly LaneResult[];
    readonly merged: boolean;
  }>;
  readonly succeeded: boolean;
}
