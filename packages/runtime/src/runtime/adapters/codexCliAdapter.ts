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

const BINARY_NAME = "codex";
const LOG_SCOPE = "codex-cli";

/**
 * Codex CLI runtime adapter.
 *
 * Detection plan (phase 3 implementation):
 * - Binary lookup: `where codex` (Windows) / `which codex` (POSIX). Surface `null` from `detect()`
 *   when the binary is missing.
 * - Version probe: spawn `codex --version`; parse semver; record alongside capabilities.
 * - Capability probe: inspect `codex --help` for sandbox-mode flags before reporting
 *   `supportsArtifactCollection` / `supportsCostEstimation`.
 * - Failure mode: any probe failure or non-zero exit returns `null` from `detect()`.
 *
 * Worktree support: yes — Codex CLI runs against a working directory we own.
 *
 * Spawn args: `--json` (Codex CLI streaming-JSON mode). PROVISIONAL — `codex --help`
 * was not re-verified in this round; the `--json` flag is the documented streaming
 * form per Codex CLI docs available at the time of writing. If a future codex
 * release renames the flag, the adjustment is local to {@link buildCodexArgs}.
 */
export class CodexCliAdapter implements RuntimeAdapter {
  public readonly id = "codex-cli" as const;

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
      args: buildCodexArgs(),
      mission,
      cwd,
      provider: "openai",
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
export function buildCodexArgs(): readonly string[] {
  return ["--json"];
}
