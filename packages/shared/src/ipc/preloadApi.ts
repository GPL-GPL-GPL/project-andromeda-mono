import type { ExecutionActivityPreloadApi } from "@andromeda/shared/ipc/executionActivityChannels";
import type { ExecutionRunPreloadApi } from "@andromeda/shared/ipc/executionRunChannels";
import type { AppEnvironment } from "@andromeda/shared/platform/appEnvironment";

export interface AndromedaPreloadApi {
  readonly executionActivity: ExecutionActivityPreloadApi;
  readonly executionRun: ExecutionRunPreloadApi;
  getEnvironment(): Promise<AppEnvironment>;
}
