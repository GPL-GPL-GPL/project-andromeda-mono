import type {
  ExecutionNodeStatus,
  ExecutionRun,
  ExecutionRunCreateInput,
  ExecutionRunNode,
  ExecutionRunNodeCreateInput,
  ExecutionRunStatus
} from "@andromeda/shared/domain/types";

import type { AgentSessionStatus } from "../runtime/agentSessionService";

import type { ExecutionRunStore } from "./executionRunStore";

export interface ExecutionRunWithNodes {
  readonly run: ExecutionRun;
  readonly nodes: readonly ExecutionRunNode[];
}

export interface CreateExecutionRunCommand {
  readonly run: ExecutionRunCreateInput;
  readonly nodes?: readonly Omit<ExecutionRunNodeCreateInput, "executionRunId">[];
}

export interface ExecutionRunServiceDependencies {
  readonly store: ExecutionRunStore;
}

/**
 * Command-oriented domain service for the enterprise execution model. UI and
 * IPC layers should express mutations through this service rather than reaching
 * into stores or legacy mission/fleet state machines directly.
 */
export class ExecutionRunService {
  public constructor(private readonly deps: ExecutionRunServiceDependencies) {}

  public async create(command: CreateExecutionRunCommand): Promise<ExecutionRunWithNodes> {
    const run = await this.deps.store.createRun(command.run);
    const nodes: ExecutionRunNode[] = [];
    for (const nodeInput of command.nodes ?? []) {
      nodes.push(
        await this.deps.store.createNode({
          ...nodeInput,
          executionRunId: run.id
        })
      );
    }
    return { run, nodes };
  }

  public async get(executionRunId: string): Promise<ExecutionRunWithNodes | null> {
    const run = await this.deps.store.getRun(executionRunId);
    if (run === null) {
      return null;
    }
    return {
      run,
      nodes: await this.deps.store.listNodes(executionRunId)
    };
  }

  public async list(filter: { readonly status?: ExecutionRunStatus } = {}): Promise<readonly ExecutionRun[]> {
    return this.deps.store.listRuns(filter);
  }

  public async createNode(input: ExecutionRunNodeCreateInput): Promise<ExecutionRunWithNodes> {
    await this.requireRun(input.executionRunId);
    await this.deps.store.createNode(input);
    return this.requireRunWithNodes(input.executionRunId);
  }

  public async setNodeWorktreePath(
    executionRunId: string,
    executionNodeId: string,
    worktreePath: string | null
  ): Promise<ExecutionRunWithNodes> {
    await this.requireNode(executionNodeId, executionRunId);
    await this.deps.store.setNodeWorktreePath(executionNodeId, worktreePath);
    return this.requireRunWithNodes(executionRunId);
  }

  public async startNode(
    executionRunId: string,
    executionNodeId: string
  ): Promise<ExecutionRunWithNodes> {
    const run = await this.requireRun(executionRunId);
    const node = await this.requireNode(executionNodeId, executionRunId);
    await this.ensureNodeDependenciesSatisfied(run, node);
    await this.ensureRunRunning(run);
    if (node.status === "draft") {
      await this.deps.store.transitionNode(node.id, "planned");
      await this.deps.store.transitionNode(node.id, "running");
    } else if (node.status === "planned" || node.status === "awaiting" || node.status === "blocked") {
      await this.deps.store.transitionNode(node.id, "running");
    }
    return this.requireRunWithNodes(executionRunId);
  }

  private async ensureNodeDependenciesSatisfied(
    run: ExecutionRun,
    node: ExecutionRunNode
  ): Promise<void> {
    const nodes = await this.deps.store.listNodes(run.id);
    for (const dependencyRef of node.dependsOnNodeIds) {
      const dependency = findDependencyNode(nodes, dependencyRef);
      if (dependency === undefined) {
        throw new Error(
          `ExecutionRunService.startNode: dependency "${dependencyRef}" is missing for node "${node.id}".`
        );
      }
      if (dependency.status !== "succeeded") {
        throw new Error(
          `ExecutionRunService.startNode: dependency "${dependencyRef}" for node "${node.id}" is ${dependency.status}.`
        );
      }
    }

    if (node.waveIndex === null) {
      return;
    }
    const wave = run.topology.waves.find((entry) => entry.index === node.waveIndex);
    for (const dependencyWaveIndex of wave?.dependsOnWaveIndexes ?? []) {
      const dependencyNodes = nodes.filter((entry) =>
        isNodeInTopologyWave(entry, run.topology.waves, dependencyWaveIndex)
      );
      if (dependencyNodes.length === 0) {
        throw new Error(
          `ExecutionRunService.startNode: dependency wave ${dependencyWaveIndex} is empty for node "${node.id}".`
        );
      }
      const incomplete = dependencyNodes.find((entry) => entry.status !== "succeeded");
      if (incomplete !== undefined) {
        throw new Error(
          `ExecutionRunService.startNode: dependency wave ${dependencyWaveIndex} has node "${incomplete.id}" in ${incomplete.status}.`
        );
      }
    }
  }

  public async followUpNode(
    executionRunId: string,
    executionNodeId: string
  ): Promise<ExecutionRunWithNodes> {
    const node = await this.requireNode(executionNodeId, executionRunId);
    if (node.status !== "awaiting" && node.status !== "blocked") {
      throw new Error(
        `ExecutionRunService.followUpNode: node "${executionNodeId}" must be awaiting or blocked.`
      );
    }
    await this.ensureRunRunning(await this.requireRun(executionRunId));
    await this.deps.store.transitionNode(node.id, "running");
    return this.requireRunWithNodes(executionRunId);
  }

  public async completeNode(
    executionRunId: string,
    executionNodeId: string
  ): Promise<ExecutionRunWithNodes> {
    const node = await this.requireNode(executionNodeId, executionRunId);
    if (!isTerminalNode(node.status)) {
      await this.deps.store.transitionNode(node.id, "succeeded");
    }
    await this.reconcileRunStatus(executionRunId);
    return this.requireRunWithNodes(executionRunId);
  }

  public async recordNodeSessionStatus(
    executionRunId: string,
    executionNodeId: string,
    nextStatus: AgentSessionStatus
  ): Promise<ExecutionRunWithNodes> {
    await this.requireRun(executionRunId);
    const node = await this.requireNode(executionNodeId, executionRunId);
    const nextNodeStatus = agentSessionStatusToExecutionNodeStatus(nextStatus);
    if (node.status !== nextNodeStatus) {
      await this.deps.store.transitionNode(node.id, nextNodeStatus);
    }
    await this.reconcileRunStatus(executionRunId);
    return this.requireRunWithNodes(executionRunId);
  }

  public async abortNode(
    executionRunId: string,
    executionNodeId: string
  ): Promise<ExecutionRunWithNodes> {
    const node = await this.requireNode(executionNodeId, executionRunId);
    await this.abortNodeRecord(node);
    await this.reconcileRunStatus(executionRunId);
    return this.requireRunWithNodes(executionRunId);
  }

  public async abortRun(executionRunId: string): Promise<ExecutionRunWithNodes> {
    const run = await this.requireRun(executionRunId);
    const nodes = await this.deps.store.listNodes(run.id);
    for (const node of nodes) {
      await this.abortNodeRecord(node);
    }
    if (!isTerminalRun(run.status)) {
      await this.deps.store.transitionRun(
        run.id,
        run.status === "draft" ? "cancelled" : "aborted"
      );
    }
    return this.requireRunWithNodes(executionRunId);
  }

  private async ensureRunRunning(run: ExecutionRun): Promise<void> {
    if (run.status === "draft") {
      await this.deps.store.transitionRun(run.id, "running");
      return;
    }
    if (run.status === "awaiting" || run.status === "blocked") {
      await this.deps.store.transitionRun(run.id, "running");
      return;
    }
    if (run.status !== "running") {
      throw new Error(
        `ExecutionRunService.ensureRunRunning: run "${run.id}" is ${run.status}.`
      );
    }
  }

  private async abortNodeRecord(node: ExecutionRunNode): Promise<void> {
    if (isTerminalNode(node.status)) {
      return;
    }
    await this.deps.store.transitionNode(
      node.id,
      node.status === "draft" || node.status === "planned" ? "cancelled" : "aborted"
    );
  }

  private async reconcileRunStatus(executionRunId: string): Promise<void> {
    const run = await this.requireRun(executionRunId);
    if (isTerminalRun(run.status)) {
      return;
    }
    const nodes = await this.deps.store.listNodes(executionRunId);
    if (nodes.length === 0) {
      return;
    }
    if (nodes.every((node) => node.status === "succeeded")) {
      await this.deps.store.transitionRun(executionRunId, "succeeded");
      return;
    }
    if (nodes.some((node) => node.status === "failed")) {
      await this.deps.store.transitionRun(executionRunId, "failed");
      return;
    }
    if (nodes.every((node) => node.status === "aborted" || node.status === "cancelled")) {
      await this.deps.store.transitionRun(
        executionRunId,
        run.status === "draft" ? "cancelled" : "aborted"
      );
      return;
    }
    if (nodes.some((node) => node.status === "blocked")) {
      await this.transitionRunIfNeeded(run, "blocked");
      return;
    }
    if (
      nodes.every(
        (node) => node.status === "awaiting" || node.status === "succeeded"
      )
    ) {
      await this.transitionRunIfNeeded(run, "awaiting");
      return;
    }
    if (run.status === "awaiting" || run.status === "blocked") {
      await this.deps.store.transitionRun(executionRunId, "running");
    }
  }

  private async transitionRunIfNeeded(
    run: ExecutionRun,
    nextStatus: ExecutionRunStatus
  ): Promise<void> {
    if (run.status === nextStatus) {
      return;
    }
    await this.deps.store.transitionRun(run.id, nextStatus);
  }

  private async requireRun(id: string): Promise<ExecutionRun> {
    const run = await this.deps.store.getRun(id);
    if (run === null) {
      throw new Error(`ExecutionRunService: no run with id "${id}".`);
    }
    return run;
  }

  private async requireNode(id: string, executionRunId: string): Promise<ExecutionRunNode> {
    const node = await this.deps.store.getNode(id);
    if (node === null || node.executionRunId !== executionRunId) {
      throw new Error(
        `ExecutionRunService: no node "${id}" in run "${executionRunId}".`
      );
    }
    return node;
  }

  private async requireRunWithNodes(executionRunId: string): Promise<ExecutionRunWithNodes> {
    const result = await this.get(executionRunId);
    if (result === null) {
      throw new Error(`ExecutionRunService: no run with id "${executionRunId}".`);
    }
    return result;
  }
}

function isTerminalRun(status: ExecutionRunStatus): boolean {
  return (
    status === "succeeded" ||
    status === "failed" ||
    status === "aborted" ||
    status === "cancelled"
  );
}

function isTerminalNode(status: ExecutionNodeStatus): boolean {
  return (
    status === "succeeded" ||
    status === "failed" ||
    status === "aborted" ||
    status === "cancelled"
  );
}

function findDependencyNode(
  nodes: readonly ExecutionRunNode[],
  dependencyRef: string
): ExecutionRunNode | undefined {
  return nodes.find(
    (node) =>
      node.id === dependencyRef ||
      node.laneId === dependencyRef ||
      node.legacyMissionId === dependencyRef
  );
}

function isNodeInTopologyWave(
  node: ExecutionRunNode,
  waves: readonly ExecutionRun["topology"]["waves"][number][],
  waveIndex: number
): boolean {
  const wave = waves.find((entry) => entry.index === waveIndex);
  if (wave === undefined) {
    return false;
  }
  return (
    node.waveIndex === waveIndex ||
    wave.nodeIds.includes(node.id) ||
    (node.laneId !== null && wave.nodeIds.includes(node.laneId)) ||
    (node.legacyMissionId !== undefined && wave.nodeIds.includes(node.legacyMissionId))
  );
}

export function agentSessionStatusToExecutionNodeStatus(
  status: AgentSessionStatus
): ExecutionNodeStatus {
  if (status === "complete") {
    return "succeeded";
  }
  return status;
}

export function executionNodeStatusToAgentSessionStatus(
  status: ExecutionNodeStatus
): AgentSessionStatus {
  return status === "succeeded" ? "succeeded" : status;
}
