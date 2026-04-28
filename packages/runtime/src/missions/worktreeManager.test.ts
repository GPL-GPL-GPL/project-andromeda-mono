import { execFile } from "node:child_process";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { promisify } from "node:util";

import { afterEach, describe, expect, it } from "vitest";

import type { FilesystemRealm } from "@andromeda/shared/domain/types";

import { FilesystemWorktreeManager, type ProjectPathResolver } from "./worktreeManager";

const execFileAsync = promisify(execFile);

const tempRoots: string[] = [];

afterEach(async () => {
  for (const root of tempRoots.splice(0)) {
    await rm(root, { recursive: true, force: true });
  }
});

describe("FilesystemWorktreeManager.summarizeDiff", () => {
  it("reports pending mission-worktree files separately from committed branch changes", async () => {
    const root = await makeTempRoot();
    const projectPath = path.join(root, "projects", "sample-project");
    await initializeProject(projectPath);

    const resolver = {
      resolveRealmPath(_realm: FilesystemRealm, ...segments: readonly string[]): string {
        return path.join(root, "app-data", "mission-worktree", ...segments);
      }
    };
    const projectPathResolver: ProjectPathResolver = {
      async resolveProjectPath() {
        return {
          projectId: "project-1",
          projectName: "sample-project",
          absolutePath: projectPath
        };
      }
    };
    const manager = new FilesystemWorktreeManager(resolver, projectPathResolver);
    const allocation = await manager.allocate("mission-1");

    await writeFile(path.join(allocation.path, "tracked.txt"), "base\nagent edit\n", "utf8");
    await writeFile(path.join(allocation.path, "new-file.txt"), "new from agent\n", "utf8");

    const summary = await manager.summarizeDiff("mission-1");

    expect(summary.changedFiles).toEqual([]);
    expect(summary.worktreeHasUncommittedChanges).toBe(true);
    expect(summary.pendingWorktreeFiles).toEqual([
      { path: "new-file.txt", change: "added" },
      { path: "tracked.txt", change: "modified" }
    ]);
    expect(summary.insertions).toBeGreaterThan(0);
  });
});

async function makeTempRoot(): Promise<string> {
  const root = await mkdtemp(path.join(tmpdir(), "andromeda-worktree-manager-"));
  tempRoots.push(root);
  return root;
}

async function initializeProject(projectPath: string): Promise<void> {
  await runGit(projectPath, ["init"], { createCwd: true });
  await writeFile(path.join(projectPath, "tracked.txt"), "base\n", "utf8");
  await runGit(projectPath, ["add", "-A"]);
  await runGit(projectPath, [
    "-c",
    "user.name=Andromeda Test",
    "-c",
    "user.email=andromeda@example.invalid",
    "commit",
    "-m",
    "initial"
  ]);
}

async function runGit(
  cwd: string,
  args: readonly string[],
  options: { readonly createCwd?: boolean } = {}
): Promise<void> {
  if (options.createCwd === true) {
    await import("node:fs/promises").then((fs) => fs.mkdir(cwd, { recursive: true }));
  }
  await execFileAsync("git", [...args], {
    cwd,
    timeout: 30_000,
    windowsHide: true,
    maxBuffer: 8 * 1024 * 1024
  });
}

describe("FilesystemWorktreeManager fleet methods", () => {
  // The fleet ops are repo-scoped and do not consult the resolver /
  // projectPathResolver; stub implementations are sufficient.
  function makeManager(): FilesystemWorktreeManager {
    return new FilesystemWorktreeManager(
      {
        resolveRealmPath(_realm, ...segments) {
          return path.join(tmpdir(), "fleet-stub", ...segments);
        }
      },
      { async resolveProjectPath() { return null; } }
    );
  }

  async function captureSha(repoRoot: string): Promise<string> {
    const { stdout } = await execFileAsync("git", ["rev-parse", "HEAD"], {
      cwd: repoRoot,
      timeout: 30_000,
      windowsHide: true,
      maxBuffer: 8 * 1024 * 1024
    });
    return stdout.trim();
  }

  it("createIntegrationBranch creates and checks out a branch at the given SHA", async () => {
    const root = await makeTempRoot();
    const repo = path.join(root, "repo");
    await initializeProject(repo);
    const baseSha = await captureSha(repo);
    const manager = makeManager();

    await manager.createIntegrationBranch({
      repoRoot: repo,
      branchName: "fleet/run-test",
      baseSha
    });

    const { stdout } = await execFileAsync("git", ["rev-parse", "--abbrev-ref", "HEAD"], {
      cwd: repo,
      timeout: 30_000,
      windowsHide: true,
      maxBuffer: 8 * 1024 * 1024
    });
    expect(stdout.trim()).toBe("fleet/run-test");
  });

  it("prepareLaneWorktree forks a worktree at the given SHA on a new lane branch", async () => {
    const root = await makeTempRoot();
    const repo = path.join(root, "repo");
    await initializeProject(repo);
    const baseSha = await captureSha(repo);
    const manager = makeManager();

    const result = await manager.prepareLaneWorktree({
      repoRoot: repo,
      laneId: "L1",
      fromSha: baseSha
    });

    expect(result.branchName).toBe("agent/lane-L1");
    expect(result.worktreePath).toContain(path.join(".claude", "worktrees", "lane-L1"));
    // Worktree HEAD must equal the source SHA.
    const { stdout } = await execFileAsync("git", ["rev-parse", "HEAD"], {
      cwd: result.worktreePath,
      timeout: 30_000,
      windowsHide: true,
      maxBuffer: 8 * 1024 * 1024
    });
    expect(stdout.trim()).toBe(baseSha);
  });

  it("commitLaneOutput stages everything and produces a (possibly empty) commit", async () => {
    const root = await makeTempRoot();
    const repo = path.join(root, "repo");
    await initializeProject(repo);
    const baseSha = await captureSha(repo);
    const manager = makeManager();

    const lane = await manager.prepareLaneWorktree({
      repoRoot: repo,
      laneId: "L2",
      fromSha: baseSha
    });
    await writeFile(path.join(lane.worktreePath, "new.txt"), "hi\n", "utf8");

    await manager.commitLaneOutput({
      worktreePath: lane.worktreePath,
      message: "lane L2 work",
      authorName: "Andromeda Test",
      authorEmail: "andromeda@example.invalid"
    });

    const { stdout: log } = await execFileAsync("git", ["log", "--oneline", "-1"], {
      cwd: lane.worktreePath,
      timeout: 30_000,
      windowsHide: true,
      maxBuffer: 8 * 1024 * 1024
    });
    expect(log).toContain("lane L2 work");
  });

  it("mergeLaneIntoIntegration brings the lane branch into integration with --no-ff", async () => {
    const root = await makeTempRoot();
    const repo = path.join(root, "repo");
    await initializeProject(repo);
    const baseSha = await captureSha(repo);
    const manager = makeManager();

    await manager.createIntegrationBranch({
      repoRoot: repo,
      branchName: "fleet/run-merge",
      baseSha
    });
    const lane = await manager.prepareLaneWorktree({
      repoRoot: repo,
      laneId: "L3",
      fromSha: baseSha
    });
    await writeFile(path.join(lane.worktreePath, "feature.txt"), "feature\n", "utf8");
    await manager.commitLaneOutput({
      worktreePath: lane.worktreePath,
      message: "lane L3 feature",
      authorName: "Andromeda Test",
      authorEmail: "andromeda@example.invalid"
    });

    await manager.mergeLaneIntoIntegration({
      repoRoot: repo,
      laneBranch: lane.branchName,
      integrationBranch: "fleet/run-merge",
      waveIndex: 0,
      laneId: "L3"
    });

    const { stdout: log } = await execFileAsync("git", ["log", "--oneline", "-2"], {
      cwd: repo,
      timeout: 30_000,
      windowsHide: true,
      maxBuffer: 8 * 1024 * 1024
    });
    expect(log).toContain("fleet: merge lane L3 from wave 0");
  });

  it("cleanupLaneWorktree removes the worktree and best-effort deletes the branch", async () => {
    const root = await makeTempRoot();
    const repo = path.join(root, "repo");
    await initializeProject(repo);
    const baseSha = await captureSha(repo);
    const manager = makeManager();
    const lane = await manager.prepareLaneWorktree({
      repoRoot: repo,
      laneId: "L4",
      fromSha: baseSha
    });

    await manager.cleanupLaneWorktree({
      repoRoot: repo,
      worktreePath: lane.worktreePath,
      branchName: lane.branchName
    });

    // Worktree directory must be gone.
    const fs = await import("node:fs/promises");
    await expect(fs.stat(lane.worktreePath)).rejects.toThrow();
    // Branch must be gone (rev-parse should fail).
    await expect(
      execFileAsync("git", ["rev-parse", lane.branchName], {
        cwd: repo,
        timeout: 30_000,
        windowsHide: true,
        maxBuffer: 8 * 1024 * 1024
      })
    ).rejects.toThrow();
  });
});
