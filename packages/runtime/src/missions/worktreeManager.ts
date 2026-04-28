import { execFile } from "node:child_process";
import { readdir, readFile, rm, stat, writeFile } from "node:fs/promises";
import { setTimeout as sleep } from "node:timers/promises";
import path from "node:path";
import { promisify } from "node:util";

import type { FilesystemRealm, ProjectCatalogEntry } from "@andromeda/shared/domain/types";

import { isPathIgnoredByPatterns } from "./gitignoreSuggestion";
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
 * Phase 7+ guided git-init affordance for non-git projects.
 *
 * Surface split out from `WorktreeManager` so existing test fakes (bridge
 * orchestrators et al.) don't have to grow extra methods. Implementations
 * that touch the filesystem (i.e. `FilesystemWorktreeManager`) opt-in by
 * also implementing this contract.
 */
export interface GitInitializer {
  /**
   * Walk `projectPath`, returning every relative path that would be
   * captured by `git add -A` after writing `gitignoreContent` as the
   * project's `.gitignore`. Used by the preview affordance so the user
   * can spot a stray `.env` before committing it.
   */
  previewGitInit(input: PreviewGitInitInput): Promise<PreviewGitInitResult>;

  /**
   * Run the four-step init sequence:
   *   1. `git init` at projectPath
   *   2. write `.gitignore` (overwriting any pre-existing one)
   *   3. `git add -A`
   *   4. `git commit -m commitMessage`
   * Returns the SHA of the initial commit so the renderer can show "you
   * can undo with `git reset` against this SHA" in the success toast.
   */
  initializeAsGitRepository(input: InitializeAsGitRepositoryInput): Promise<InitializeAsGitRepositoryResult>;
}

export interface PreviewGitInitInput {
  readonly projectPath: string;
  readonly gitignoreContent: string;
  readonly maxFiles?: number;
}

export interface PreviewGitInitResult {
  readonly filesToCommit: readonly string[];
  readonly totalBytes: number;
  readonly truncated: boolean;
}

export interface InitializeAsGitRepositoryInput {
  readonly projectPath: string;
  readonly gitignoreContent: string;
  readonly commitMessage: string;
  readonly authorName?: string;
  readonly authorEmail?: string;
}

export interface InitializeAsGitRepositoryResult {
  readonly initialCommitSha: string;
}

/**
 * Phase 7+ worktree -> project reconciliation.
 *
 * Closes the loop after a mission completes: the agent's commits live on
 * the mission branch inside the worktree, but the user's actual project
 * folder is unchanged. WorktreeMerger lets the renderer:
 *   1. Summarize what changed (diff stat + file list).
 *   2. Merge the mission branch into the project's current branch — or
 *      surface a clean error if the working tree is dirty / there's a
 *      conflict.
 *   3. Discard the worktree + branch entirely without merging.
 *
 * Implementations that touch git (i.e. `FilesystemWorktreeManager`) opt-in
 * by also implementing this contract — keeping it separate from the
 * core `WorktreeManager` interface so test fakes don't have to grow methods.
 */
export interface WorktreeMerger {
  summarizeDiff(missionId: string): Promise<WorktreeDiffSummary>;
  mergeIntoProject(missionId: string): Promise<WorktreeMergeResult>;
  discard(missionId: string): Promise<WorktreeDiscardResult>;
}

export interface WorktreeDiffSummaryFile {
  readonly path: string;
  readonly change: "added" | "modified" | "deleted" | "renamed";
}

export interface WorktreeDiffSummary {
  readonly missionId: string;
  readonly projectRepoPath: string;
  readonly projectBranch: string;
  readonly missionBranch: string;
  readonly baseCommitSha: string;
  readonly headCommitSha: string;
  readonly insertions: number;
  readonly deletions: number;
  readonly changedFiles: readonly WorktreeDiffSummaryFile[];
  /**
   * Files currently dirty inside the mission worktree but not yet committed
   * to the mission branch. Merge sweeps these into a commit first, so the
   * preview must show them distinctly from committed branch changes.
   */
  readonly pendingWorktreeFiles: readonly WorktreeDiffSummaryFile[];
  /**
   * `git status --porcelain` is non-empty in the user's main project
   * checkout. Merging would risk colliding with their in-flight work, so
   * we block the Merge button when this is true.
   */
  readonly projectHasUncommittedChanges: boolean;
  /**
   * `git status --porcelain` is non-empty in the agent's worktree. After
   * the per-turn auto-commit lands this should usually be false; if it's
   * true the user has stray changes that the merge would either lose or
   * need to sweep up. The renderer surfaces this distinctly from
   * `projectHasUncommittedChanges` so the user knows which side of the
   * merge has the dirt.
   */
  readonly worktreeHasUncommittedChanges: boolean;
}

export interface WorktreeMergeResult {
  readonly missionId: string;
  readonly projectRepoPath: string;
  readonly projectBranch: string;
  readonly missionBranch: string;
  readonly mergedCommitSha: string;
  readonly removedWorktree: boolean;
}

export interface WorktreeDiscardResult {
  readonly missionId: string;
  readonly projectRepoPath: string;
  readonly missionBranch: string;
  readonly removedWorktree: boolean;
  readonly removedBranch: boolean;
}

export type WorktreeMergeErrorCode =
  | "no-worktree"
  | "uncommitted-changes"
  | "detached-head"
  | "merge-conflict"
  | "git-command-failed";

export class WorktreeMergeError extends Error {
  public constructor(
    public readonly code: WorktreeMergeErrorCode,
    message: string,
    cause?: unknown
  ) {
    super(message, cause === undefined ? undefined : { cause });
    this.name = "WorktreeMergeError";
  }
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

export type GitInitializationErrorCode =
  | "project-already-git"
  | "git-command-failed"
  | "filesystem-error";

export class GitInitializationError extends Error {
  public constructor(
    public readonly code: GitInitializationErrorCode,
    message: string,
    cause?: unknown
  ) {
    super(message, cause === undefined ? undefined : { cause });
    this.name = "GitInitializationError";
  }
}

const PREVIEW_DEFAULT_MAX_FILES = 200;
const PREVIEW_IGNORE_DIRECTORIES = new Set([".git", "node_modules", ".venv", "venv", "target", ".next", "dist", "build", "out", "__pycache__"]);

/**
 * Fleet-runtime worktree primitives.
 *
 * Mission worktrees (allocate / release / list) are project-scoped and
 * resolved through `ProjectPathResolver`. Fleet operations are repo-scoped:
 * they target whatever git repo holds the fleet-spec, branch lanes off a
 * per-wave integration HEAD, and merge with `--no-ff` for atomic-wave
 * semantics. The methods are stateless w.r.t. fleets — every call takes
 * `repoRoot` (or a worktree path / branch name) explicitly.
 *
 * Branch naming: integration branch is `fleet/run-<ts>` by convention;
 * lane branches are `agent/lane-<laneId>`. Lane worktrees live at
 * `<repoRoot>/.claude/worktrees/lane-<laneId>` (added to `.gitignore`).
 */
export interface FleetWorktreeOps {
  createIntegrationBranch(input: CreateIntegrationBranchInput): Promise<void>;
  prepareLaneWorktree(input: PrepareLaneWorktreeInput): Promise<PrepareLaneWorktreeResult>;
  commitLaneOutput(input: CommitLaneOutputInput): Promise<void>;
  mergeLaneIntoIntegration(input: MergeLaneIntoIntegrationInput): Promise<void>;
  cleanupLaneWorktree(input: CleanupLaneWorktreeInput): Promise<void>;
}

export interface CreateIntegrationBranchInput {
  readonly repoRoot: string;
  readonly branchName: string;
  readonly baseSha: string;
}

export interface PrepareLaneWorktreeInput {
  readonly repoRoot: string;
  readonly laneId: string;
  readonly fromSha: string;
  /** Override the default `.claude/worktrees/lane-<laneId>` location. */
  readonly worktreePath?: string;
}

export interface PrepareLaneWorktreeResult {
  readonly worktreePath: string;
  readonly branchName: string;
}

export interface CommitLaneOutputInput {
  readonly worktreePath: string;
  readonly message: string;
  readonly authorName?: string;
  readonly authorEmail?: string;
  /**
   * Paths (relative to worktreePath) to drop from the index before
   * committing — used by FleetRunner to keep the per-lane
   * `team-context.md` write artifact out of the lane branch (every
   * sibling worktree has its own version, so committing causes merge
   * conflicts that aren't real edits). Each path is best-effort
   * `git reset HEAD -- <path>` after `git add -A`.
   */
  readonly excludePaths?: readonly string[];
}

export interface MergeLaneIntoIntegrationInput {
  readonly repoRoot: string;
  readonly laneBranch: string;
  readonly integrationBranch: string;
  readonly waveIndex: number;
  readonly laneId: string;
}

export interface CleanupLaneWorktreeInput {
  readonly repoRoot: string;
  readonly worktreePath: string;
  readonly branchName: string;
}

export class FleetWorktreeError extends Error {
  public constructor(
    public readonly stage:
      | "create-integration-branch"
      | "prepare-lane-worktree"
      | "commit-lane-output"
      | "merge-lane"
      | "cleanup-lane-worktree",
    message: string,
    cause?: unknown
  ) {
    // Surface the underlying git stderr/message inline so console.log
    // shows it without having to walk Error.cause chains. Node's
    // execFile rejection has .stderr; otherwise fall back to .message.
    const underlying =
      cause !== undefined && cause !== null
        ? extractUnderlyingMessage(cause)
        : null;
    const enrichedMessage =
      underlying !== null && underlying.length > 0
        ? `${message}\n  underlying: ${underlying}`
        : message;
    super(enrichedMessage, cause === undefined ? undefined : { cause });
    this.name = "FleetWorktreeError";
  }
}

export class FilesystemWorktreeManager
  implements WorktreeManager, OrphanedWorktreeDetector, GitInitializer, WorktreeMerger, FleetWorktreeOps {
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

  // ------------------------------------------------------------------
  // GitInitializer surface
  // ------------------------------------------------------------------

  public async previewGitInit(input: PreviewGitInitInput): Promise<PreviewGitInitResult> {
    const maxFiles = input.maxFiles ?? PREVIEW_DEFAULT_MAX_FILES;
    const ignorePatterns = parseGitignorePatterns(input.gitignoreContent);

    const files: string[] = [];
    let totalBytes = 0;
    let truncated = false;

    const walk = async (currentDir: string): Promise<void> => {
      if (truncated) return;
      let entries: readonly { name: string; isDirectory: () => boolean; isFile: () => boolean }[];
      try {
        entries = await readdir(currentDir, { withFileTypes: true });
      } catch (error) {
        if (isNodeFsErrorWithCode(error) && error.code === "ENOENT") {
          return;
        }
        throw error;
      }
      for (const entry of entries) {
        if (truncated) return;
        const absolute = path.join(currentDir, entry.name);
        const relative = path.relative(input.projectPath, absolute);
        if (entry.isDirectory()) {
          if (PREVIEW_IGNORE_DIRECTORIES.has(entry.name)) {
            continue;
          }
          if (isPathIgnoredByPatterns(relative, ignorePatterns)) {
            continue;
          }
          await walk(absolute);
          continue;
        }
        if (!entry.isFile()) {
          continue;
        }
        if (isPathIgnoredByPatterns(relative, ignorePatterns)) {
          continue;
        }
        try {
          const stats = await stat(absolute);
          totalBytes += stats.size;
        } catch (error) {
          // File may have been removed mid-walk. Skip silently — the
          // preview is best-effort, not a transactional snapshot.
          console.error("worktreeManager.previewGitInit: stat failed", absolute, error);
          continue;
        }
        if (files.length >= maxFiles) {
          truncated = true;
          return;
        }
        files.push(relative.replace(/\\/gu, "/"));
      }
    };

    try {
      await walk(input.projectPath);
    } catch (error) {
      throw new GitInitializationError(
        "filesystem-error",
        `previewGitInit: walk failed for ${input.projectPath}`,
        error
      );
    }

    files.sort();
    return { filesToCommit: files, totalBytes, truncated };
  }

  public async initializeAsGitRepository(
    input: InitializeAsGitRepositoryInput
  ): Promise<InitializeAsGitRepositoryResult> {
    const alreadyGit = await this.isGitRepository(input.projectPath);
    if (alreadyGit) {
      throw new GitInitializationError(
        "project-already-git",
        `initializeAsGitRepository: ${input.projectPath} is already a git repository.`
      );
    }

    const env: NodeJS.ProcessEnv = {
      ...process.env,
      ...(input.authorName !== undefined ? { GIT_AUTHOR_NAME: input.authorName, GIT_COMMITTER_NAME: input.authorName } : {}),
      ...(input.authorEmail !== undefined ? { GIT_AUTHOR_EMAIL: input.authorEmail, GIT_COMMITTER_EMAIL: input.authorEmail } : {})
    };

    const runGit = async (args: readonly string[]): Promise<{ stdout: string; stderr: string }> => {
      try {
        const result = await execFileAsync("git", [...args], {
          cwd: input.projectPath,
          timeout: GIT_COMMAND_TIMEOUT_MS,
          windowsHide: true,
          maxBuffer: 16 * 1024 * 1024,
          env
        });
        return { stdout: String(result.stdout), stderr: String(result.stderr) };
      } catch (error) {
        throw new GitInitializationError(
          "git-command-failed",
          `git ${args.join(" ")} failed in ${input.projectPath}`,
          error
        );
      }
    };

    // Step 1: git init.
    await runGit(["init"]);

    // Step 2: write .gitignore (overwrite any pre-existing one — the user
    // confirmed the suggested content via the preview affordance).
    const gitignorePath = path.join(input.projectPath, ".gitignore");
    try {
      await writeFile(gitignorePath, input.gitignoreContent, "utf8");
    } catch (error) {
      throw new GitInitializationError(
        "filesystem-error",
        `failed to write .gitignore at ${gitignorePath}`,
        error
      );
    }

    // Step 3: git add -A. The .gitignore we just wrote is honored by git.
    await runGit(["add", "-A"]);

    // Step 4: commit. Use --allow-empty so a project with literally no
    // committable content (everything ignored) still produces a HEAD that
    // worktree allocation can branch from. If the user's project is fully
    // ignored, that probably means our suggested .gitignore was wrong, but
    // we'd rather have a working repo than a half-init failure.
    await runGit(["commit", "--allow-empty", "-m", input.commitMessage]);

    // Step 5: read back HEAD sha for the response payload.
    const sha = await runGit(["rev-parse", "HEAD"]);
    const initialCommitSha = sha.stdout.trim();

    // Best-effort sanity check: ignored files should not be in the index.
    // We don't fail on this, but we log so the caller can surface a follow-up
    // if a critical pattern slipped through.
    try {
      const tracked = await runGit(["ls-files"]);
      const trackedFiles = tracked.stdout.split("\n").map((line) => line.trim()).filter((line) => line.length > 0);
      const ignorePatterns = parseGitignorePatterns(input.gitignoreContent);
      const leaks = trackedFiles.filter((file) => isPathIgnoredByPatterns(file, ignorePatterns));
      if (leaks.length > 0) {
        console.warn(
          `worktreeManager.initializeAsGitRepository: ${leaks.length} tracked file(s) match gitignore patterns; first 5: ${leaks.slice(0, 5).join(", ")}`
        );
      }
    } catch (error) {
      console.error("worktreeManager.initializeAsGitRepository: ls-files audit failed", error);
    }

    return { initialCommitSha };
  }

  // ------------------------------------------------------------------
  // WorktreeMerger surface
  // ------------------------------------------------------------------

  public async summarizeDiff(missionId: string): Promise<WorktreeDiffSummary> {
    const record = await this.manifest.find(missionId);
    if (record === null) {
      throw new WorktreeMergeError(
        "no-worktree",
        `summarizeDiff: no worktree manifest record for mission "${missionId}".`
      );
    }
    const projectRepoPath = record.projectRepoPath;
    const missionBranch = record.branch;

    const projectBranch = await this.readCurrentBranch(projectRepoPath);
    const baseCommitSha = (await this.runGitInProject(projectRepoPath, ["rev-parse", "HEAD"])).stdout.trim();
    const headCommitSha = (await this.runGitInProject(projectRepoPath, ["rev-parse", missionBranch])).stdout.trim();

    const nameStatus = await this.runGitInProject(projectRepoPath, [
      "diff",
      "--name-status",
      `${baseCommitSha}..${missionBranch}`
    ]);
    const changedFiles = parseNameStatus(nameStatus.stdout);

    const shortstat = await this.runGitInProject(projectRepoPath, [
      "diff",
      "--shortstat",
      `${baseCommitSha}..${missionBranch}`
    ]);
    const { insertions, deletions } = parseShortstat(shortstat.stdout);

    const projectStatus = await this.runGitInProject(projectRepoPath, ["status", "--porcelain"]);
    const projectHasUncommittedChanges = projectStatus.stdout.trim().length > 0;

    // Agent's worktree status: distinct from the project's. After the
    // per-turn auto-commit, this should be empty; surfacing it lets us
    // catch commit failures and files modified outside the agent's tool flow.
    const worktreeStatus = await this.runGitInProject(record.worktreePath, ["status", "--porcelain"]);
    const pendingWorktreeFiles = parsePorcelainStatus(worktreeStatus.stdout);
    const worktreeHasUncommittedChanges = pendingWorktreeFiles.length > 0;
    const pendingShortstat = worktreeHasUncommittedChanges
      ? await this.runGitInProject(record.worktreePath, ["diff", "--shortstat", "HEAD"])
      : { stdout: "", stderr: "" };
    const pendingStats = parseShortstat(pendingShortstat.stdout);
    const untrackedFiles = worktreeHasUncommittedChanges
      ? await this.runGitInProject(record.worktreePath, ["ls-files", "--others", "--exclude-standard"])
      : { stdout: "", stderr: "" };
    const untrackedInsertions = await countUntrackedInsertions(
      record.worktreePath,
      untrackedFiles.stdout
    );

    return {
      missionId,
      projectRepoPath,
      projectBranch,
      missionBranch,
      baseCommitSha,
      headCommitSha,
      insertions: insertions + pendingStats.insertions + untrackedInsertions,
      deletions: deletions + pendingStats.deletions,
      changedFiles,
      pendingWorktreeFiles,
      projectHasUncommittedChanges,
      worktreeHasUncommittedChanges
    };
  }

  public async mergeIntoProject(missionId: string): Promise<WorktreeMergeResult> {
    const record = await this.manifest.find(missionId);
    if (record === null) {
      throw new WorktreeMergeError(
        "no-worktree",
        `mergeIntoProject: no worktree manifest record for mission "${missionId}".`
      );
    }
    const projectRepoPath = record.projectRepoPath;
    const missionBranch = record.branch;

    const projectBranch = await this.readCurrentBranch(projectRepoPath);

    // Sweep any uncommitted changes in the agent's worktree onto the
    // mission branch before merging. The per-turn auto-commit in the
    // SDK adapter usually handles this; the sweep is a fallback for
    // crashed turns / hook failures / agents that wrote outside the
    // tool flow. Without it, those uncommitted edits get silently
    // discarded by `git worktree remove --force` after the merge.
    const worktreeStatus = await this.runGitInProject(record.worktreePath, ["status", "--porcelain"]);
    if (worktreeStatus.stdout.trim().length > 0) {
      try {
        await this.runGitInProject(record.worktreePath, ["add", "-A"]);
        await this.runGitInProject(record.worktreePath, [
          "commit",
          "-m",
          `mission turn (sweep) @ ${new Date().toISOString()}`,
          "--no-verify",
          "--no-gpg-sign"
        ]);
      } catch (error) {
        throw new WorktreeMergeError(
          "git-command-failed",
          `Pre-merge sweep failed for worktree ${record.worktreePath}.`,
          error
        );
      }
    }

    // Refuse to merge into a dirty MAIN-PROJECT working tree — the user
    // would be unable to tell their pre-existing edits from the agent's.
    // Surface a clear remediation rather than letting `git merge` fail
    // mid-flight.
    const status = await this.runGitInProject(projectRepoPath, ["status", "--porcelain"]);
    if (status.stdout.trim().length > 0) {
      throw new WorktreeMergeError(
        "uncommitted-changes",
        `Project at ${projectRepoPath} has uncommitted changes. Commit or stash them before merging.`
      );
    }

    // Try `--ff-only` first: if the project's current branch is an ancestor
    // of the mission branch (typical when the user hasn't edited the project
    // since spawn), no merge commit is needed. Otherwise fall back to a
    // regular merge with a useful message.
    let mergeCommandOk = false;
    try {
      await this.runGitInProject(projectRepoPath, [
        "merge",
        "--ff-only",
        missionBranch
      ]);
      mergeCommandOk = true;
    } catch {
      // Fall through to regular merge.
    }
    if (!mergeCommandOk) {
      try {
        await this.runGitInProject(projectRepoPath, [
          "merge",
          "--no-edit",
          "-m",
          `Merge mission ${missionId} (${missionBranch})`,
          missionBranch
        ]);
      } catch (error) {
        // Most failures here are conflicts. Abort the in-progress merge so
        // the project working tree returns to clean state.
        try {
          await this.runGitInProject(projectRepoPath, ["merge", "--abort"]);
        } catch (abortError) {
          console.error(
            "worktreeManager.mergeIntoProject: 'git merge --abort' failed; project may be in a partial-merge state.",
            abortError
          );
        }
        throw new WorktreeMergeError(
          "merge-conflict",
          `Merge of ${missionBranch} into ${projectBranch} hit conflicts. The merge has been aborted; ` +
            `the worktree is preserved so you can resolve manually.`,
          error
        );
      }
    }

    const mergedCommitSha = (
      await this.runGitInProject(projectRepoPath, ["rev-parse", "HEAD"])
    ).stdout.trim();

    // Merge succeeded — release the worktree to clean up the
    // andromeda-worktrees/ directory and the manifest entry.
    await this.release(missionId);

    return {
      missionId,
      projectRepoPath,
      projectBranch,
      missionBranch,
      mergedCommitSha,
      removedWorktree: true
    };
  }

  public async discard(missionId: string): Promise<WorktreeDiscardResult> {
    const record = await this.manifest.find(missionId);
    if (record === null) {
      throw new WorktreeMergeError(
        "no-worktree",
        `discard: no worktree manifest record for mission "${missionId}".`
      );
    }
    const projectRepoPath = record.projectRepoPath;
    const missionBranch = record.branch;

    await this.release(missionId);

    let removedBranch = false;
    try {
      await this.runGitInProject(projectRepoPath, ["branch", "-D", missionBranch]);
      removedBranch = true;
    } catch (error) {
      // The branch may already be gone (e.g. release cleaned it). Don't fail
      // discard for this — the user just wants the mission state away.
      console.warn(
        `worktreeManager.discard: failed to delete branch ${missionBranch}; it may already be removed.`,
        error
      );
    }

    return {
      missionId,
      projectRepoPath,
      missionBranch,
      removedWorktree: true,
      removedBranch
    };
  }

  private async readCurrentBranch(projectRepoPath: string): Promise<string> {
    try {
      const result = await this.runGitInProject(projectRepoPath, [
        "symbolic-ref",
        "--short",
        "HEAD"
      ]);
      return result.stdout.trim();
    } catch (error) {
      throw new WorktreeMergeError(
        "detached-head",
        `Project at ${projectRepoPath} is in a detached HEAD state — cannot determine the merge target branch.`,
        error
      );
    }
  }

  private async runGitInProject(
    projectRepoPath: string,
    args: readonly string[]
  ): Promise<{ stdout: string; stderr: string }> {
    try {
      const result = await execFileAsync("git", [...args], {
        cwd: projectRepoPath,
        timeout: GIT_COMMAND_TIMEOUT_MS,
        windowsHide: true,
        maxBuffer: 16 * 1024 * 1024
      });
      return { stdout: String(result.stdout), stderr: String(result.stderr) };
    } catch (error) {
      throw new WorktreeMergeError(
        "git-command-failed",
        `git ${args.join(" ")} failed in ${projectRepoPath}`,
        error
      );
    }
  }

  // ---------------------------------------------------------------------------
  // FleetWorktreeOps — fleet-runtime worktree primitives
  // ---------------------------------------------------------------------------

  public async createIntegrationBranch(
    input: CreateIntegrationBranchInput
  ): Promise<void> {
    try {
      await execFileAsync(
        "git",
        ["branch", "-f", input.branchName, input.baseSha],
        {
          cwd: input.repoRoot,
          timeout: GIT_COMMAND_TIMEOUT_MS,
          windowsHide: true,
          maxBuffer: 8 * 1024 * 1024
        }
      );
      await execFileAsync("git", ["checkout", input.branchName], {
        cwd: input.repoRoot,
        timeout: GIT_COMMAND_TIMEOUT_MS,
        windowsHide: true,
        maxBuffer: 8 * 1024 * 1024
      });
    } catch (error) {
      throw new FleetWorktreeError(
        "create-integration-branch",
        `git branch/checkout failed for ${input.branchName} at ${input.baseSha} in ${input.repoRoot}.`,
        error
      );
    }
  }

  public async prepareLaneWorktree(
    input: PrepareLaneWorktreeInput
  ): Promise<PrepareLaneWorktreeResult> {
    const worktreePath =
      input.worktreePath ??
      path.join(input.repoRoot, ".claude", "worktrees", `lane-${input.laneId}`);
    const branchName = `agent/lane-${input.laneId}`;

    // Force-clean any stale artifacts from prior failed runs. Each fleet run
    // wants a fresh worktree at this path on a fresh branch; the prior run
    // may have failed before its own cleanup. These are throwaway artifacts —
    // wiping is always safe.
    await this.cleanStaleLaneArtifacts(input.repoRoot, worktreePath, branchName);

    try {
      await execFileAsync(
        "git",
        ["worktree", "add", "-b", branchName, worktreePath, input.fromSha],
        {
          cwd: input.repoRoot,
          timeout: GIT_COMMAND_TIMEOUT_MS,
          windowsHide: true,
          maxBuffer: 8 * 1024 * 1024
        }
      );
    } catch (error) {
      throw new FleetWorktreeError(
        "prepare-lane-worktree",
        `git worktree add failed for lane ${input.laneId} at ${worktreePath} from ${input.fromSha}.`,
        error
      );
    }
    return { worktreePath, branchName };
  }

  /**
   * Best-effort removal of any prior worktree at the target path AND any
   * existing branch with the lane's branch name. Safe to call when nothing
   * exists (each step ignores its own errors). Keeps prepareLaneWorktree
   * idempotent so the operator never has to manually clean state between
   * failed and retried fleet runs.
   */
  private async cleanStaleLaneArtifacts(
    repoRoot: string,
    worktreePath: string,
    branchName: string
  ): Promise<void> {
    // Step 1: detach the worktree (if any) so the branch becomes deletable.
    try {
      await execFileAsync(
        "git",
        ["worktree", "remove", "--force", worktreePath],
        {
          cwd: repoRoot,
          timeout: GIT_COMMAND_TIMEOUT_MS,
          windowsHide: true,
          maxBuffer: 8 * 1024 * 1024
        }
      );
    } catch {
      // No worktree to remove, or the path didn't exist. Either is fine.
    }
    // Step 2: prune in case the worktree dir was removed manually but git
    // still thinks it's registered.
    try {
      await execFileAsync("git", ["worktree", "prune"], {
        cwd: repoRoot,
        timeout: GIT_COMMAND_TIMEOUT_MS,
        windowsHide: true,
        maxBuffer: 8 * 1024 * 1024
      });
    } catch {
      // Prune failures are harmless here.
    }
    // Step 3: delete the branch (-D forces, ignores upstream + merge state).
    try {
      await execFileAsync("git", ["branch", "-D", branchName], {
        cwd: repoRoot,
        timeout: GIT_COMMAND_TIMEOUT_MS,
        windowsHide: true,
        maxBuffer: 8 * 1024 * 1024
      });
    } catch {
      // Branch may not exist — that's the happy path.
    }
  }

  public async commitLaneOutput(input: CommitLaneOutputInput): Promise<void> {
    try {
      await execFileAsync("git", ["add", "-A"], {
        cwd: input.worktreePath,
        timeout: GIT_COMMAND_TIMEOUT_MS,
        windowsHide: true,
        maxBuffer: 8 * 1024 * 1024
      });
      for (const ex of input.excludePaths ?? []) {
        try {
          await execFileAsync("git", ["reset", "HEAD", "--", ex], {
            cwd: input.worktreePath,
            timeout: GIT_COMMAND_TIMEOUT_MS,
            windowsHide: true,
            maxBuffer: 8 * 1024 * 1024
          });
        } catch {
          // Path may not be in the index — best effort.
        }
      }
      const commitArgs: string[] = [];
      if (input.authorName !== undefined) {
        commitArgs.push("-c", `user.name=${input.authorName}`);
      }
      if (input.authorEmail !== undefined) {
        commitArgs.push("-c", `user.email=${input.authorEmail}`);
      }
      commitArgs.push("commit", "--allow-empty", "-m", input.message);
      await execFileAsync("git", commitArgs, {
        cwd: input.worktreePath,
        timeout: GIT_COMMAND_TIMEOUT_MS,
        windowsHide: true,
        maxBuffer: 8 * 1024 * 1024
      });
    } catch (error) {
      throw new FleetWorktreeError(
        "commit-lane-output",
        `git add/commit failed in ${input.worktreePath}.`,
        error
      );
    }
  }

  public async mergeLaneIntoIntegration(
    input: MergeLaneIntoIntegrationInput
  ): Promise<void> {
    try {
      await execFileAsync("git", ["checkout", input.integrationBranch], {
        cwd: input.repoRoot,
        timeout: GIT_COMMAND_TIMEOUT_MS,
        windowsHide: true,
        maxBuffer: 8 * 1024 * 1024
      });
      await execFileAsync(
        "git",
        [
          "merge",
          "--no-ff",
          input.laneBranch,
          "-m",
          `fleet: merge lane ${input.laneId} from wave ${input.waveIndex}`
        ],
        {
          cwd: input.repoRoot,
          timeout: GIT_COMMAND_TIMEOUT_MS,
          windowsHide: true,
          maxBuffer: 8 * 1024 * 1024
        }
      );
    } catch (error) {
      throw new FleetWorktreeError(
        "merge-lane",
        `git merge --no-ff ${input.laneBranch} -> ${input.integrationBranch} failed in ${input.repoRoot}.`,
        error
      );
    }
  }

  public async cleanupLaneWorktree(
    input: CleanupLaneWorktreeInput
  ): Promise<void> {
    // Windows file-lock retry: 250ms / 1s / 4s, then fall back to fs.rm + prune.
    const delays = [250, 1000, 4000];
    let lastError: unknown = null;
    for (let attempt = 0; attempt <= delays.length; attempt += 1) {
      try {
        await execFileAsync(
          "git",
          ["worktree", "remove", "--force", input.worktreePath],
          {
            cwd: input.repoRoot,
            timeout: GIT_COMMAND_TIMEOUT_MS,
            windowsHide: true,
            maxBuffer: 8 * 1024 * 1024
          }
        );
        lastError = null;
        break;
      } catch (error) {
        lastError = error;
        if (attempt === delays.length) {
          // Fall through to fs.rm fallback.
          break;
        }
        await sleep(delays[attempt] ?? 250);
      }
    }
    if (lastError !== null) {
      try {
        await rm(input.worktreePath, {
          recursive: true,
          force: true,
          maxRetries: 5,
          retryDelay: 500
        });
        await execFileAsync("git", ["worktree", "prune"], {
          cwd: input.repoRoot,
          timeout: GIT_COMMAND_TIMEOUT_MS,
          windowsHide: true,
          maxBuffer: 8 * 1024 * 1024
        });
      } catch (rmError) {
        throw new FleetWorktreeError(
          "cleanup-lane-worktree",
          `Could not remove worktree at ${input.worktreePath}; last git error: ${
            (lastError as Error).message ?? String(lastError)
          }; fs.rm error: ${(rmError as Error).message ?? String(rmError)}.`,
          rmError
        );
      }
    }
    // Branch deletion is best-effort — the worktree removal already orphaned it.
    try {
      await execFileAsync("git", ["branch", "-D", input.branchName], {
        cwd: input.repoRoot,
        timeout: GIT_COMMAND_TIMEOUT_MS,
        windowsHide: true,
        maxBuffer: 8 * 1024 * 1024
      });
    } catch {
      // The branch may already be gone or never have been registered; not
      // fatal for cleanup. Silenced because the caller never depends on it.
    }
  }
}

function parseNameStatus(stdout: string): readonly WorktreeDiffSummaryFile[] {
  const files: WorktreeDiffSummaryFile[] = [];
  const lines = stdout.split("\n");
  for (const line of lines) {
    const trimmed = line.trim();
    if (trimmed.length === 0) continue;
    // Each line is like "M\tpath/to/file" or "R75\told\tnew" for renames.
    const parts = trimmed.split(/\t+/u);
    const status = parts[0];
    if (status === undefined) continue;
    const code = status.charAt(0); // 'A' | 'M' | 'D' | 'R' | 'C' | 'T' | ...
    const change: WorktreeDiffSummaryFile["change"] =
      code === "A" ? "added" :
      code === "D" ? "deleted" :
      code === "R" ? "renamed" :
      "modified";
    const path = code === "R" || code === "C"
      ? parts[parts.length - 1] ?? trimmed
      : parts[1] ?? trimmed;
    files.push({ path, change });
  }
  files.sort((a, b) => (a.path < b.path ? -1 : a.path > b.path ? 1 : 0));
  return files;
}

function parsePorcelainStatus(stdout: string): readonly WorktreeDiffSummaryFile[] {
  const files: WorktreeDiffSummaryFile[] = [];
  const lines = stdout.split("\n");
  for (const line of lines) {
    if (line.trim().length === 0) continue;
    const status = line.slice(0, 2);
    const rawPath = line.slice(3).trim();
    if (rawPath.length === 0) continue;
    const code = status.includes("?")
      ? "A"
      : status.includes("D")
        ? "D"
        : status.includes("R")
          ? "R"
          : status.includes("A")
            ? "A"
            : "M";
    const change: WorktreeDiffSummaryFile["change"] =
      code === "A" ? "added" :
      code === "D" ? "deleted" :
      code === "R" ? "renamed" :
      "modified";
    const path = code === "R"
      ? rawPath.split(" -> ").at(-1) ?? rawPath
      : rawPath;
    files.push({ path, change });
  }
  files.sort((a, b) => (a.path < b.path ? -1 : a.path > b.path ? 1 : 0));
  return files;
}

function parseShortstat(stdout: string): { insertions: number; deletions: number } {
  // Example: " 3 files changed, 42 insertions(+), 1 deletion(-)"
  const insertionsMatch = /(\d+)\s+insertion/u.exec(stdout);
  const deletionsMatch = /(\d+)\s+deletion/u.exec(stdout);
  return {
    insertions: insertionsMatch !== null ? Number.parseInt(insertionsMatch[1] ?? "0", 10) : 0,
    deletions: deletionsMatch !== null ? Number.parseInt(deletionsMatch[1] ?? "0", 10) : 0
  };
}

async function countUntrackedInsertions(
  worktreePath: string,
  stdout: string
): Promise<number> {
  const files = stdout
    .split("\n")
    .map((line) => line.trim())
    .filter((line) => line.length > 0);
  let total = 0;
  for (const file of files) {
    try {
      const content = await readFile(path.join(worktreePath, file), "utf8");
      if (content.length === 0) continue;
      const lineBreaks = content.match(/\r\n|\r|\n/gu)?.length ?? 0;
      total += lineBreaks + (content.endsWith("\n") || content.endsWith("\r") ? 0 : 1);
    } catch {
      // Untracked files can disappear between status and summary. Keep the
      // preview best-effort; the merge sweep remains authoritative.
    }
  }
  return total;
}

function parseGitignorePatterns(content: string): readonly string[] {
  return content
    .split("\n")
    .map((line) => line.trim())
    .filter((line) => line.length > 0 && !line.startsWith("#"));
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

/**
 * Pull a useful one-line message out of an unknown caught error. Prefers
 * Node's `execFile` rejection shape (.stderr) since git failures land
 * there, falls back to .message, last-resort String(error).
 */
function extractUnderlyingMessage(err: unknown): string {
  if (err === null || err === undefined) return "";
  const obj = err as { stderr?: unknown; message?: unknown };
  const stderr = typeof obj.stderr === "string" ? obj.stderr.trim() : "";
  if (stderr.length > 0) return stderr.split(/\r?\n/u).join(" | ");
  if (typeof obj.message === "string") return obj.message;
  return String(err);
}
