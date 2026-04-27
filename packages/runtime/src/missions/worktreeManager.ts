import { execFile } from "node:child_process";
import { readdir, stat } from "node:fs/promises";
import path from "node:path";
import { promisify } from "node:util";

import type { FilesystemRealm, ProjectCatalogEntry } from "@andromeda/shared/domain/types";

import { WorktreeManifest } from "./worktreeManifest";

const execFileAsync = promisify(execFile);

const GIT_COMMAND_TIMEOUT_MS = 30_000;

/**
 * Structural shape that any path resolver must satisfy to back the worktree manager.
 * Declared locally so this module does not depend on `apps/desktop`.
 */
export interface WorktreeRootResolver {
  resolveRealmPath(realm: FilesystemRealm, ...segments: readonly string[]): string;
}

/**
 * Per-mission lookup for the absolute path of the project repo whose star a mission targets.
 * Decoupled from the catalog implementation so the manager has no `@andromeda/catalog` import.
 */
export interface ProjectPathResolver {
  resolveProjectPath(missionId: string): Promise<ProjectPathResolution | null>;
}

export interface ProjectPathResolution {
  readonly projectId: string;
  readonly projectName: string;
  readonly absolutePath: string;
}

export interface WorktreeAllocation {
  readonly path: string;
  readonly branch: string;
}

export interface WorktreeListing {
  readonly missionId: string;
  readonly path: string;
}

export interface WorktreeManager {
  allocate(missionId: string): Promise<WorktreeAllocation>;
  release(missionId: string): Promise<void>;
  list(): Promise<readonly WorktreeListing[]>;
}

/**
 * Phase 7 sub-task 107: detect orphaned worktrees on disk. The orphan
 * surface is split from the core `WorktreeManager` interface so existing
 * test fakes (bridge orchestrators et al.) don't have to grow extra
 * methods. Implementations that walk the filesystem (i.e.
 * `FilesystemWorktreeManager`) opt-in by also implementing this contract.
 */
export interface OrphanedWorktreeDetector {
  /**
   * Walks `<projectParent>/../andromeda-worktrees/<projectName>` for each
   * project in `catalog`, plus any project name listed in the manifest
   * whose catalog entry no longer exists. Returns absolute paths whose
   * basename (the mission id) is missing from the manifest OR whose
   * enclosing project directory has no matching catalog entry.
   */
  listOrphans(catalog: readonly ProjectCatalogEntry[]): Promise<readonly string[]>;
}

export type WorktreeAllocationErrorCode =
  | "project-not-found"
  | "project-not-git"
  | "git-command-failed"
  | "already-allocated";

export class WorktreeAllocationError extends Error {
  public constructor(
    public readonly code: WorktreeAllocationErrorCode,
    message: string,
    cause?: unknown
  ) {
    super(message, cause === undefined ? undefined : { cause });
    this.name = "WorktreeAllocationError";
  }
}

export class FilesystemWorktreeManager
  implements WorktreeManager, OrphanedWorktreeDetector {
  private readonly manifest: WorktreeManifest;

  public constructor(
    private readonly resolver: WorktreeRootResolver,
    private readonly projectPathResolver: ProjectPathResolver
  ) {
    this.manifest = new WorktreeManifest(this.resolver);
  }

  public async allocate(missionId: string): Promise<WorktreeAllocation> {
    const existing = await this.manifest.find(missionId);
    if (existing !== null) {
      throw new WorktreeAllocationError(
        "already-allocated",
        `Worktree already allocated for mission "${missionId}" at ${existing.worktreePath}.`
      );
    }

    const project = await this.projectPathResolver.resolveProjectPath(missionId);
    if (project === null) {
      throw new WorktreeAllocationError(
        "project-not-found",
        `WorktreeManager.allocate: no project resolved for mission "${missionId}".`
      );
    }

    const isGit = await this.isGitRepository(project.absolutePath);
    if (!isGit) {
      throw new WorktreeAllocationError(
        "project-not-git",
        `WorktreeManager.allocate: project "${project.absolutePath}" is not a git repository.`
      );
    }

    const worktreeRoot = this.computeWorktreeRoot(project.absolutePath, project.projectName);
    const worktreePath = path.join(worktreeRoot, missionId);
    const branch = `andromeda/mission/${missionId}`;

    try {
      await execFileAsync(
        "git",
        ["worktree", "add", worktreePath, "-b", branch],
        {
          cwd: project.absolutePath,
          timeout: GIT_COMMAND_TIMEOUT_MS,
          windowsHide: true,
          maxBuffer: 8 * 1024 * 1024
        }
      );
    } catch (error) {
      console.error(
        `worktreeManager.allocate: git worktree add failed for mission ${missionId}`,
        error
      );
      throw new WorktreeAllocationError(
        "git-command-failed",
        `git worktree add failed for mission "${missionId}".`,
        error
      );
    }

    await this.manifest.upsert({
      missionId,
      worktreePath,
      projectRepoPath: project.absolutePath,
      branch,
      createdAt: new Date().toISOString()
    });

    return { path: worktreePath, branch };
  }

  public async release(missionId: string): Promise<void> {
    const record = await this.manifest.find(missionId);
    if (record === null) {
      return;
    }

    try {
      await execFileAsync(
        "git",
        ["worktree", "remove", "--force", record.worktreePath],
        {
          cwd: record.projectRepoPath,
          timeout: GIT_COMMAND_TIMEOUT_MS,
          windowsHide: true,
          maxBuffer: 8 * 1024 * 1024
        }
      );
    } catch (error) {
      // Surface but don't block manifest cleanup — a missing worktree on disk is
      // recoverable and we shouldn't leave a dangling manifest entry.
      console.error(
        `worktreeManager.release: git worktree remove failed for mission ${missionId}`,
        error
      );
    }

    await this.manifest.remove(missionId);
  }

  public async list(): Promise<readonly WorktreeListing[]> {
    const records = await this.manifest.readAll();
    return records.map((record) => ({
      missionId: record.missionId,
      path: record.worktreePath
    }));
  }

  public async listOrphans(
    catalog: readonly ProjectCatalogEntry[]
  ): Promise<readonly string[]> {
    const records = await this.manifest.readAll();
    const knownMissionIds = new Set(records.map((record) => record.missionId));
    const knownProjectNames = new Set(catalog.map((entry) => entry.name));

    // Roots come from two sources: catalog entries (preferred — gives us a
    // project to walk even if no manifest record exists yet) plus any
    // manifest record whose project directory we can derive from the stored
    // worktree path. Deduped by directory string.
    const candidateRoots = new Map<string, string>();

    for (const entry of catalog) {
      const projectParent = path.dirname(entry.absolutePath);
      const root = path.join(projectParent, "..", "andromeda-worktrees", entry.name);
      candidateRoots.set(path.normalize(root), entry.name);
    }
    for (const record of records) {
      const enclosingProjectDir = path.dirname(record.worktreePath);
      const projectName = path.basename(enclosingProjectDir);
      candidateRoots.set(path.normalize(enclosingProjectDir), projectName);
    }

    const orphans: string[] = [];
    for (const [root, projectName] of candidateRoots) {
      let entries: readonly string[];
      try {
        entries = await readdir(root);
      } catch (error) {
        if (isNodeFsErrorWithCode(error) && error.code === "ENOENT") {
          continue;
        }
        console.error(
          `worktreeManager.listOrphans: failed to readdir "${root}"`,
          error
        );
        continue;
      }

      const projectMissingFromCatalog = !knownProjectNames.has(projectName);

      for (const candidateName of entries) {
        const candidatePath = path.join(root, candidateName);
        try {
          const stats = await stat(candidatePath);
          if (!stats.isDirectory()) continue;
        } catch (error) {
          console.error(
            `worktreeManager.listOrphans: failed to stat "${candidatePath}"`,
            error
          );
          continue;
        }
        // Mission id format is the directory basename. If the project no
        // longer exists in the catalog OR the mission isn't in the manifest,
        // the worktree is orphaned.
        if (projectMissingFromCatalog || !knownMissionIds.has(candidateName)) {
          orphans.push(candidatePath);
        }
      }
    }
    return orphans;
  }

  private computeWorktreeRoot(projectAbsolutePath: string, projectName: string): string {
    // Worktrees live alongside the project repo (sibling to it), namespaced by project name
    // so multiple projects don't collide. This places them where `git worktree add` is happy
    // while keeping app-data limited to manifest metadata.
    const projectParent = path.dirname(projectAbsolutePath);
    return path.join(projectParent, "..", "andromeda-worktrees", projectName);
  }

  private async isGitRepository(absoluteProjectPath: string): Promise<boolean> {
    const dotGitPath = path.join(absoluteProjectPath, ".git");
    try {
      const stats = await stat(dotGitPath);
      return stats.isDirectory() || stats.isFile();
    } catch {
      return false;
    }
  }
}

interface NodeFsError extends Error {
  readonly code: string;
}

function isNodeFsErrorWithCode(error: unknown): error is NodeFsError {
  return (
    error instanceof Error &&
    typeof (error as { code?: unknown }).code === "string"
  );
}
