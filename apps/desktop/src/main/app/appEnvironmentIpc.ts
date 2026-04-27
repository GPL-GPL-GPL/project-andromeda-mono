import { ipcMain, type App } from "electron";

import { andromedaIpcChannels } from "@andromeda/shared/ipc/channels";
import type { AppEnvironment } from "@andromeda/shared/platform/appEnvironment";

import type { LocalAppDataPathResolver } from "../platform/localAppDataPathResolver";

export class AppEnvironmentIpc {
  public constructor(
    private readonly app: App,
    private readonly appDataPathResolver: LocalAppDataPathResolver
  ) {}

  public register(): void {
    ipcMain.handle(andromedaIpcChannels.getAppEnvironment, () => this.createSnapshot());
  }

  private createSnapshot(): AppEnvironment {
    return {
      appName: this.app.getName(),
      appVersion: this.app.getVersion(),
      platform: process.platform,
      appDataRootPath: this.appDataPathResolver.rootPath,
      realmPaths: this.appDataPathResolver.resolveAllRealmPaths(),
      runtimeVersions: this.readRuntimeVersions()
    };
  }

  private readRuntimeVersions(): Readonly<Record<string, string>> {
    const runtimeVersions: Record<string, string> = {};

    for (const [runtimeName, runtimeVersion] of Object.entries(process.versions)) {
      if (typeof runtimeVersion === "string") {
        runtimeVersions[runtimeName] = runtimeVersion;
      }
    }

    return runtimeVersions;
  }
}
