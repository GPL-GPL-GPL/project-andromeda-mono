import type {
  AndromedaEvent,
  ExecutionRun,
  ExecutionRunNode,
  TelemetryCorrelation
} from "@andromeda/shared/domain/types";

import type {
  AgentSessionAuditContext,
  AgentSessionService,
  AgentSessionStatus,
  AgentSessionStatusController,
  ConsumeAgentSessionResult
} from "../runtime/agentSessionService";

import {
  executionNodeStatusToAgentSessionStatus,
  type ExecutionRunService,
  type ExecutionRunWithNodes
} from "./executionRunService";

export interface ExecutionNodeSessionStartInput {
  readonly run: ExecutionRun;
  readonly node: ExecutionRunNode;
}

export interface ExecutionNodeSessionStartResult {
  readonly workerId: string;
  readonly stream: AsyncIterable<AndromedaEvent>;
}

export interface ExecutionNodeSessionFollowUpInput {
  readonly run: ExecutionRun;
  readonly node: ExecutionRunNode;
  readonly workerId: string;
  readonly prompt: string;
}

export interface ExecutionNodeSessionCompleteInput {
  readonly run: ExecutionRun;
  readonly node: ExecutionRunNode;
  readonly workerId: string;
}

export type ExecutionNodeSessionStopReason = "complete" | "abort";

export interface ExecutionNodeSessionStopInput extends ExecutionNodeSessionCompleteInput {
  readonly reason: ExecutionNodeSessionStopReason;
}

export interface ExecutionNodeSessionPort {
  start(input: ExecutionNodeSessionStartInput): Promise<ExecutionNodeSessionStartResult>;
  followUp(input: ExecutionNodeSessionFollowUpInput): Promise<void>;
  complete(input: ExecutionNodeSessionCompleteInput): Promise<void>;
  stop?(input: ExecutionNodeSessionStopInput): Promise<void>;
}

export interface ExecutionSessionAuditContextInput {
  readonly run: ExecutionRun;
  readonly node: ExecutionRunNode;
  readonly workerId: string;
}

export type ExecutionSessionAuditContextFactory = (
  input: ExecutionSessionAuditContextInput
) => AgentSessionAuditContext;

export type ExecutionSessionRunPort = Pick<
  ExecutionRunService,
  | "abortNode"
  | "abortRun"
  | "completeNode"
  | "followUpNode"
  | "get"
  | "recordNodeSessionStatus"
  | "startNode"
>;

export interface ExecutionSessionDriverDependencies {
  readonly runs: ExecutionSessionRunPort;
  readonly agentSessions: Pick<AgentSessionService, "consume">;
  readonly nodeSessions: ExecutionNodeSessionPort;
  readonly auditContext?: ExecutionSessionAuditContextFactory;
  readonly onSessionEvent?: ExecutionSessionEventObserver;
}

export interface ExecutionSessionEventObserverInput {
  readonly run: ExecutionRun;
  readonly node: ExecutionRunNode;
  readonly workerId: string;
  readonly event: AndromedaEvent;
}

export type ExecutionSessionEventObserver = (
  input: ExecutionSessionEventObserverInput
) => void | Promise<void>;

export interface StartExecutionNodeSessionCommand {
  readonly executionRunId: string;
  readonly executionNodeId: string;
}

export interface FollowUpExecutionNodeSessionCommand {
  readonly executionRunId: string;
  readonly executionNodeId: string;
  readonly prompt: string;
}

export interface CompleteExecutionNodeSessionCommand {
  readonly executionRunId: string;
  readonly executionNodeId: string;
}

export interface AbortExecutionNodeSessionCommand {
  readonly executionRunId: string;
  readonly executionNodeId: string;
}

export interface AbortExecutionRunSessionCommand {
  readonly executionRunId: string;
}

export interface InspectExecutionNodeSessionCommand {
  readonly executionRunId: string;
  readonly executionNodeId: string;
}

export interface ActiveExecutionNodeSessionSnapshot {
  readonly executionRunId: string;
  readonly executionNodeId: string;
  readonly workerId: string;
}

export interface StartedExecutionNodeSession {
  readonly state: ExecutionRunWithNodes;
  readonly node: ExecutionRunNode;
  readonly workerId: string;
  readonly streamResult: Promise<ConsumeAgentSessionResult>;
}

interface ActiveExecutionNodeSession {
  readonly executionRunId: string;
  readonly executionNodeId: string;
  readonly workerId: string;
  readonly streamResult: Promise<ConsumeAgentSessionResult>;
}

/**
 * Focused orchestration layer for execution nodes. It bridges durable
 * ExecutionRun records to runtime sessions without taking dependencies on
 * desktop IPC, mission stores, fleet stores, or concrete runtime adapters.
 */
export class ExecutionSessionDriver {
  private readonly activeSessions = new Map<string, ActiveExecutionNodeSession>();
  private readonly auditContext: ExecutionSessionAuditContextFactory;

  public constructor(private readonly deps: ExecutionSessionDriverDependencies) {
    this.auditContext = deps.auditContext ?? defaultAuditContext;
  }

  public inspectActiveSession(
    command: InspectExecutionNodeSessionCommand
  ): ActiveExecutionNodeSessionSnapshot | null {
    const active = this.activeSessions.get(
      sessionKey(command.executionRunId, command.executionNodeId)
    );
    return active === undefined ? null : activeSessionSnapshot(active);
  }

  public listActiveSessions(): readonly ActiveExecutionNodeSessionSnapshot[] {
    return Array.from(this.activeSessions.values(), activeSessionSnapshot);
  }

  public async startNode(
    command: StartExecutionNodeSessionCommand
  ): Promise<StartedExecutionNodeSession> {
    const key = sessionKey(command.executionRunId, command.executionNodeId);
    if (this.activeSessions.has(key)) {
      throw new Error(
        `ExecutionSessionDriver.startNode: node "${command.executionNodeId}" already has an active session.`
      );
    }

    const state = await this.deps.runs.startNode(
      command.executionRunId,
      command.executionNodeId
    );
    const node = requireNode(state, command.executionNodeId);

    let started: ExecutionNodeSessionStartResult;
    try {
      started = await this.deps.nodeSessions.start({ run: state.run, node });
    } catch (error) {
      await this.deps.runs.recordNodeSessionStatus(
        command.executionRunId,
        command.executionNodeId,
        "blocked"
      );
      throw error;
    }

    let active: ActiveExecutionNodeSession | undefined;
    const streamResult = this.consumeNodeSession(
      state.run,
      node,
      started.workerId,
      started.stream
    )
      .catch(async () => {
        await this.deps.runs.recordNodeSessionStatus(
          command.executionRunId,
          command.executionNodeId,
          "blocked"
        );
        return {
          finalStatus: "blocked",
          sawBlocker: true,
          sawTurnEnd: false,
          sawSessionClosed: false
        } satisfies ConsumeAgentSessionResult;
      })
      .finally(() => {
        if (active !== undefined) {
          this.deleteActiveSession(key, active);
        }
      });

    active = {
      executionRunId: command.executionRunId,
      executionNodeId: command.executionNodeId,
      workerId: started.workerId,
      streamResult
    };
    this.activeSessions.set(key, active);

    return {
      state,
      node,
      workerId: started.workerId,
      streamResult
    };
  }

  public async followUpNode(
    command: FollowUpExecutionNodeSessionCommand
  ): Promise<ExecutionRunWithNodes> {
    const prompt = command.prompt.trim();
    if (prompt.length === 0) {
      throw new Error("ExecutionSessionDriver.followUpNode: prompt cannot be empty.");
    }

    const active = this.requireActiveSession(
      command.executionRunId,
      command.executionNodeId,
      "followUpNode"
    );
    const state = await this.deps.runs.followUpNode(
      command.executionRunId,
      command.executionNodeId
    );
    const node = requireNode(state, command.executionNodeId);

    try {
      await this.deps.nodeSessions.followUp({
        run: state.run,
        node,
        workerId: active.workerId,
        prompt
      });
    } catch (error) {
      await this.deps.runs.recordNodeSessionStatus(
        command.executionRunId,
        command.executionNodeId,
        "blocked"
      );
      throw error;
    }

    return state;
  }

  public async completeNode(
    command: CompleteExecutionNodeSessionCommand
  ): Promise<ExecutionRunWithNodes> {
    const key = sessionKey(command.executionRunId, command.executionNodeId);
    const active = this.activeSessions.get(key);
    if (active !== undefined) {
      const state = await this.requireRunWithNode(
        command.executionRunId,
        command.executionNodeId
      );
      await this.stopNodeSession(state.state.run, state.node, active.workerId, "complete");
      this.deleteActiveSession(key, active);
    }
    return this.deps.runs.completeNode(
      command.executionRunId,
      command.executionNodeId
    );
  }

  public async abortNode(
    command: AbortExecutionNodeSessionCommand
  ): Promise<ExecutionRunWithNodes> {
    const key = sessionKey(command.executionRunId, command.executionNodeId);
    const active = this.activeSessions.get(key);
    if (active !== undefined) {
      const state = await this.requireRunWithNode(
        command.executionRunId,
        command.executionNodeId
      );
      await this.stopNodeSession(state.state.run, state.node, active.workerId, "abort");
      this.deleteActiveSession(key, active);
    }
    return this.deps.runs.abortNode(command.executionRunId, command.executionNodeId);
  }

  public async abortRun(
    command: AbortExecutionRunSessionCommand
  ): Promise<ExecutionRunWithNodes> {
    const state = await this.deps.runs.get(command.executionRunId);
    if (state === null) {
      throw new Error(`ExecutionSessionDriver: no run with id "${command.executionRunId}".`);
    }

    const activeEntries = Array.from(this.activeSessions.entries()).filter(
      ([, active]) => active.executionRunId === command.executionRunId
    );
    for (const [key, active] of activeEntries) {
      const node = requireNode(state, active.executionNodeId);
      await this.stopNodeSession(state.run, node, active.workerId, "abort");
      this.deleteActiveSession(key, active);
    }

    return this.deps.runs.abortRun(command.executionRunId);
  }

  private async consumeNodeSession(
    run: ExecutionRun,
    node: ExecutionRunNode,
    workerId: string,
    stream: AsyncIterable<AndromedaEvent>
  ): Promise<ConsumeAgentSessionResult> {
    return this.deps.agentSessions.consume({
      stream: this.observeNodeSessionStream(run, node, workerId, stream),
      status: this.createStatusController(run.id, node.id),
      stopOnSessionClosed: true,
      audit: this.auditContext({ run, node, workerId })
    });
  }

  private observeNodeSessionStream(
    run: ExecutionRun,
    node: ExecutionRunNode,
    workerId: string,
    stream: AsyncIterable<AndromedaEvent>
  ): AsyncIterable<AndromedaEvent> {
    const observer = this.deps.onSessionEvent;
    if (observer === undefined) {
      return stream;
    }
    return {
      [Symbol.asyncIterator]: async function* (): AsyncGenerator<AndromedaEvent> {
        for await (const event of stream) {
          try {
            await observer({ run, node, workerId, event });
          } catch (error) {
            console.error("ExecutionSessionDriver: session event observer failed", error);
          }
          yield event;
        }
      }
    };
  }

  private createStatusController(
    executionRunId: string,
    executionNodeId: string
  ): AgentSessionStatusController {
    return {
      getStatus: async () => {
        const state = await this.deps.runs.get(executionRunId);
        if (state === null) {
          return null;
        }
        const node = state.nodes.find((entry) => entry.id === executionNodeId);
        return node === undefined
          ? null
          : executionNodeStatusToAgentSessionStatus(node.status);
      },
      transition: async (nextStatus: AgentSessionStatus) => {
        const state = await this.deps.runs.recordNodeSessionStatus(
          executionRunId,
          executionNodeId,
          nextStatus
        );
        return executionNodeStatusToAgentSessionStatus(
          requireNode(state, executionNodeId).status
        );
      }
    };
  }

  private async stopNodeSession(
    run: ExecutionRun,
    node: ExecutionRunNode,
    workerId: string,
    reason: ExecutionNodeSessionStopReason
  ): Promise<void> {
    if (this.deps.nodeSessions.stop !== undefined) {
      await this.deps.nodeSessions.stop({ run, node, workerId, reason });
      return;
    }
    await this.deps.nodeSessions.complete({ run, node, workerId });
  }

  private deleteActiveSession(key: string, active: ActiveExecutionNodeSession): void {
    if (this.activeSessions.get(key) === active) {
      this.activeSessions.delete(key);
    }
  }

  private requireActiveSession(
    executionRunId: string,
    executionNodeId: string,
    operation: string
  ): ActiveExecutionNodeSession {
    const active = this.activeSessions.get(sessionKey(executionRunId, executionNodeId));
    if (active === undefined) {
      throw new Error(
        `ExecutionSessionDriver.${operation}: node "${executionNodeId}" has no active session.`
      );
    }
    return active;
  }

  private async requireRunWithNode(
    executionRunId: string,
    executionNodeId: string
  ): Promise<{ readonly state: ExecutionRunWithNodes; readonly node: ExecutionRunNode }> {
    const state = await this.deps.runs.get(executionRunId);
    if (state === null) {
      throw new Error(`ExecutionSessionDriver: no run with id "${executionRunId}".`);
    }
    return { state, node: requireNode(state, executionNodeId) };
  }
}

function requireNode(
  state: ExecutionRunWithNodes,
  executionNodeId: string
): ExecutionRunNode {
  const node = state.nodes.find((entry) => entry.id === executionNodeId);
  if (node === undefined) {
    throw new Error(
      `ExecutionSessionDriver: no node "${executionNodeId}" in run "${state.run.id}".`
    );
  }
  return node;
}

function activeSessionSnapshot(
  active: ActiveExecutionNodeSession
): ActiveExecutionNodeSessionSnapshot {
  return {
    executionRunId: active.executionRunId,
    executionNodeId: active.executionNodeId,
    workerId: active.workerId
  };
}

function defaultAuditContext(
  input: ExecutionSessionAuditContextInput
): AgentSessionAuditContext {
  return {
    missionId: input.node.legacyMissionId ?? null,
    workerId: input.workerId,
    projectId: input.node.targetStarId,
    correlation: buildExecutionSessionCorrelation(input.run, input.node)
  };
}

function buildExecutionSessionCorrelation(
  run: ExecutionRun,
  node: ExecutionRunNode
): TelemetryCorrelation {
  return {
    traceId: `execution:${run.id}:node:${node.id}`,
    executionRunId: run.id,
    executionNodeId: node.id,
    actionKind: "execution.node.stream",
    ...(run.legacyFleetRunId !== undefined ? { fleetRunId: run.legacyFleetRunId } : {}),
    ...(node.laneId !== null ? { laneId: node.laneId } : {}),
    ...(node.waveIndex !== null ? { waveIndex: node.waveIndex } : {})
  };
}

function sessionKey(executionRunId: string, executionNodeId: string): string {
  return `${executionRunId}:${executionNodeId}`;
}
