import type {
  AndromedaEvent,
  Mission,
  RuntimeAdapter,
  RuntimeCapabilities,
  WorkerUnit
} from "@andromeda/shared/domain/types";

import {
  collectGitWorktreeArtifacts,
  iterateChildJsonl,
  sendPromptToCli,
  spawnCliWorker,
  stopCliWorker,
  type CliWorkerHandle
} from "./cliProcess";
import { locateBinary, probeVersion } from "./cliProbe";

const BINARY_NAME = "claude";
const LOG_SCOPE = "claude-code-cli";

/**
 * Claude Code CLI runtime adapter.
 *
 * Detection plan (phase 3 implementation):
 * - Binary lookup: `where claude` (Windows) / `which claude` (POSIX). Return `null` if missing.
 * - Version probe: spawn `claude --version`; parse and surface in capabilities metadata.
 * - Capability probe: inspect `claude --help` for streaming-event flags and worktree support.
 * - Failure mode: probe failure or non-zero exit returns `null` from `detect()`.
 *
 * Worktree support: yes — Claude Code CLI runs against a working directory we own.
 *
 * Spawn args: `--print --output-format=stream-json` (non-interactive single-turn
 * with line-delimited JSON). PROVISIONAL — these are the documented flags as of
 * Claude Code CLI 2.x; if a future release renames either, the change is local
 * to {@link buildClaudeArgs}.
 */
export class ClaudeCodeCliAdapter implements RuntimeAdapter {
  public readonly id = "claude-code-cli" as const;

  private readonly handles = new Map<string, CliWorkerHandle>();

  public async detect(): Promise<RuntimeCapabilities | null> {
    const binaryPath = await locateBinary(BINARY_NAME, LOG_SCOPE);

    if (binaryPath === null) {
      return null;
    }

    const versionOk = await probeVersion(binaryPath, LOG_SCOPE);

    if (!versionOk) {
      return null;
    }

    return this.describeCapabilities();
  }

  public async spawn(mission: Mission): Promise<WorkerUnit> {
    const binaryPath = await locateBinary(BINARY_NAME, LOG_SCOPE);
    if (binaryPath === null) {
      throw new Error(`${LOG_SCOPE}: binary "${BINARY_NAME}" not found on PATH`);
    }

    const cwd = mission.worktreePath ?? process.cwd();

    const handle = spawnCliWorker({
      binaryPath,
      args: buildClaudeArgs(),
      mission,
      cwd,
      provider: "anthropic",
      role: mission.role,
      runtime: this.id,
      logScope: LOG_SCOPE
    });

    this.handles.set(handle.worker.id, handle);
    return handle.worker;
  }

  public async stop(workerId: string): Promise<void> {
    const handle = this.handles.get(workerId);
    if (handle === undefined) {
      return;
    }
    await stopCliWorker(handle);
    this.handles.delete(workerId);
  }

  public streamEvents(workerId: string): AsyncIterable<AndromedaEvent> {
    const handle = this.handles.get(workerId);
    if (handle === undefined) {
      throw new Error(`${LOG_SCOPE}: no worker registered for id "${workerId}"`);
    }
    return iterateChildJsonl(handle);
  }

  public async sendPrompt(workerId: string, prompt: string): Promise<void> {
    const handle = this.handles.get(workerId);
    if (handle === undefined) {
      throw new Error(`${LOG_SCOPE}: no worker registered for id "${workerId}"`);
    }
    await sendPromptToCli(handle, prompt);
  }

  public async collectArtifacts(missionId: string): Promise<readonly string[]> {
    for (const handle of this.handles.values()) {
      if (handle.mission.id === missionId) {
        return collectGitWorktreeArtifacts(
          handle.mission.worktreePath ?? process.cwd(),
          LOG_SCOPE
        );
      }
    }
    return [];
  }

  public async estimateCost(_mission: Mission): Promise<number | null> {
    // CLI runtimes do not pre-estimate cost. Cost is derived in Phase 6 from
    // streamed `usage` events via `apiCostAttributor`.
    return null;
  }

  public describeCapabilities(): RuntimeCapabilities {
    return {
      supportsStreaming: true,
      supportsWorktrees: true,
      supportsArtifactCollection: true,
      supportsCostEstimation: true
    };
  }
}

/** Exposed for tests. */
export function buildClaudeArgs(): readonly string[] {
  return ["--print", "--output-format=stream-json"];
}
