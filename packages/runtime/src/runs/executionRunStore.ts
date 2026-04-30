import { randomUUID } from "node:crypto";

import { DEFAULT_MODEL_SELECTION } from "@andromeda/shared/domain/types";
import type {
  ExecutionNodeStatus,
  ExecutionRun,
  ExecutionRunCreateInput,
  ExecutionRunKind,
  ExecutionRunNode,
  ExecutionRunNodeCreateInput,
  ExecutionRunStatus
} from "@andromeda/shared/domain/types";

export const validExecutionRunTransitions = {
  draft: ["running", "cancelled"],
  running: ["awaiting", "blocked", "succeeded", "failed", "aborted", "cancelled"],
  awaiting: ["running", "succeeded", "failed", "aborted", "cancelled"],
  blocked: ["running", "failed", "aborted", "cancelled"],
  succeeded: [],
  failed: [],
  aborted: [],
  cancelled: []
} as const satisfies Readonly<Record<ExecutionRunStatus, readonly ExecutionRunStatus[]>>;

export const validExecutionNodeTransitions = {
  draft: ["planned", "cancelled"],
  planned: ["running", "blocked", "cancelled"],
  running: ["awaiting", "reviewing", "blocked", "succeeded", "failed", "aborted", "cancelled"],
  awaiting: ["running", "succeeded", "failed", "aborted", "cancelled"],
  reviewing: ["running", "succeeded", "failed", "blocked", "aborted", "cancelled"],
  blocked: ["running", "failed", "aborted", "cancelled"],
  succeeded: [],
  failed: [],
  aborted: [],
  cancelled: []
} as const satisfies Readonly<Record<ExecutionNodeStatus, readonly ExecutionNodeStatus[]>>;

export interface ExecutionRunFilter {
  readonly kind?: ExecutionRunKind;
  readonly status?: ExecutionRunStatus;
  readonly legacyMissionId?: string;
  readonly legacyFleetRunId?: string;
}

export type ExecutionRunTransitionListener = (
  run: ExecutionRun,
  previousStatus: ExecutionRunStatus
) => void;

export type ExecutionNodeTransitionListener = (
  node: ExecutionRunNode,
  previousStatus: ExecutionNodeStatus
) => void;

export interface ExecutionRunStore {
  createRun(input: ExecutionRunCreateInput): Promise<ExecutionRun>;
  getRun(id: string): Promise<ExecutionRun | null>;
  listRuns(filter?: ExecutionRunFilter): Promise<readonly ExecutionRun[]>;
  transitionRun(id: string, nextStatus: ExecutionRunStatus): Promise<ExecutionRun>;
  createNode(input: ExecutionRunNodeCreateInput): Promise<ExecutionRunNode>;
  getNode(id: string): Promise<ExecutionRunNode | null>;
  listNodes(executionRunId: string): Promise<readonly ExecutionRunNode[]>;
  transitionNode(id: string, nextStatus: ExecutionNodeStatus): Promise<ExecutionRunNode>;
  setNodeWorktreePath(id: string, worktreePath: string | null): Promise<ExecutionRunNode>;
  onRunTransition(listener: ExecutionRunTransitionListener): () => void;
  onNodeTransition(listener: ExecutionNodeTransitionListener): () => void;
}

export function isValidExecutionRunTransition(
  from: ExecutionRunStatus,
  to: ExecutionRunStatus
): boolean {
  return (validExecutionRunTransitions[from] as readonly ExecutionRunStatus[]).includes(to);
}

export function isValidExecutionNodeTransition(
  from: ExecutionNodeStatus,
  to: ExecutionNodeStatus
): boolean {
  return (validExecutionNodeTransitions[from] as readonly ExecutionNodeStatus[]).includes(to);
}

function isTerminalRunStatus(status: ExecutionRunStatus): boolean {
  return (
    status === "succeeded" ||
    status === "failed" ||
    status === "aborted" ||
    status === "cancelled"
  );
}

function isTerminalNodeStatus(status: ExecutionNodeStatus): boolean {
  return (
    status === "succeeded" ||
    status === "failed" ||
    status === "aborted" ||
    status === "cancelled"
  );
}

export class InMemoryExecutionRunStore implements ExecutionRunStore {
  private readonly runs = new Map<string, ExecutionRun>();
  private readonly nodes = new Map<string, ExecutionRunNode>();
  private readonly runListeners = new Set<ExecutionRunTransitionListener>();
  private readonly nodeListeners = new Set<ExecutionNodeTransitionListener>();

  public async createRun(input: ExecutionRunCreateInput): Promise<ExecutionRun> {
    const nowIso = new Date().toISOString();
    const run: ExecutionRun = {
      id: randomUUID(),
      kind: input.kind,
      status: "draft",
      title: input.title,
      target: input.target,
      topology: input.topology,
      ...(input.legacyMissionId !== undefined ? { legacyMissionId: input.legacyMissionId } : {}),
      ...(input.legacyFleetRunId !== undefined
        ? { legacyFleetRunId: input.legacyFleetRunId }
        : {}),
      createdAt: nowIso,
      updatedAt: nowIso
    };
    this.runs.set(run.id, run);
    return run;
  }

  public async getRun(id: string): Promise<ExecutionRun | null> {
    return this.runs.get(id) ?? null;
  }

  public async listRuns(filter: ExecutionRunFilter = {}): Promise<readonly ExecutionRun[]> {
    return Array.from(this.runs.values()).filter((run) => {
      if (filter.kind !== undefined && run.kind !== filter.kind) return false;
      if (filter.status !== undefined && run.status !== filter.status) return false;
      if (
        filter.legacyMissionId !== undefined &&
        run.legacyMissionId !== filter.legacyMissionId
      ) {
        return false;
      }
      if (
        filter.legacyFleetRunId !== undefined &&
        run.legacyFleetRunId !== filter.legacyFleetRunId
      ) {
        return false;
      }
      return true;
    });
  }

  public async transitionRun(
    id: string,
    nextStatus: ExecutionRunStatus
  ): Promise<ExecutionRun> {
    const existing = this.runs.get(id);
    if (existing === undefined) {
      throw new Error(`ExecutionRunStore.transitionRun: no run with id "${id}".`);
    }
    if (existing.status === nextStatus) {
      return existing;
    }
    if (!isValidExecutionRunTransition(existing.status, nextStatus)) {
      throw new Error(
        `ExecutionRunStore.transitionRun: illegal transition "${existing.status}" -> "${nextStatus}" for run "${id}".`
      );
    }
    const finishedAt = isTerminalRunStatus(nextStatus) ? new Date().toISOString() : undefined;
    const updated: ExecutionRun = {
      ...existing,
      status: nextStatus,
      updatedAt: new Date().toISOString(),
      ...(finishedAt !== undefined ? { finishedAt } : {})
    };
    this.runs.set(id, updated);
    this.emitRunTransition(updated, existing.status);
    return updated;
  }

  public async createNode(input: ExecutionRunNodeCreateInput): Promise<ExecutionRunNode> {
    if (!this.runs.has(input.executionRunId)) {
      throw new Error(
        `ExecutionRunStore.createNode: no run with id "${input.executionRunId}".`
      );
    }
    const nowIso = new Date().toISOString();
    const node: ExecutionRunNode = {
      id: randomUUID(),
      executionRunId: input.executionRunId,
      kind: input.kind,
      status: "draft",
      targetStarId: input.targetStarId,
      prompt: input.prompt,
      runtime: input.runtime,
      role: input.role,
      modelSelection: input.modelSelection ?? DEFAULT_MODEL_SELECTION,
      sandboxMode: input.sandboxMode,
      worktreePath: input.worktreePath,
      waveIndex: input.waveIndex,
      laneId: input.laneId,
      dependsOnNodeIds: input.dependsOnNodeIds,
      ...(input.legacyMissionId !== undefined ? { legacyMissionId: input.legacyMissionId } : {}),
      createdAt: nowIso,
      updatedAt: nowIso
    };
    this.nodes.set(node.id, node);
    return node;
  }

  public async getNode(id: string): Promise<ExecutionRunNode | null> {
    return this.nodes.get(id) ?? null;
  }

  public async listNodes(executionRunId: string): Promise<readonly ExecutionRunNode[]> {
    return Array.from(this.nodes.values()).filter(
      (node) => node.executionRunId === executionRunId
    );
  }

  public async transitionNode(
    id: string,
    nextStatus: ExecutionNodeStatus
  ): Promise<ExecutionRunNode> {
    const existing = this.nodes.get(id);
    if (existing === undefined) {
      throw new Error(`ExecutionRunStore.transitionNode: no node with id "${id}".`);
    }
    if (existing.status === nextStatus) {
      return existing;
    }
    if (!isValidExecutionNodeTransition(existing.status, nextStatus)) {
      throw new Error(
        `ExecutionRunStore.transitionNode: illegal transition "${existing.status}" -> "${nextStatus}" for node "${id}".`
      );
    }
    const finishedAt = isTerminalNodeStatus(nextStatus) ? new Date().toISOString() : undefined;
    const updated: ExecutionRunNode = {
      ...existing,
      status: nextStatus,
      updatedAt: new Date().toISOString(),
      ...(finishedAt !== undefined ? { finishedAt } : {})
    };
    this.nodes.set(id, updated);
    this.emitNodeTransition(updated, existing.status);
    return updated;
  }

  public async setNodeWorktreePath(
    id: string,
    worktreePath: string | null
  ): Promise<ExecutionRunNode> {
    const existing = this.nodes.get(id);
    if (existing === undefined) {
      throw new Error(`ExecutionRunStore.setNodeWorktreePath: no node with id "${id}".`);
    }
    if (existing.worktreePath === worktreePath) {
      return existing;
    }
    const updated: ExecutionRunNode = {
      ...existing,
      worktreePath,
      updatedAt: new Date().toISOString()
    };
    this.nodes.set(id, updated);
    return updated;
  }

  public onRunTransition(listener: ExecutionRunTransitionListener): () => void {
    this.runListeners.add(listener);
    return () => {
      this.runListeners.delete(listener);
    };
  }

  public onNodeTransition(listener: ExecutionNodeTransitionListener): () => void {
    this.nodeListeners.add(listener);
    return () => {
      this.nodeListeners.delete(listener);
    };
  }

  private emitRunTransition(
    run: ExecutionRun,
    previousStatus: ExecutionRunStatus
  ): void {
    for (const listener of this.runListeners) {
      try {
        listener(run, previousStatus);
      } catch (error) {
        console.error("ExecutionRunStore.transitionRun: listener threw", error);
      }
    }
  }

  private emitNodeTransition(
    node: ExecutionRunNode,
    previousStatus: ExecutionNodeStatus
  ): void {
    for (const listener of this.nodeListeners) {
      try {
        listener(node, previousStatus);
      } catch (error) {
        console.error("ExecutionRunStore.transitionNode: listener threw", error);
      }
    }
  }
}
