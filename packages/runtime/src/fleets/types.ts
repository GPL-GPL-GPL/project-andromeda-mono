import type { ModelSelection } from "@andromeda/shared/domain/types";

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
  readonly modelSelection?: ModelSelection;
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
