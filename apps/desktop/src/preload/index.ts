import { contextBridge, ipcRenderer } from "electron";

import { andromedaIpcChannels } from "@andromeda/shared/ipc/channels";
import type { AndromedaPreloadApi } from "@andromeda/shared/ipc/preloadApi";
import type { AppEnvironment } from "@andromeda/shared/platform/appEnvironment";

const andromedaApi: AndromedaPreloadApi = {
  getEnvironment: () =>
    ipcRenderer.invoke(andromedaIpcChannels.getAppEnvironment) as Promise<AppEnvironment>
};

contextBridge.exposeInMainWorld("andromeda", andromedaApi);
