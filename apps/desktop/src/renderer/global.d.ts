import type { CatalogPreloadApi } from "@andromeda/shared/ipc/catalogChannels";
import type { FleetPreloadApi } from "@andromeda/shared/ipc/fleetChannels";
import type { MissionPreloadApi } from "@andromeda/shared/ipc/missionChannels";
import type { UsagePreloadApi } from "@andromeda/shared/ipc/usageChannels";
import type { AppEnvironment } from "@andromeda/shared/platform/appEnvironment";

declare global {
  interface Window {
    andromeda: {
      readonly catalog: CatalogPreloadApi;
      readonly mission: MissionPreloadApi;
      readonly usage: UsagePreloadApi;
      readonly fleet: FleetPreloadApi;
      readonly getEnvironment: () => Promise<AppEnvironment>;
    };
  }
}

export {};
