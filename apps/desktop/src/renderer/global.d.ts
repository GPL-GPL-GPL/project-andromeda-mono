import type { CatalogPreloadApi } from "@andromeda/shared/ipc/catalogChannels";
import type { ExecutionActivityPreloadApi } from "@andromeda/shared/ipc/executionActivityChannels";
import type { ExecutionRunPreloadApi } from "@andromeda/shared/ipc/executionRunChannels";
import type { UsagePreloadApi } from "@andromeda/shared/ipc/usageChannels";
import type { AppEnvironment } from "@andromeda/shared/platform/appEnvironment";

declare global {
  interface Window {
    andromeda: {
      readonly catalog: CatalogPreloadApi;
      readonly executionActivity: ExecutionActivityPreloadApi;
      readonly executionRun: ExecutionRunPreloadApi;
      readonly usage: UsagePreloadApi;
      readonly getEnvironment: () => Promise<AppEnvironment>;
    };
  }
}

export {};
