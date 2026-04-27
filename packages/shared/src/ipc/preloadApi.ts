import type { AppEnvironment } from "@andromeda/shared/platform/appEnvironment";

export interface AndromedaPreloadApi {
  getEnvironment(): Promise<AppEnvironment>;
}
