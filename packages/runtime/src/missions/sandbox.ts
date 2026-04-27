import path from "node:path";

import type { Mission } from "@andromeda/shared/domain/types";

/**
 * Re-export of the canonical sandbox-mode union from `Mission["sandboxMode"]`.
 * Avoids duplicating the union — adding a new mode in the shared types propagates here.
 */
export type SandboxMode = Mission["sandboxMode"];

export type SandboxActionKind = "read" | "write" | "command" | "network" | "credential";

export interface SandboxAction {
  readonly kind: SandboxActionKind | string;
  readonly path?: string;
  readonly command?: readonly string[];
}

export interface SandboxDecision {
  readonly allowed: boolean;
  readonly mode: SandboxMode;
  readonly flagged?: boolean;
  readonly reason?: string;
}

export interface SandboxEnforcer {
  enforce(mission: Mission, action: SandboxAction): SandboxDecision;
}

export class PolicySandboxEnforcer implements SandboxEnforcer {
  public enforce(mission: Mission, action: SandboxAction): SandboxDecision {
    const mode = mission.sandboxMode;

    if (mode === "danger-full-access") {
      // Full access still flags every decision so the audit log can report which actions
      // executed under elevated permissions for later review.
      return { allowed: true, mode, flagged: true };
    }

    if (mode === "read-only") {
      if (action.kind === "write" || action.kind === "command") {
        return {
          allowed: false,
          mode,
          reason: `read-only sandbox denies action kind "${action.kind}"`
        };
      }
      return { allowed: true, mode };
    }

    // workspace-write
    if (action.kind === "write") {
      const writePath = action.path;
      if (writePath === undefined) {
        return {
          allowed: false,
          mode,
          reason: "workspace-write sandbox requires a path on write actions"
        };
      }
      if (!isPathInsideWorktree(writePath, mission.worktreePath)) {
        return {
          allowed: false,
          mode,
          reason: `workspace-write sandbox denies write outside worktree (${writePath})`
        };
      }
      return { allowed: true, mode };
    }

    if (action.kind === "command") {
      // Commands are always permitted under workspace-write but the safety gate is the
      // authoritative layer for command allow/deny logic; sandbox just guards filesystem scope.
      return { allowed: true, mode };
    }

    return { allowed: true, mode };
  }
}

function isPathInsideWorktree(candidatePath: string, worktreePath: string | null): boolean {
  if (worktreePath === null) {
    return false;
  }
  const normalizedRoot = path.resolve(worktreePath);
  const normalizedCandidate = path.resolve(candidatePath);
  const relative = path.relative(normalizedRoot, normalizedCandidate);
  if (relative === "") {
    // The worktree root itself counts as inside.
    return true;
  }
  return !relative.startsWith("..") && !path.isAbsolute(relative);
}
