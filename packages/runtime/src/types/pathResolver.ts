import type { FilesystemRealm } from "@andromeda/shared/domain/types";

/**
 * Type-only shape mirroring `LocalAppDataPathResolver` from `apps/desktop`.
 *
 * The runtime package must NOT import the desktop main-process implementation
 * directly (that would couple the package to Electron). Consumers that need to
 * pass an app-data resolver into runtime services should accept this interface;
 * the desktop shell satisfies it structurally.
 *
 * Mirrors `packages/catalog/src/types/pathResolver.ts` so both packages stay
 * in lock-step.
 */
export interface LocalAppDataPathResolverShape {
  readonly rootPath: string;
  resolveRealmPath(realm: FilesystemRealm, ...segments: readonly string[]): string;
  ensureRealms(): Promise<void>;
}
