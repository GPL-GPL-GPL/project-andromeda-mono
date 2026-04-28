import type { MissionStore } from "./missionStore";
import type {
  ProjectPathResolution,
  ProjectPathResolver as WorktreeProjectPathResolver
} from "./worktreeManager";
import type { CatalogRepository } from "@andromeda/shared/db/repository";
import type { ExecutionRunStore } from "../runs/executionRunStore";
import { parseExecutionRunNodeWorktreeKey } from "../runs/executionRunWorktreeIdentity";

/**
 * The contract `WorktreeManager` consumes. We accept either a missionId or a
 * targetStarId at the resolver-method seam: WorktreeManager always passes
 * `missionId` (per Phase-3 plan), but other call-sites (e.g. mission-IPC start
 * flow) need to ask "what's the absolute path for this mission's target star?"
 * before the mission is even running.
 */
export type ProjectPathResolver = WorktreeProjectPathResolver;
export type { ProjectPathResolution } from "./worktreeManager";

export interface MissionStoreProjectPathResolverDependencies {
  readonly missionStore: MissionStore;
  readonly catalogRepository: CatalogRepository;
}

export interface ExecutionRunProjectPathResolverDependencies {
  readonly executionRunStore: Pick<ExecutionRunStore, "getNode">;
  readonly catalogRepository: CatalogRepository;
}

export interface CompositeProjectPathResolverDependencies {
  readonly resolvers: readonly ProjectPathResolver[];
}

/**
 * Resolves a mission's git repo absolute path by looking up the mission's
 * `targetStarId`, then querying the catalog repository for the matching
 * `ProjectCatalogEntry`. Returns `null` when either the mission or the catalog
 * entry is missing — `WorktreeManager` translates a `null` into a typed
 * `WorktreeAllocationError("project-not-found")`.
 *
 * `resolveAbsolutePath` is the loosely-typed companion: it accepts either a
 * missionId OR a direct starId and always returns a string (or throws). This
 * is what `mission:start` uses before a worktree is allocated, when we need a
 * hard fail rather than a typed null.
 */
export class MissionStoreProjectPathResolver implements ProjectPathResolver {
  public constructor(private readonly deps: MissionStoreProjectPathResolverDependencies) {}

  public async resolveProjectPath(missionId: string): Promise<ProjectPathResolution | null> {
    try {
      const mission = await this.deps.missionStore.get(missionId);
      if (mission === null) {
        return null;
      }
      const entry = await this.deps.catalogRepository.getById(mission.targetStarId);
      if (entry === null) {
        return null;
      }
      return {
        projectId: entry.id,
        projectName: entry.name,
        absolutePath: entry.absolutePath
      };
    } catch (error) {
      console.error(
        `MissionStoreProjectPathResolver.resolveProjectPath failed for mission "${missionId}"`,
        error
      );
      if (error instanceof Error && error.stack !== undefined) {
        console.error(error.stack);
      }
      throw error;
    }
  }

  /**
   * String-or-throw lookup keyed by either `missionId` or `targetStarId`.
   * Tries mission first; on miss, treats the input as a star id directly so
   * callers without a mission yet (e.g. preflight UI) can ask the same
   * question.
   */
  public async resolveAbsolutePath(missionIdOrTargetStarId: string): Promise<string> {
    try {
      const mission = await this.deps.missionStore.get(missionIdOrTargetStarId);
      const starId = mission?.targetStarId ?? missionIdOrTargetStarId;
      const entry = await this.deps.catalogRepository.getById(starId);
      if (entry === null) {
        throw new Error(
          `MissionStoreProjectPathResolver: no catalog entry for "${starId}" (input "${missionIdOrTargetStarId}").`
        );
      }
      return entry.absolutePath;
    } catch (error) {
      console.error(
        `MissionStoreProjectPathResolver.resolveAbsolutePath failed for "${missionIdOrTargetStarId}"`,
        error
      );
      if (error instanceof Error && error.stack !== undefined) {
        console.error(error.stack);
      }
      throw error;
    }
  }
}

export class ExecutionRunProjectPathResolver implements ProjectPathResolver {
  public constructor(private readonly deps: ExecutionRunProjectPathResolverDependencies) {}

  public async resolveProjectPath(worktreeKey: string): Promise<ProjectPathResolution | null> {
    const identity = parseExecutionRunNodeWorktreeKey(worktreeKey);
    if (identity === null) {
      return null;
    }
    const node = await this.deps.executionRunStore.getNode(identity.executionNodeId);
    if (node === null || node.executionRunId !== identity.executionRunId) {
      return null;
    }
    const entry = await this.deps.catalogRepository.getById(node.targetStarId);
    if (entry === null) {
      return null;
    }
    return {
      projectId: entry.id,
      projectName: entry.name,
      absolutePath: entry.absolutePath
    };
  }
}

export class CompositeProjectPathResolver implements ProjectPathResolver {
  public constructor(private readonly deps: CompositeProjectPathResolverDependencies) {}

  public async resolveProjectPath(id: string): Promise<ProjectPathResolution | null> {
    for (const resolver of this.deps.resolvers) {
      const resolved = await resolver.resolveProjectPath(id);
      if (resolved !== null) {
        return resolved;
      }
    }
    return null;
  }
}
