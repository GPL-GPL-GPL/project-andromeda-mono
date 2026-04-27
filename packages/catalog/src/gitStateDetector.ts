import { execFile } from "node:child_process";
import { stat } from "node:fs/promises";
import path from "node:path";
import { promisify } from "node:util";

import type { GitState } from "@andromeda/shared/domain/types";

const execFileAsync = promisify(execFile);

/**
 * Maximum git invocation duration (ms). Beyond this we treat the directory as
 * non-git rather than blocking the catalog scan.
 */
const GIT_COMMAND_TIMEOUT_MS = 5000;

const EMPTY_GIT_STATE: GitState = Object.freeze({
  branch: null,
  remoteUrl: null,
  hasUncommittedChanges: false,
  aheadBy: 0,
  behindBy: 0
});

export interface GitStateDetector {
  detect(absoluteProjectPath: string): Promise<GitState>;
}

class ChildProcessGitStateDetector implements GitStateDetector {
  public async detect(absoluteProjectPath: string): Promise<GitState> {
    const isGitRepository = await this.isGitDirectory(absoluteProjectPath);
    if (!isGitRepository) {
      return EMPTY_GIT_STATE;
    }

    const [branch, remoteUrl, hasUncommittedChanges, { aheadBy, behindBy }] = await Promise.all([
      this.readBranch(absoluteProjectPath),
      this.readRemoteUrl(absoluteProjectPath),
      this.readDirtyFlag(absoluteProjectPath),
      this.readAheadBehind(absoluteProjectPath)
    ]);

    return {
      branch,
      remoteUrl,
      hasUncommittedChanges,
      aheadBy,
      behindBy
    };
  }

  private async isGitDirectory(absoluteProjectPath: string): Promise<boolean> {
    const dotGitPath = path.join(absoluteProjectPath, ".git");
    try {
      const stats = await stat(dotGitPath);
      // `.git` is normally a directory; in worktrees it is a file pointing at
      // the gitdir. Either form qualifies as "git managed".
      return stats.isDirectory() || stats.isFile();
    } catch {
      return false;
    }
  }

  private async runGit(
    absoluteProjectPath: string,
    args: readonly string[]
  ): Promise<string | null> {
    try {
      const { stdout } = await execFileAsync("git", args as string[], {
        cwd: absoluteProjectPath,
        timeout: GIT_COMMAND_TIMEOUT_MS,
        windowsHide: true,
        maxBuffer: 8 * 1024 * 1024
      });
      return stdout;
    } catch (error) {
      console.error(
        `gitStateDetector: git ${args.join(" ")} failed in ${absoluteProjectPath}`,
        error
      );
      return null;
    }
  }

  private async readBranch(absoluteProjectPath: string): Promise<string | null> {
    const output = await this.runGit(absoluteProjectPath, ["rev-parse", "--abbrev-ref", "HEAD"]);
    if (output === null) {
      return null;
    }
    const trimmed = output.trim();
    if (trimmed.length === 0) {
      return null;
    }
    // `HEAD` is git's marker for detached state — surface as null.
    if (trimmed === "HEAD") {
      return null;
    }
    return trimmed;
  }

  private async readRemoteUrl(absoluteProjectPath: string): Promise<string | null> {
    const output = await this.runGit(absoluteProjectPath, [
      "config",
      "--get",
      "remote.origin.url"
    ]);
    if (output === null) {
      return null;
    }
    const trimmed = output.trim();
    return trimmed.length === 0 ? null : trimmed;
  }

  private async readDirtyFlag(absoluteProjectPath: string): Promise<boolean> {
    const output = await this.runGit(absoluteProjectPath, ["status", "--porcelain"]);
    if (output === null) {
      return false;
    }
    return output.trim().length > 0;
  }

  private async readAheadBehind(
    absoluteProjectPath: string
  ): Promise<{ aheadBy: number; behindBy: number }> {
    // `rev-list --left-right --count <upstream>...HEAD` is the canonical
    // ahead/behind comparison; falls back to zeros if no upstream is set.
    const output = await this.runGit(absoluteProjectPath, [
      "rev-list",
      "--left-right",
      "--count",
      "@{upstream}...HEAD"
    ]);
    if (output === null) {
      return { aheadBy: 0, behindBy: 0 };
    }

    const trimmed = output.trim();
    const parts = trimmed.split(/\s+/);
    if (parts.length !== 2) {
      return { aheadBy: 0, behindBy: 0 };
    }

    const [behindRaw, aheadRaw] = parts;
    const behindBy = behindRaw !== undefined ? Number.parseInt(behindRaw, 10) : Number.NaN;
    const aheadBy = aheadRaw !== undefined ? Number.parseInt(aheadRaw, 10) : Number.NaN;

    return {
      aheadBy: Number.isFinite(aheadBy) ? aheadBy : 0,
      behindBy: Number.isFinite(behindBy) ? behindBy : 0
    };
  }
}

export function createGitStateDetector(): GitStateDetector {
  return new ChildProcessGitStateDetector();
}
