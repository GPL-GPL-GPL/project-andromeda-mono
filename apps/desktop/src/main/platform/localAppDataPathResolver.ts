import { mkdir } from "node:fs/promises";
import path from "node:path";

import { filesystemRealms, type FilesystemRealm } from "@andromeda/shared/domain/types";
import {
  AppDataSegmentPolicy,
  andromedaAppDataPolicy,
  type AppDataPolicy
} from "@andromeda/shared/platform/appDataPolicy";

export interface ElectronAppPathSource {
  getPath(name: "userData"): string;
}

export class LocalAppDataPathResolver {
  private readonly segmentPolicy: AppDataSegmentPolicy = new AppDataSegmentPolicy();

  public constructor(
    public readonly rootPath: string,
    private readonly policy: AppDataPolicy = andromedaAppDataPolicy
  ) {}

  public static fromElectronApp(app: ElectronAppPathSource): LocalAppDataPathResolver {
    return new LocalAppDataPathResolver(app.getPath("userData"));
  }

  public resolveRealmPath(realm: FilesystemRealm, ...segments: readonly string[]): string {
    this.segmentPolicy.assertKnownRealm(realm);

    const realmDirectory = this.policy.realmDirectories[realm];
    const safeSegments = segments.map((segment) => this.segmentPolicy.sanitizeSegment(segment));
    const resolvedPath = path.resolve(this.rootPath, realmDirectory, ...safeSegments);
    this.assertInsideRoot(resolvedPath);

    return resolvedPath;
  }

  public resolveAllRealmPaths(): Readonly<Record<FilesystemRealm, string>> {
    return Object.fromEntries(
      filesystemRealms.map((realm) => [realm, this.resolveRealmPath(realm)])
    ) as Readonly<Record<FilesystemRealm, string>>;
  }

  public async ensureRealms(): Promise<void> {
    await Promise.all(
      filesystemRealms.map(async (realm) => {
        await mkdir(this.resolveRealmPath(realm), { recursive: true });
      })
    );
  }

  private assertInsideRoot(candidatePath: string): void {
    const normalizedRoot = path.resolve(this.rootPath);
    const relativePath = path.relative(normalizedRoot, candidatePath);

    if (relativePath.startsWith("..") || path.isAbsolute(relativePath)) {
      throw new Error(`Resolved app-data path escapes the configured root: ${candidatePath}`);
    }
  }
}
