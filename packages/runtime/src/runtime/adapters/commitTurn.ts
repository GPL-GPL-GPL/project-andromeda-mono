import { execFile } from "node:child_process";
import { promisify } from "node:util";

const execFileAsync = promisify(execFile);

const GIT_COMMAND_TIMEOUT_MS = 15_000;
const COMMIT_MESSAGE_TEXT_MAX = 200;

export interface CommitTurnInput {
  readonly worktreePath: string;
  /**
   * Last assistant text from the turn that's about to be committed. Becomes
   * the body of the commit message (truncated to ~200 chars). When `null`
   * the body is omitted; the subject line still describes the file change.
   */
  readonly assistantText: string | null;
  /**
   * ISO timestamp used in the commit subject. Test fixtures inject a stable
   * value; production passes `new Date().toISOString()`.
   */
  readonly timestamp: string;
  /**
   * Test seam — defaults to Node's promisified `execFile`. Tests inject a
   * mock that records calls + returns canned stdout/stderr.
   */
  readonly exec?: typeof execFileAsync;
}

export type CommitTurnResult =
  | { readonly committed: false }
  | {
      readonly committed: true;
      readonly sha: string;
      readonly fileCount: number;
      readonly filePaths: readonly string[];
    };

/**
 * Commit any uncommitted file changes in the agent's worktree as a single
 * "mission turn @ <timestamp>" commit. No-ops cleanly when the worktree
 * has nothing to commit (read-only turns). Throws on git errors so the
 * caller can audit a blocker; the mission keeps running either way.
 *
 * `--no-verify` skips pre-commit hooks (lint/secret-scan), and
 * `--no-gpg-sign` skips signing prompts. Both are required for
 * unattended execution. The user's eventual `Merge into <project-branch>`
 * does NOT bypass hooks; only the agent's per-turn commits do.
 */
export async function commitTurn(input: CommitTurnInput): Promise<CommitTurnResult> {
  const exec = input.exec ?? execFileAsync;
  const cwd = input.worktreePath;

  const status = await exec("git", ["status", "--porcelain"], {
    cwd,
    timeout: GIT_COMMAND_TIMEOUT_MS,
    windowsHide: true
  });
  const statusOutput = String(status.stdout ?? "");
  if (statusOutput.trim().length === 0) {
    return { committed: false };
  }

  const filePaths = parseStatusFiles(statusOutput);

  await exec("git", ["add", "-A"], {
    cwd,
    timeout: GIT_COMMAND_TIMEOUT_MS,
    windowsHide: true
  });

  const message = buildCommitMessage({
    timestamp: input.timestamp,
    filePaths,
    assistantText: input.assistantText
  });

  await exec(
    "git",
    ["commit", "-m", message, "--no-verify", "--no-gpg-sign"],
    {
      cwd,
      timeout: GIT_COMMAND_TIMEOUT_MS,
      windowsHide: true
    }
  );

  const rev = await exec("git", ["rev-parse", "HEAD"], {
    cwd,
    timeout: GIT_COMMAND_TIMEOUT_MS,
    windowsHide: true
  });
  const sha = String(rev.stdout ?? "").trim();

  return {
    committed: true,
    sha,
    fileCount: filePaths.length,
    filePaths
  };
}

/**
 * Parse `git status --porcelain` into a flat list of paths. The format is
 * `XY <path>` per line; we drop the two-char status prefix and the leading
 * space. Renames `R  old -> new` are reduced to `new` since that's the
 * destination path that exists in the working tree.
 */
function parseStatusFiles(stdout: string): readonly string[] {
  const paths: string[] = [];
  for (const line of stdout.split(/\r?\n/)) {
    if (line.length < 4) continue;
    const rest = line.slice(3);
    const arrowIndex = rest.indexOf(" -> ");
    if (arrowIndex >= 0) {
      paths.push(rest.slice(arrowIndex + 4));
    } else {
      paths.push(rest);
    }
  }
  return paths;
}

interface CommitMessageInput {
  readonly timestamp: string;
  readonly filePaths: readonly string[];
  readonly assistantText: string | null;
}

function buildCommitMessage(input: CommitMessageInput): string {
  const fileCount = input.filePaths.length;
  const subject = `mission turn @ ${input.timestamp}`;
  const previewPaths = input.filePaths.slice(0, 3).join(", ");
  const previewSuffix = fileCount > 3 ? `, +${fileCount - 3} more` : "";
  const fileLine = `${fileCount} file${fileCount === 1 ? "" : "s"}: ${previewPaths}${previewSuffix}`;

  const sections: string[] = [subject, "", fileLine];
  if (input.assistantText !== null && input.assistantText.trim().length > 0) {
    sections.push("");
    sections.push(truncate(input.assistantText.trim(), COMMIT_MESSAGE_TEXT_MAX));
  }
  return sections.join("\n");
}

function truncate(text: string, max: number): string {
  if (text.length <= max) return text;
  return `${text.slice(0, max - 1)}…`;
}
