import type {
  ExecutionNodeStatus,
  ExecutionRunStatus,
  ProjectActivitySignal,
  ProjectActivitySummary,
  ProjectExecutionActivity,
  ProjectExecutionRunActivity,
  ProjectModelActivity
} from "@andromeda/shared/domain/types";

import type { ExecutionRunWithNodes } from "./executionRunService";

export function buildProjectActivitySummaries(
  states: readonly ExecutionRunWithNodes[],
  options: { readonly includeIdle?: boolean; readonly projectIds?: readonly string[] } = {}
): readonly ProjectActivitySummary[] {
  const summaries = new Map<string, ProjectActivityAccumulator>();
  for (const projectId of options.projectIds ?? []) {
    summaries.set(projectId, createAccumulator(projectId));
  }

  for (const state of states) {
    const projectIds = projectIdsForState(state);
    for (const projectId of projectIds) {
      const accumulator = summaries.get(projectId) ?? createAccumulator(projectId);
      applyRunToAccumulator(accumulator, state, projectId);
      summaries.set(projectId, accumulator);
    }
  }

  return [...summaries.values()]
    .filter((summary) => options.includeIdle === true || summary.totalNodeCount > 0)
    .map(finalizeAccumulator)
    .sort((left, right) => right.updatedAt.localeCompare(left.updatedAt));
}

export function buildProjectExecutionActivity(
  states: readonly ExecutionRunWithNodes[],
  projectId: string,
  options: { readonly liveSessionNodeIds?: readonly string[] } = {}
): ProjectExecutionActivity {
  const summaries = buildProjectActivitySummaries(states, {
    includeIdle: true,
    projectIds: [projectId]
  });
  const summary = summaries[0] ?? finalizeAccumulator(createAccumulator(projectId));
  const liveSessionNodeIds = new Set(options.liveSessionNodeIds ?? []);
  const projectLiveSessionNodeIds: string[] = [];
  const runs: ProjectExecutionRunActivity[] = [];

  for (const state of states) {
    const nodes = state.nodes.filter((node) => node.targetStarId === projectId);
    const runTargetsProject =
      state.run.target.kind === "project" && state.run.target.starId === projectId;
    if (nodes.length === 0 && !runTargetsProject) {
      continue;
    }
    runs.push({
      run: state.run,
      nodes: nodes.length > 0 ? nodes : state.nodes
    });
    for (const node of nodes) {
      if (liveSessionNodeIds.has(node.id)) {
        projectLiveSessionNodeIds.push(node.id);
      }
    }
  }

  runs.sort((left, right) => right.run.updatedAt.localeCompare(left.run.updatedAt));
  return { projectId, summary, liveSessionNodeIds: projectLiveSessionNodeIds, runs };
}

interface ProjectActivityAccumulator {
  readonly projectId: string;
  runIds: Set<string>;
  activeRunIds: Set<string>;
  totalNodeCount: number;
  activeNodeCount: number;
  blockedNodeCount: number;
  awaitingNodeCount: number;
  reviewingNodeCount: number;
  terminalNodeCount: number;
  updatedAt: string;
  modelCounts: Map<string, ProjectModelActivityDraft>;
}

interface ProjectModelActivityDraft {
  readonly provider: ProjectModelActivity["provider"];
  readonly modelId: string;
  readonly displayName: string;
  activeNodeCount: number;
  totalNodeCount: number;
}

function createAccumulator(projectId: string): ProjectActivityAccumulator {
  return {
    projectId,
    runIds: new Set(),
    activeRunIds: new Set(),
    totalNodeCount: 0,
    activeNodeCount: 0,
    blockedNodeCount: 0,
    awaitingNodeCount: 0,
    reviewingNodeCount: 0,
    terminalNodeCount: 0,
    updatedAt: new Date(0).toISOString(),
    modelCounts: new Map()
  };
}

function applyRunToAccumulator(
  accumulator: ProjectActivityAccumulator,
  state: ExecutionRunWithNodes,
  projectId: string
): void {
  const nodes = state.nodes.filter((node) => node.targetStarId === projectId);
  if (nodes.length === 0 && state.run.target.kind !== "project") {
    return;
  }
  if (nodes.length === 0 && state.run.target.kind === "project" && state.run.target.starId !== projectId) {
    return;
  }

  accumulator.runIds.add(state.run.id);
  if (isActiveRunStatus(state.run.status)) {
    accumulator.activeRunIds.add(state.run.id);
  }
  accumulator.updatedAt = maxIso(accumulator.updatedAt, state.run.updatedAt);

  for (const node of nodes) {
    accumulator.totalNodeCount += 1;
    accumulator.updatedAt = maxIso(accumulator.updatedAt, node.updatedAt);
    if (isActiveNodeStatus(node.status)) accumulator.activeNodeCount += 1;
    if (node.status === "blocked") accumulator.blockedNodeCount += 1;
    if (node.status === "awaiting") accumulator.awaitingNodeCount += 1;
    if (node.status === "reviewing") accumulator.reviewingNodeCount += 1;
    if (isTerminalNodeStatus(node.status)) accumulator.terminalNodeCount += 1;

    const model = node.modelSelection.effective ?? node.modelSelection.requested;
    const key = `${model.provider}:${model.id}`;
    const draft = accumulator.modelCounts.get(key) ?? {
      provider: model.provider,
      modelId: model.id,
      displayName: model.displayName,
      activeNodeCount: 0,
      totalNodeCount: 0
    };
    draft.totalNodeCount += 1;
    if (isActiveNodeStatus(node.status)) draft.activeNodeCount += 1;
    accumulator.modelCounts.set(key, draft);
  }
}

function finalizeAccumulator(accumulator: ProjectActivityAccumulator): ProjectActivitySummary {
  return {
    projectId: accumulator.projectId,
    activeRunCount: accumulator.activeRunIds.size,
    totalRunCount: accumulator.runIds.size,
    activeNodeCount: accumulator.activeNodeCount,
    totalNodeCount: accumulator.totalNodeCount,
    blockedNodeCount: accumulator.blockedNodeCount,
    awaitingNodeCount: accumulator.awaitingNodeCount,
    reviewingNodeCount: accumulator.reviewingNodeCount,
    terminalNodeCount: accumulator.terminalNodeCount,
    modelBreakdown: [...accumulator.modelCounts.values()]
      .sort((left, right) => right.activeNodeCount - left.activeNodeCount || left.modelId.localeCompare(right.modelId))
      .map((entry) => ({
        provider: entry.provider,
        modelId: entry.modelId,
        displayName: entry.displayName,
        activeNodeCount: entry.activeNodeCount,
        totalNodeCount: entry.totalNodeCount
      })),
    signal: resolveSignal(accumulator),
    updatedAt: accumulator.updatedAt
  };
}

function projectIdsForState(state: ExecutionRunWithNodes): readonly string[] {
  const projectIds = new Set<string>();
  if (state.run.target.kind === "project") {
    projectIds.add(state.run.target.starId);
  }
  for (const node of state.nodes) {
    if (node.targetStarId.length > 0 && node.targetStarId !== "andromeda-home") {
      projectIds.add(node.targetStarId);
    }
  }
  return [...projectIds];
}

function resolveSignal(accumulator: ProjectActivityAccumulator): ProjectActivitySignal {
  if (accumulator.blockedNodeCount > 0) return "blocked";
  if (accumulator.awaitingNodeCount > 0 || accumulator.reviewingNodeCount > 0) return "attention";
  if (accumulator.activeNodeCount > 0) return "active";
  return "idle";
}

function isActiveRunStatus(status: ExecutionRunStatus): boolean {
  return status === "running" || status === "awaiting" || status === "blocked";
}

function isActiveNodeStatus(status: ExecutionNodeStatus): boolean {
  return (
    status === "running" ||
    status === "awaiting" ||
    status === "reviewing" ||
    status === "blocked"
  );
}

function isTerminalNodeStatus(status: ExecutionNodeStatus): boolean {
  return status === "succeeded" || status === "failed" || status === "aborted" || status === "cancelled";
}

function maxIso(left: string, right: string): string {
  return left.localeCompare(right) >= 0 ? left : right;
}
