import { ipcMain } from "electron";

import {
  buildProjectActivitySummaries,
  buildProjectExecutionActivity,
  type ExecutionSessionDriver,
  type ExecutionRunService,
  type ExecutionRunWithNodes
} from "@andromeda/runtime";
import {
  executionActivityIpcChannels,
  type ExecutionActivityGetProjectActivityRequestPayload,
  type ExecutionActivityGetProjectActivityResponsePayload,
  type ExecutionActivityIpcChannel,
  type ExecutionActivityIpcFailure,
  type ExecutionActivityIpcSuccess,
  type ExecutionActivityListProjectSummariesRequestPayload,
  type ExecutionActivityListProjectSummariesResponsePayload
} from "@andromeda/shared/ipc/executionActivityChannels";

export interface ExecutionActivityIpcDependencies {
  readonly executionRunService: ExecutionRunService;
  readonly executionSessionDriver?: Pick<ExecutionSessionDriver, "listActiveSessions">;
}

export class ExecutionActivityIpc {
  public constructor(private readonly deps: ExecutionActivityIpcDependencies) {}

  public register(): void {
    ipcMain.handle(
      executionActivityIpcChannels.listProjectSummaries,
      async (_event, payload?: ExecutionActivityListProjectSummariesRequestPayload) =>
        this.handleListProjectSummaries(payload)
    );
    ipcMain.handle(
      executionActivityIpcChannels.getProjectActivity,
      async (_event, payload: ExecutionActivityGetProjectActivityRequestPayload) =>
        this.handleGetProjectActivity(payload)
    );
  }

  private async handleListProjectSummaries(
    payload: ExecutionActivityListProjectSummariesRequestPayload = {}
  ): Promise<
    | ExecutionActivityIpcSuccess<
        typeof executionActivityIpcChannels.listProjectSummaries,
        ExecutionActivityListProjectSummariesResponsePayload
      >
    | ExecutionActivityIpcFailure<typeof executionActivityIpcChannels.listProjectSummaries>
  > {
    try {
      const states = await this.loadStates();
      return {
        ok: true,
        channel: executionActivityIpcChannels.listProjectSummaries,
        data: {
          summaries: buildProjectActivitySummaries(states, {
            ...(payload.includeIdle !== undefined ? { includeIdle: payload.includeIdle } : {})
          })
        }
      };
    } catch (error) {
      return this.failure(executionActivityIpcChannels.listProjectSummaries, error);
    }
  }

  private async handleGetProjectActivity(
    payload: ExecutionActivityGetProjectActivityRequestPayload
  ): Promise<
    | ExecutionActivityIpcSuccess<
        typeof executionActivityIpcChannels.getProjectActivity,
        ExecutionActivityGetProjectActivityResponsePayload
      >
    | ExecutionActivityIpcFailure<typeof executionActivityIpcChannels.getProjectActivity>
  > {
    try {
      const projectId = payload.projectId.trim();
      if (projectId.length === 0) {
        throw new Error("executionActivity:getProjectActivity failed: projectId cannot be empty.");
      }
      const states = await this.loadStates();
      return {
        ok: true,
        channel: executionActivityIpcChannels.getProjectActivity,
        data: {
          activity: buildProjectExecutionActivity(states, projectId, {
            liveSessionNodeIds: this.liveSessionNodeIds()
          })
        }
      };
    } catch (error) {
      return this.failure(executionActivityIpcChannels.getProjectActivity, error);
    }
  }

  private async loadStates(): Promise<readonly ExecutionRunWithNodes[]> {
    const runs = await this.deps.executionRunService.list({});
    const states = await Promise.all(runs.map((run) => this.deps.executionRunService.get(run.id)));
    return states.filter((state): state is ExecutionRunWithNodes => state !== null);
  }

  private liveSessionNodeIds(): readonly string[] {
    return (
      this.deps.executionSessionDriver
        ?.listActiveSessions()
        .map((session) => session.executionNodeId) ?? []
    );
  }

  private failure<TChannel extends ExecutionActivityIpcChannel>(
    channel: TChannel,
    error: unknown
  ): ExecutionActivityIpcFailure<TChannel> {
    return {
      ok: false,
      channel,
      error: error instanceof Error ? error.message : String(error)
    };
  }
}
