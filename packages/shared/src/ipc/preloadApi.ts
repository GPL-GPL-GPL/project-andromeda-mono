import type { ExecutionRunPreloadApi } from "@andromeda/shared/ipc/executionRunChannels";
import type { AppEnvironment } from "@andromeda/shared/platform/appEnvironment";

export interface AndromedaPreloadApi {
  readonly executionRun: ExecutionRunPreloadApi;
  getEnvironment(): Promise<AppEnvironment>;
}
