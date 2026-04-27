import { filesystemRealms, type FilesystemRealm } from "@andromeda/shared/domain/types";

export interface AppDataPolicy {
  readonly rootDirectoryName: string;
  readonly realmDirectories: Readonly<Record<FilesystemRealm, string>>;
}

export const andromedaAppDataPolicy = {
  // Monorepo uses a distinct appdata root so it does not collide with the
  // original `project andromeda` repo's "Project Andromeda" directory under
  // %APPDATA% (or equivalent on macOS/Linux). Both apps can run side-by-side
  // without corrupting each other's catalog.db / memory.db / settings.
  rootDirectoryName: "Andromeda Mono",
  realmDirectories: {
    "agent-home": "agent-home",
    "project-catalog": "project-catalog",
    "project-star": "project-star",
    "mission-worktree": "mission-worktree",
    "history-store": "history-store",
    "memory-graph": "memory-graph"
  }
} as const satisfies AppDataPolicy;

export class AppDataSegmentPolicy {
  public assertKnownRealm(realm: string): asserts realm is FilesystemRealm {
    if (!filesystemRealms.includes(realm as FilesystemRealm)) {
      throw new Error(`Unknown app-data realm: ${realm}`);
    }
  }

  public sanitizeSegment(segment: string): string {
    const trimmedSegment = segment.trim();

    if (trimmedSegment.length === 0) {
      throw new Error("App-data path segments cannot be empty.");
    }

    if (
      trimmedSegment === "." ||
      trimmedSegment === ".." ||
      trimmedSegment.includes("/") ||
      trimmedSegment.includes("\\") ||
      /^[a-zA-Z]:/.test(trimmedSegment)
    ) {
      throw new Error(`Unsafe app-data path segment: ${segment}`);
    }

    return trimmedSegment;
  }
}
