import type {
  ProjectActivitySummary,
  ProjectExecutionActivity
} from "@andromeda/shared/domain/types";

export const executionActivityIpcChannels = {
  listProjectSummaries: "andromeda:executionActivity:listProjectSummaries",
  getProjectActivity: "andromeda:executionActivity:getProjectActivity"
} as const;

export type ExecutionActivityIpcChannel =
  (typeof executionActivityIpcChannels)[keyof typeof executionActivityIpcChannels];

export interface ExecutionActivityListProjectSummariesRequestPayload {
  readonly includeIdle?: boolean;
}

export interface ExecutionActivityGetProjectActivityRequestPayload {
  readonly projectId: string;
}

export interface ExecutionActivityListProjectSummariesResponsePayload {
  readonly summaries: readonly ProjectActivitySummary[];
}

export interface ExecutionActivityGetProjectActivityResponsePayload {
  readonly activity: ProjectExecutionActivity;
}

export type ExecutionActivityIpcSuccess<TChannel extends ExecutionActivityIpcChannel, TData> = {
  readonly ok: true;
  readonly channel: TChannel;
  readonly data: TData;
};

export type ExecutionActivityIpcFailure<TChannel extends ExecutionActivityIpcChannel> = {
  readonly ok: false;
  readonly channel: TChannel;
  readonly error: string;
};

export type ExecutionActivityIpcResponse =
  | ExecutionActivityIpcSuccess<
      typeof executionActivityIpcChannels.listProjectSummaries,
      ExecutionActivityListProjectSummariesResponsePayload
    >
  | ExecutionActivityIpcFailure<typeof executionActivityIpcChannels.listProjectSummaries>
  | ExecutionActivityIpcSuccess<
      typeof executionActivityIpcChannels.getProjectActivity,
      ExecutionActivityGetProjectActivityResponsePayload
    >
  | ExecutionActivityIpcFailure<typeof executionActivityIpcChannels.getProjectActivity>;

export interface ExecutionActivityPreloadApi {
  listProjectSummaries(
    payload?: ExecutionActivityListProjectSummariesRequestPayload
  ): Promise<
    | ExecutionActivityIpcSuccess<
        typeof executionActivityIpcChannels.listProjectSummaries,
        ExecutionActivityListProjectSummariesResponsePayload
      >
    | ExecutionActivityIpcFailure<typeof executionActivityIpcChannels.listProjectSummaries>
  >;
  getProjectActivity(
    payload: ExecutionActivityGetProjectActivityRequestPayload
  ): Promise<
    | ExecutionActivityIpcSuccess<
        typeof executionActivityIpcChannels.getProjectActivity,
        ExecutionActivityGetProjectActivityResponsePayload
      >
    | ExecutionActivityIpcFailure<typeof executionActivityIpcChannels.getProjectActivity>
  >;
}
