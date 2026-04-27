import type { FilesystemRealm } from "@andromeda/shared/domain/types";

export interface AppEnvironment {
  readonly appName: string;
  readonly appVersion: string;
  readonly platform: string;
  readonly appDataRootPath: string;
  readonly realmPaths: Readonly<Record<FilesystemRealm, string>>;
  readonly runtimeVersions: Readonly<Record<string, string>>;
}
