import type { FilesystemRealm } from "@andromeda/shared/domain/types";

/**
 * Type-only shape mirroring `LocalAppDataPathResolver` from `apps/desktop`.
 *
 * The catalog package must NOT import the desktop main-process implementation
 * directly (that would couple the package to Electron). Consumers that need
 * to pass an app-data resolver into catalog services should accept this
 * interface; the desktop shell satisfies it structurally.
 */
export interface LocalAppDataPathResolverShape {
  readonly rootPath: string;
  resolveRealmPath(realm: FilesystemRealm, ...segments: readonly string[]): string;
  ensureRealms(): Promise<void>;
}
