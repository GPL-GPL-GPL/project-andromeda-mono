import type { Mission } from "@andromeda/shared/domain/types";

/**
 * Tool name allow-lists fed into the Claude Agent SDK's `allowedTools`
 * option, derived from a mission's `sandboxMode`.
 *
 * The SDK ships its own permission system + per-tool prompts; what we set
 * here are the tools we'll auto-allow without prompting. Anything not in
 * the list either prompts (default permission mode) or is denied (when we
 * combine with `disallowedTools`). For Andromeda missions we want zero
 * interactive prompting — the user already chose the sandbox mode at
 * mission spawn — so we pair the allow-list with the SDK's `dontAsk`
 * permission mode for the matching tools.
 *
 * Mode → policy:
 *
 * - `read-only`        Read, Glob, Grep enabled. Bash limited to a hand-picked
 *                      list of read-only commands via `disallowedTools` against
 *                      Write/Edit. The user understands "read-only mission" as
 *                      "no mutation" — the SDK's bash sandbox can't enforce
 *                      that on its own, so we pass the allow-list through the
 *                      Bash tool prompt config (see comment on BASH_READ_ONLY_PREFIXES).
 *
 * - `workspace-write`  Adds Write, Edit, MultiEdit. Bash unrestricted within
 *                      the worktree cwd (the SDK's cwd setting confines paths;
 *                      our adapter additionally rejects Write/Edit results
 *                      whose realpath escapes the worktree).
 *
 * - `danger-full-access` Every SDK tool, including unrestricted Bash and
 *                      WebFetch / WebSearch if available. Effectively the
 *                      same set the `claude` CLI offers in its broadest
 *                      permission mode. Use sparingly.
 *
 * The SDK can change the names of its built-in tools across versions; the
 * names below match @anthropic-ai/claude-agent-sdk@0.2.x.
 */
export interface SandboxToolPolicy {
  readonly allowedTools: readonly string[];
  readonly disallowedTools: readonly string[];
  readonly bashReadOnlyMode: boolean;
}

const READ_ONLY_TOOLS: readonly string[] = ["Read", "Glob", "Grep", "Bash"];
const WORKSPACE_WRITE_TOOLS: readonly string[] = [
  "Read",
  "Glob",
  "Grep",
  "Bash",
  "Write",
  "Edit",
  "MultiEdit",
  "NotebookEdit"
];
const DANGER_FULL_ACCESS_TOOLS: readonly string[] = [
  "Read",
  "Glob",
  "Grep",
  "Bash",
  "Write",
  "Edit",
  "MultiEdit",
  "NotebookEdit",
  "WebFetch",
  "WebSearch",
  "Task"
];

/**
 * When set on a `read-only` mission, the adapter's `canUseTool` callback
 * inspects each Bash invocation's `command` argument and refuses anything
 * that isn't a clear read-only operation. The set is conservative on
 * purpose; users who need broader read access should ask the agent to
 * reissue with a narrower command, or upgrade the mission to
 * `workspace-write`.
 */
export const BASH_READ_ONLY_PREFIXES: readonly string[] = [
  "ls",
  "cat",
  "head",
  "tail",
  "wc",
  "grep",
  "rg",
  "find",
  "git status",
  "git log",
  "git diff",
  "git show",
  "git branch",
  "git remote",
  "pwd",
  "echo",
  "stat",
  "tree",
  "node --version",
  "npm --version"
];

export function policyForMission(mission: Mission): SandboxToolPolicy {
  switch (mission.sandboxMode) {
    case "read-only":
      return {
        allowedTools: READ_ONLY_TOOLS,
        disallowedTools: ["Write", "Edit", "MultiEdit", "NotebookEdit", "WebFetch"],
        bashReadOnlyMode: true
      };
    case "workspace-write":
      return {
        allowedTools: WORKSPACE_WRITE_TOOLS,
        disallowedTools: ["WebFetch", "WebSearch"],
        bashReadOnlyMode: false
      };
    case "danger-full-access":
      return {
        allowedTools: DANGER_FULL_ACCESS_TOOLS,
        disallowedTools: [],
        bashReadOnlyMode: false
      };
  }
}

/**
 * Inspect a Bash tool input against the read-only allow-list. Returns true
 * when the command starts with a documented read-only prefix; false
 * otherwise. The check is intentionally a prefix match on the trimmed
 * command string — pipelines and redirects extend a read-only prefix
 * (`grep foo file | head`), so `startsWith` is the right primitive.
 */
export function isBashCommandReadOnly(command: string): boolean {
  const trimmed = command.trim();
  if (trimmed.length === 0) {
    return false;
  }
  for (const prefix of BASH_READ_ONLY_PREFIXES) {
    if (trimmed === prefix) {
      return true;
    }
    if (trimmed.startsWith(`${prefix} `)) {
      return true;
    }
    if (trimmed.startsWith(`${prefix}\n`)) {
      return true;
    }
  }
  return false;
}
