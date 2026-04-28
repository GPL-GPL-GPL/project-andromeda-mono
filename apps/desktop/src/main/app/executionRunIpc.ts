import { randomUUID } from "node:crypto";

import { BrowserWindow, ipcMain } from "electron";

import {
  buildFleetExecutionRunCommand,
  buildFleetExecutionRunCommandFromPlan,
  buildSingleExecutionRunCommand
} from "@andromeda/runtime";
import type {
  CreateExecutionRunCommand,
  ExecutionRunFilter,
  ExecutionRunService,
  ExecutionRunWithNodes,
  ExecutionSessionDriver,
  MissionAuditLog
} from "@andromeda/runtime";
import type {
  ExecutionRun,
  ExecutionRunNode,
  MissionAuditEntry
} from "@andromeda/shared/domain/types";
import {
  EXECUTION_RUN_EVENT_CHANNEL,
  executionRunIpcChannels,
  type ExecutionRunAbortRunRequestPayload,
  type ExecutionRunAbortRunResponsePayload,
  type ExecutionRunCreateFleetRunFromPlanRequestPayload,
  type ExecutionRunCreateFleetRunRequestPayload,
  type ExecutionRunCreateNodeRequestPayload,
  type ExecutionRunCreateRunRequestPayload,
  type ExecutionRunCreateSingleRunRequestPayload,
  type ExecutionRunEventPayload,
  type ExecutionRunFollowUpNodeRequestPayload,
  type ExecutionRunGetRunRequestPayload,
  type ExecutionRunInspectAuditRequestPayload,
  type ExecutionRunInspectAuditResponsePayload,
  type ExecutionRunIpcChannel,
  type ExecutionRunIpcFailure,
  type ExecutionRunIpcSuccess,
  type ExecutionRunListRunsRequestPayload,
  type ExecutionRunNodeCommandRequestPayload,
  type ExecutionRunNodeCommandResponsePayload
} from "@andromeda/shared/ipc/executionRunChannels";

export interface ExecutionRunIpcDependencies {
  readonly executionRunService: ExecutionRunService;
  readonly auditLog: MissionAuditLog;
  readonly executionSessionDriver?: ExecutionRunSessionDriver;
  readonly idFactory?: () => string;
  readonly now?: () => string;
}

type ExecutionRunSessionDriver = Pick<
  ExecutionSessionDriver,
  "abortNode" | "abortRun" | "completeNode" | "followUpNode" | "startNode"
>;

type ExecutionRunCreateChannel =
  | typeof executionRunIpcChannels.createRun
  | typeof executionRunIpcChannels.createSingleRun
  | typeof executionRunIpcChannels.createFleetRun
  | typeof executionRunIpcChannels.createFleetRunFromPlan;

interface AuditLegacyFilters {
  readonly legacyMissionIds: ReadonlySet<string>;
  readonly legacyFleetRunIds: ReadonlySet<string>;
}

/**
 * Main-process bridge for the enterprise Execution Command API. This is the
 * replacement surface for split mission/fleet IPC. Durable mutations remain
 * on ExecutionRunService; live node sessions can be delegated to an injected
 * ExecutionSessionDriver.
 */
export class ExecutionRunIpc {
  public constructor(private readonly deps: ExecutionRunIpcDependencies) {}

  public register(): void {
    ipcMain.handle(
      executionRunIpcChannels.createRun,
      async (_e, payload: ExecutionRunCreateRunRequestPayload) => this.handleCreateRun(payload)
    );
    ipcMain.handle(
      executionRunIpcChannels.createSingleRun,
      async (_e, payload: ExecutionRunCreateSingleRunRequestPayload) =>
        this.handleCreateSingleRun(payload)
    );
    ipcMain.handle(
      executionRunIpcChannels.createFleetRun,
      async (_e, payload: ExecutionRunCreateFleetRunRequestPayload) =>
        this.handleCreateFleetRun(payload)
    );
    ipcMain.handle(
      executionRunIpcChannels.createFleetRunFromPlan,
      async (_e, payload: ExecutionRunCreateFleetRunFromPlanRequestPayload) =>
        this.handleCreateFleetRunFromPlan(payload)
    );
    ipcMain.handle(
      executionRunIpcChannels.createNode,
      async (_e, payload: ExecutionRunCreateNodeRequestPayload) => this.handleCreateNode(payload)
    );
    ipcMain.handle(
      executionRunIpcChannels.getRun,
      async (_e, payload: ExecutionRunGetRunRequestPayload) => this.handleGetRun(payload)
    );
    ipcMain.handle(
      executionRunIpcChannels.listRuns,
      async (_e, payload?: ExecutionRunListRunsRequestPayload) => this.handleListRuns(payload)
    );
    ipcMain.handle(
      executionRunIpcChannels.startNode,
      async (_e, payload: ExecutionRunNodeCommandRequestPayload) =>
        this.handleStartNode(payload)
    );
    ipcMain.handle(
      executionRunIpcChannels.followUpNode,
      async (_e, payload: ExecutionRunFollowUpNodeRequestPayload) =>
        this.handleFollowUpNode(payload)
    );
    ipcMain.handle(
      executionRunIpcChannels.completeNode,
      async (_e, payload: ExecutionRunNodeCommandRequestPayload) =>
        this.handleCompleteNode(payload)
    );
    ipcMain.handle(
      executionRunIpcChannels.abortNode,
      async (_e, payload: ExecutionRunNodeCommandRequestPayload) =>
        this.handleAbortNode(payload)
    );
    ipcMain.handle(
      executionRunIpcChannels.abortRun,
      async (_e, payload: ExecutionRunAbortRunRequestPayload) => this.handleAbortRun(payload)
    );
    ipcMain.handle(
      executionRunIpcChannels.inspectAudit,
      async (_e, payload: ExecutionRunInspectAuditRequestPayload) =>
        this.handleInspectAudit(payload)
    );
  }

  private async handleCreateRun(
    payload: ExecutionRunCreateRunRequestPayload
  ): Promise<
    | ExecutionRunIpcSuccess<typeof executionRunIpcChannels.createRun, ExecutionRunWithNodes>
    | ExecutionRunIpcFailure<typeof executionRunIpcChannels.createRun>
  > {
    return this.createExecutionRun(executionRunIpcChannels.createRun, () => ({
      run: payload.input
    }));
  }

  private async handleCreateSingleRun(
    payload: ExecutionRunCreateSingleRunRequestPayload
  ): Promise<
    | ExecutionRunIpcSuccess<
        typeof executionRunIpcChannels.createSingleRun,
        ExecutionRunWithNodes
      >
    | ExecutionRunIpcFailure<typeof executionRunIpcChannels.createSingleRun>
  > {
    return this.createExecutionRun(
      executionRunIpcChannels.createSingleRun,
      () => buildSingleExecutionRunCommand(payload)
    );
  }

  private async handleCreateFleetRun(
    payload: ExecutionRunCreateFleetRunRequestPayload
  ): Promise<
    | ExecutionRunIpcSuccess<
        typeof executionRunIpcChannels.createFleetRun,
        ExecutionRunWithNodes
      >
    | ExecutionRunIpcFailure<typeof executionRunIpcChannels.createFleetRun>
  > {
    return this.createExecutionRun(
      executionRunIpcChannels.createFleetRun,
      () => buildFleetExecutionRunCommand(payload)
    );
  }

  private async handleCreateFleetRunFromPlan(
    payload: ExecutionRunCreateFleetRunFromPlanRequestPayload
  ): Promise<
    | ExecutionRunIpcSuccess<
        typeof executionRunIpcChannels.createFleetRunFromPlan,
        ExecutionRunWithNodes
      >
    | ExecutionRunIpcFailure<typeof executionRunIpcChannels.createFleetRunFromPlan>
  > {
    return this.createExecutionRun(
      executionRunIpcChannels.createFleetRunFromPlan,
      () => buildFleetExecutionRunCommandFromPlan(payload)
    );
  }

  private async handleCreateNode(
    payload: ExecutionRunCreateNodeRequestPayload
  ): Promise<
    | ExecutionRunIpcSuccess<
        typeof executionRunIpcChannels.createNode,
        ExecutionRunNodeCommandResponsePayload
      >
    | ExecutionRunIpcFailure<typeof executionRunIpcChannels.createNode>
  > {
    try {
      const before = await this.deps.executionRunService.get(payload.input.executionRunId);
      const result = await this.deps.executionRunService.createNode(payload.input);
      const node = result.nodes[result.nodes.length - 1];
      if (node === undefined) {
        throw new Error("executionRunIpc: createNode returned no node.");
      }
      this.broadcastStateChanges(before, result);
      return {
        ok: true,
        channel: executionRunIpcChannels.createNode,
        data: { run: result.run, node }
      };
    } catch (error) {
      return this.failure(executionRunIpcChannels.createNode, error);
    }
  }

  private async handleGetRun(
    payload: ExecutionRunGetRunRequestPayload
  ): Promise<
    | ExecutionRunIpcSuccess<typeof executionRunIpcChannels.getRun, ExecutionRunWithNodes | null>
    | ExecutionRunIpcFailure<typeof executionRunIpcChannels.getRun>
  > {
    try {
      return {
        ok: true,
        channel: executionRunIpcChannels.getRun,
        data: await this.deps.executionRunService.get(payload.executionRunId)
      };
    } catch (error) {
      return this.failure(executionRunIpcChannels.getRun, error);
    }
  }

  private async handleListRuns(
    payload: ExecutionRunListRunsRequestPayload = {}
  ): Promise<
    | ExecutionRunIpcSuccess<
        typeof executionRunIpcChannels.listRuns,
        { readonly runs: readonly ExecutionRunWithNodes["run"][] }
      >
    | ExecutionRunIpcFailure<typeof executionRunIpcChannels.listRuns>
  > {
    try {
      const filter: ExecutionRunFilter = {
        ...(payload.kind !== undefined ? { kind: payload.kind } : {}),
        ...(payload.status !== undefined ? { status: payload.status } : {}),
        ...(payload.legacyMissionId !== undefined
          ? { legacyMissionId: payload.legacyMissionId }
          : {}),
        ...(payload.legacyFleetRunId !== undefined
          ? { legacyFleetRunId: payload.legacyFleetRunId }
          : {})
      };
      return {
        ok: true,
        channel: executionRunIpcChannels.listRuns,
        data: { runs: await this.deps.executionRunService.list(filter) }
      };
    } catch (error) {
      return this.failure(executionRunIpcChannels.listRuns, error);
    }
  }

  private async handleStartNode(
    payload: ExecutionRunNodeCommandRequestPayload
  ): Promise<
    | ExecutionRunIpcSuccess<
        typeof executionRunIpcChannels.startNode,
        ExecutionRunNodeCommandResponsePayload
      >
    | ExecutionRunIpcFailure<typeof executionRunIpcChannels.startNode>
  > {
    const driver = this.deps.executionSessionDriver;
    if (driver !== undefined) {
      try {
        const before = await this.deps.executionRunService.get(payload.executionRunId);
        const started = await driver.startNode({
          executionRunId: payload.executionRunId,
          executionNodeId: payload.executionNodeId
        });
        this.broadcastStateChanges(before, started.state);
        return {
          ok: true,
          channel: executionRunIpcChannels.startNode,
          data: { run: started.state.run, node: started.node }
        };
      } catch (error) {
        return this.failure(executionRunIpcChannels.startNode, error);
      }
    }

    return this.nodeCommand(executionRunIpcChannels.startNode, payload, () =>
      this.deps.executionRunService.startNode(payload.executionRunId, payload.executionNodeId)
    );
  }

  private async handleFollowUpNode(
    payload: ExecutionRunFollowUpNodeRequestPayload
  ): Promise<
    | ExecutionRunIpcSuccess<
        typeof executionRunIpcChannels.followUpNode,
        ExecutionRunNodeCommandResponsePayload
      >
    | ExecutionRunIpcFailure<typeof executionRunIpcChannels.followUpNode>
  > {
    const driver = this.deps.executionSessionDriver;
    if (driver !== undefined) {
      return this.nodeCommand(executionRunIpcChannels.followUpNode, payload, () =>
        driver.followUpNode({
          executionRunId: payload.executionRunId,
          executionNodeId: payload.executionNodeId,
          prompt: payload.prompt
        })
      );
    }

    return this.nodeCommand(executionRunIpcChannels.followUpNode, payload, () =>
      this.deps.executionRunService.followUpNode(
        payload.executionRunId,
        payload.executionNodeId
      )
    );
  }

  private async handleCompleteNode(
    payload: ExecutionRunNodeCommandRequestPayload
  ): Promise<
    | ExecutionRunIpcSuccess<
        typeof executionRunIpcChannels.completeNode,
        ExecutionRunNodeCommandResponsePayload
      >
    | ExecutionRunIpcFailure<typeof executionRunIpcChannels.completeNode>
  > {
    const driver = this.deps.executionSessionDriver;
    if (driver !== undefined) {
      return this.nodeCommand(executionRunIpcChannels.completeNode, payload, () =>
        driver.completeNode({
          executionRunId: payload.executionRunId,
          executionNodeId: payload.executionNodeId
        })
      );
    }

    return this.nodeCommand(executionRunIpcChannels.completeNode, payload, () =>
      this.deps.executionRunService.completeNode(payload.executionRunId, payload.executionNodeId)
    );
  }

  private async handleAbortNode(
    payload: ExecutionRunNodeCommandRequestPayload
  ): Promise<
    | ExecutionRunIpcSuccess<
        typeof executionRunIpcChannels.abortNode,
        ExecutionRunNodeCommandResponsePayload
      >
    | ExecutionRunIpcFailure<typeof executionRunIpcChannels.abortNode>
  > {
    const driver = this.deps.executionSessionDriver;
    if (driver !== undefined) {
      return this.nodeCommand(executionRunIpcChannels.abortNode, payload, () =>
        driver.abortNode({
          executionRunId: payload.executionRunId,
          executionNodeId: payload.executionNodeId
        })
      );
    }

    return this.nodeCommand(executionRunIpcChannels.abortNode, payload, () =>
      this.deps.executionRunService.abortNode(payload.executionRunId, payload.executionNodeId)
    );
  }

  private async handleAbortRun(
    payload: ExecutionRunAbortRunRequestPayload
  ): Promise<
    | ExecutionRunIpcSuccess<
        typeof executionRunIpcChannels.abortRun,
        ExecutionRunAbortRunResponsePayload
      >
    | ExecutionRunIpcFailure<typeof executionRunIpcChannels.abortRun>
  > {
    try {
      const before = await this.deps.executionRunService.get(payload.executionRunId);
      const driver = this.deps.executionSessionDriver;
      const result =
        driver === undefined
          ? await this.deps.executionRunService.abortRun(payload.executionRunId)
          : await driver.abortRun({ executionRunId: payload.executionRunId });
      const beforeActiveIds = new Set(
        (before?.nodes ?? [])
          .filter((node) => node.status !== "aborted" && node.status !== "cancelled")
          .map((node) => node.id)
      );
      const response = {
        ok: true,
        channel: executionRunIpcChannels.abortRun,
        data: {
          run: result.run,
          abortedNodeIds: result.nodes
            .filter((node) => beforeActiveIds.has(node.id))
            .filter((node) => node.status === "aborted" || node.status === "cancelled")
            .map((node) => node.id)
        }
      } satisfies ExecutionRunIpcSuccess<
        typeof executionRunIpcChannels.abortRun,
        ExecutionRunAbortRunResponsePayload
      >;
      this.broadcastStateChanges(before, result);
      await this.recordExecutionAudit(result.run, "executionRun.aborted", {
        executionRunId: result.run.id,
        abortedNodeIds: response.data.abortedNodeIds
      });
      return response;
    } catch (error) {
      return this.failure(executionRunIpcChannels.abortRun, error);
    }
  }

  private async handleInspectAudit(
    payload: ExecutionRunInspectAuditRequestPayload
  ): Promise<
    | ExecutionRunIpcSuccess<
        typeof executionRunIpcChannels.inspectAudit,
        ExecutionRunInspectAuditResponsePayload
      >
    | ExecutionRunIpcFailure<typeof executionRunIpcChannels.inspectAudit>
  > {
    try {
      const legacyFilters = await this.resolveAuditLegacyFilters(payload);
      const entries: MissionAuditEntry[] = [];
      for await (const entry of this.deps.auditLog.query({
        ...(payload.sinceIso !== undefined ? { since: payload.sinceIso } : {})
      })) {
        if (!this.matchesInspectAuditFilter(entry, payload, legacyFilters)) continue;
        entries.push(entry);
        if (payload.limit !== undefined && entries.length >= payload.limit) {
          break;
        }
      }
      return {
        ok: true,
        channel: executionRunIpcChannels.inspectAudit,
        data: { entries }
      };
    } catch (error) {
      return this.failure(executionRunIpcChannels.inspectAudit, error);
    }
  }

  private async nodeCommand<TChannel extends ExecutionRunIpcChannel>(
    channel: TChannel,
    payload: ExecutionRunNodeCommandRequestPayload,
    fn: () => Promise<ExecutionRunWithNodes>
  ): Promise<
    | ExecutionRunIpcSuccess<TChannel, ExecutionRunNodeCommandResponsePayload>
    | ExecutionRunIpcFailure<TChannel>
  > {
    try {
      const before = await this.deps.executionRunService.get(payload.executionRunId);
      const result = await fn();
      const node = result.nodes.find((entry) => entry.id === payload.executionNodeId);
      if (node === undefined) {
        throw new Error(`executionRunIpc: node "${payload.executionNodeId}" missing after command.`);
      }
      this.broadcastStateChanges(before, result);
      if (channel === executionRunIpcChannels.abortNode) {
        await this.recordExecutionAudit(result.run, "executionRun.node.aborted", {
          executionRunId: result.run.id,
          executionNodeId: node.id,
          nodeStatus: node.status
        }, node);
      }
      return {
        ok: true,
        channel,
        data: { run: result.run, node }
      };
    } catch (error) {
      return this.failure(channel, error);
    }
  }

  private async createExecutionRun<TChannel extends ExecutionRunCreateChannel>(
    channel: TChannel,
    buildCommand: () => CreateExecutionRunCommand
  ): Promise<
    | ExecutionRunIpcSuccess<TChannel, ExecutionRunWithNodes>
    | ExecutionRunIpcFailure<TChannel>
  > {
    try {
      const result = await this.deps.executionRunService.create(buildCommand());
      this.broadcastStateChanges(null, result);
      await this.recordExecutionAudit(result.run, "executionRun.created", {
        executionRunId: result.run.id,
        executionRunKind: result.run.kind,
        title: result.run.title,
        nodeIds: result.nodes.map((node) => node.id)
      });
      return {
        ok: true,
        channel,
        data: result
      };
    } catch (error) {
      return this.failure(channel, error);
    }
  }

  private async recordExecutionAudit(
    run: ExecutionRun,
    actionKind: string,
    payload: Record<string, unknown>,
    node?: ExecutionRunNode
  ): Promise<void> {
    const idFactory = this.deps.idFactory ?? defaultIdFactory;
    const now = this.deps.now ?? defaultNow;
    const entry: MissionAuditEntry = {
      id: idFactory(),
      kind: "telemetry",
      occurredAt: now(),
      projectId: resolveAuditProjectId(run),
      missionId: node?.legacyMissionId ?? run.legacyMissionId ?? null,
      workerId: null,
      correlation: {
        traceId: idFactory(),
        executionRunId: run.id,
        ...(node !== undefined ? { executionNodeId: node.id } : {}),
        ...(run.legacyFleetRunId !== undefined ? { fleetRunId: run.legacyFleetRunId } : {}),
        ...(node?.laneId !== null && node?.laneId !== undefined ? { laneId: node.laneId } : {}),
        ...(node?.waveIndex !== null && node?.waveIndex !== undefined
          ? { waveIndex: node.waveIndex }
          : {}),
        actionKind
      },
      payload,
      actor: { kind: "system", id: null },
      actionKind
    };
    try {
      await this.deps.auditLog.append(entry);
    } catch (error) {
      console.error("executionRunIpc: audit append failed", error);
    }
  }

  private async resolveAuditLegacyFilters(
    payload: ExecutionRunInspectAuditRequestPayload
  ): Promise<AuditLegacyFilters> {
    const legacyMissionIds = new Set<string>();
    const legacyFleetRunIds = new Set<string>();
    if (payload.legacyMissionId !== undefined) legacyMissionIds.add(payload.legacyMissionId);
    if (payload.legacyFleetRunId !== undefined) legacyFleetRunIds.add(payload.legacyFleetRunId);

    const state = await this.deps.executionRunService.get(payload.executionRunId);
    if (state === null) {
      return { legacyMissionIds, legacyFleetRunIds };
    }

    if (payload.executionNodeId === undefined) {
      if (state.run.legacyMissionId !== undefined) {
        legacyMissionIds.add(state.run.legacyMissionId);
      }
      if (state.run.legacyFleetRunId !== undefined) {
        legacyFleetRunIds.add(state.run.legacyFleetRunId);
      }
      for (const node of state.nodes) {
        if (node.legacyMissionId !== undefined) legacyMissionIds.add(node.legacyMissionId);
      }
      return { legacyMissionIds, legacyFleetRunIds };
    }

    const node = state.nodes.find((entry) => entry.id === payload.executionNodeId);
    if (node?.legacyMissionId !== undefined) {
      legacyMissionIds.add(node.legacyMissionId);
    }
    return { legacyMissionIds, legacyFleetRunIds };
  }

  private matchesInspectAuditFilter(
    entry: MissionAuditEntry,
    payload: ExecutionRunInspectAuditRequestPayload,
    legacyFilters: AuditLegacyFilters
  ): boolean {
    const matchesExecutionRun = entry.correlation?.executionRunId === payload.executionRunId;
    const matchesLegacyMission =
      entry.missionId !== null && legacyFilters.legacyMissionIds.has(entry.missionId);
    const matchesLegacyFleet =
      entry.correlation?.fleetRunId !== undefined &&
      legacyFilters.legacyFleetRunIds.has(entry.correlation.fleetRunId);

    if (!matchesExecutionRun && !matchesLegacyMission && !matchesLegacyFleet) {
      return false;
    }

    if (payload.executionNodeId === undefined) {
      return true;
    }

    if (entry.correlation?.executionNodeId === payload.executionNodeId) {
      return true;
    }

    return matchesLegacyMission;
  }

  private failure<TChannel extends ExecutionRunIpcChannel>(
    channel: TChannel,
    error: unknown
  ): ExecutionRunIpcFailure<TChannel> {
    return {
      ok: false,
      channel,
      error: error instanceof Error ? error.message : String(error)
    };
  }

  private broadcastStateChanges(
    before: ExecutionRunWithNodes | null,
    after: ExecutionRunWithNodes
  ): void {
    if (before === null || this.didRunChange(before.run, after.run)) {
      this.broadcastEvent({
        type: "run.changed",
        executionRunId: after.run.id,
        run: after.run,
        ...(before !== null ? { previousStatus: before.run.status } : {})
      });
    }

    const beforeNodes = new Map((before?.nodes ?? []).map((node) => [node.id, node]));
    for (const node of after.nodes) {
      const previous = beforeNodes.get(node.id);
      if (previous !== undefined && !this.didNodeChange(previous, node)) {
        continue;
      }
      this.broadcastEvent({
        type: "node.changed",
        executionRunId: after.run.id,
        executionNodeId: node.id,
        run: after.run,
        node,
        ...(previous !== undefined ? { previousStatus: previous.status } : {})
      });
    }
  }

  private didRunChange(before: ExecutionRun, after: ExecutionRun): boolean {
    return (
      before.status !== after.status ||
      before.updatedAt !== after.updatedAt ||
      before.finishedAt !== after.finishedAt
    );
  }

  private didNodeChange(before: ExecutionRunNode, after: ExecutionRunNode): boolean {
    return (
      before.status !== after.status ||
      before.updatedAt !== after.updatedAt ||
      before.finishedAt !== after.finishedAt ||
      before.worktreePath !== after.worktreePath
    );
  }

  private broadcastEvent(payload: ExecutionRunEventPayload): void {
    try {
      for (const window of BrowserWindow.getAllWindows()) {
        window.webContents.send(EXECUTION_RUN_EVENT_CHANNEL, payload);
      }
    } catch (error) {
      console.error("executionRunIpc: event broadcast failed", error);
    }
  }
}

function defaultIdFactory(): string {
  return randomUUID();
}

function defaultNow(): string {
  return new Date().toISOString();
}

function resolveAuditProjectId(run: ExecutionRun): string | null {
  return run.target.kind === "project" ? run.target.starId : null;
}
