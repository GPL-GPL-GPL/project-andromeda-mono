import { spawn } from "node:child_process";
import { rm } from "node:fs/promises";
import path from "node:path";

interface GitResult {
  readonly stdout: string;
  readonly stderr: string;
  readonly exitCode: number;
}

export interface WorktreeManagerOptions {
  readonly repoRoot: string;
  readonly worktreeRoot?: string;
  readonly forceReset?: boolean;
}

export interface PreparedLane {
  readonly laneId: string;
  readonly worktreePath: string;
  readonly branchName: string;
}

export class WorktreeManager {
  readonly repoRoot: string;
  readonly worktreeRoot: string;
  readonly forceReset: boolean;
  private baseSha: string | null = null;

  constructor(options: WorktreeManagerOptions) {
    this.repoRoot = options.repoRoot;
    this.worktreeRoot =
      options.worktreeRoot ?? path.join(options.repoRoot, ".claude", "worktrees");
    this.forceReset = options.forceReset ?? false;
  }

  async captureBaseSha(): Promise<string> {
    if (this.baseSha) return this.baseSha;
    const r = await git(["rev-parse", "HEAD"], this.repoRoot);
    if (r.exitCode !== 0) {
      throw new Error(`git rev-parse HEAD failed: ${r.stderr}`);
    }
    this.baseSha = r.stdout.trim();
    return this.baseSha;
  }

  async prepareLane(laneId: string, fromSha?: string): Promise<PreparedLane> {
    await this.captureBaseSha();
    const worktreePath = this.worktreePathFor(laneId);
    const branchName = `agent/lane-${laneId}`;

    const existing = await this.findExistingWorktree(worktreePath);
    if (existing) {
      if (!this.forceReset) {
        throw new Error(
          `Worktree already exists at ${worktreePath}. Re-run with --force-reset to nuke it.`
        );
      }
      await this.removeWorktree(worktreePath);
      await git(["branch", "-D", branchName], this.repoRoot);
    }

    const startSha = fromSha ?? (this.baseSha as string);
    const addRes = await git(
      ["worktree", "add", "-b", branchName, worktreePath, startSha],
      this.repoRoot
    );
    if (addRes.exitCode !== 0) {
      throw new Error(
        `git worktree add failed for lane ${laneId}: ${addRes.stderr || addRes.stdout}`
      );
    }

    return { laneId, worktreePath, branchName };
  }

  async resolveBranchHead(branchName: string): Promise<string> {
    const r = await git(["rev-parse", branchName], this.repoRoot);
    if (r.exitCode !== 0) {
      throw new Error(
        `Failed to resolve HEAD of branch ${branchName}: ${r.stderr || r.stdout}`
      );
    }
    return r.stdout.trim();
  }

  async commitLaneOutput(prepared: PreparedLane, message: string): Promise<void> {
    const addRes = await git(["add", "-A"], prepared.worktreePath);
    if (addRes.exitCode !== 0) {
      throw new Error(`git add -A failed: ${addRes.stderr}`);
    }
    const commitRes = await git(
      ["commit", "--allow-empty", "-m", message],
      prepared.worktreePath
    );
    if (commitRes.exitCode !== 0) {
      throw new Error(`git commit failed: ${commitRes.stderr || commitRes.stdout}`);
    }
  }

  async createIntegrationBranch(name: string): Promise<void> {
    const baseSha = await this.captureBaseSha();
    const r = await git(["branch", "-f", name, baseSha], this.repoRoot);
    if (r.exitCode !== 0) {
      throw new Error(`Failed to create integration branch ${name}: ${r.stderr}`);
    }
    const co = await git(["checkout", name], this.repoRoot);
    if (co.exitCode !== 0) {
      throw new Error(`Failed to checkout integration branch ${name}: ${co.stderr}`);
    }
  }

  async mergeLaneIntoIntegration(
    prepared: PreparedLane,
    waveIndex: number
  ): Promise<void> {
    const r = await git(
      [
        "merge",
        "--no-ff",
        prepared.branchName,
        "-m",
        `deployer: merge lane ${prepared.laneId} from wave ${waveIndex}`
      ],
      this.repoRoot
    );
    if (r.exitCode !== 0) {
      throw new Error(
        `Merge of ${prepared.branchName} failed: ${r.stderr || r.stdout}`
      );
    }
  }

  async cleanupLane(prepared: PreparedLane): Promise<void> {
    await this.removeWorktree(prepared.worktreePath);
  }

  private worktreePathFor(laneId: string): string {
    return path.join(this.worktreeRoot, `lane-${laneId}`);
  }

  private async findExistingWorktree(targetPath: string): Promise<boolean> {
    const r = await git(["worktree", "list", "--porcelain"], this.repoRoot);
    if (r.exitCode !== 0) return false;
    const normalized = path.resolve(targetPath).toLowerCase();
    for (const line of r.stdout.split(/\r?\n/u)) {
      if (line.startsWith("worktree ")) {
        const p = line.slice("worktree ".length).trim();
        if (path.resolve(p).toLowerCase() === normalized) {
          return true;
        }
      }
    }
    return false;
  }

  private async removeWorktree(worktreePath: string): Promise<void> {
    const delays = [250, 1000, 4000];
    for (let attempt = 0; attempt <= delays.length; attempt += 1) {
      const r = await git(
        ["worktree", "remove", "--force", worktreePath],
        this.repoRoot
      );
      if (r.exitCode === 0) return;
      if (attempt === delays.length) {
        try {
          await rm(worktreePath, {
            recursive: true,
            force: true,
            maxRetries: 5,
            retryDelay: 500
          });
          await git(["worktree", "prune"], this.repoRoot);
          return;
        } catch (err) {
          throw new Error(
            `Could not remove worktree at ${worktreePath}: ${(err as Error).message}. Last git stderr: ${r.stderr}`
          );
        }
      }
      const delay = delays[attempt] ?? 250;
      await sleep(delay);
    }
  }
}

function git(args: readonly string[], cwd: string): Promise<GitResult> {
  return new Promise((resolve) => {
    const child = spawn("git", args, { cwd, shell: false });
    let stdout = "";
    let stderr = "";
    child.stdout.on("data", (b: Buffer) => {
      stdout += b.toString("utf8");
    });
    child.stderr.on("data", (b: Buffer) => {
      stderr += b.toString("utf8");
    });
    child.on("close", (code) => {
      resolve({ stdout, stderr, exitCode: code ?? -1 });
    });
    child.on("error", (err) => {
      resolve({ stdout, stderr: stderr + err.message, exitCode: -1 });
    });
  });
}

function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}
