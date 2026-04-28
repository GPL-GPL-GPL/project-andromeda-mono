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
