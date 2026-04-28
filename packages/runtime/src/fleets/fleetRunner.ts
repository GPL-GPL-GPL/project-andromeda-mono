import { execFile } from "node:child_process";
import { mkdir, writeFile } from "node:fs/promises";
import path from "node:path";
import { promisify } from "node:util";

import type {
  AndromedaEvent,
  FleetRun,
  FleetTarget,
  Mission,
  MissionStatus,
  RuntimeAdapter,
  WorkerUnit
} from "@andromeda/shared/domain/types";

import type { MissionStore } from "../missions/missionStore";
import type {
  CleanupLaneWorktreeInput,
  CommitLaneOutputInput,
  CreateIntegrationBranchInput,
  FleetWorktreeOps,
  MergeLaneIntoIntegrationInput,
  PrepareLaneWorktreeInput
} from "../missions/worktreeManager";
import type { RuntimeRegistry } from "../runtime/runtimeRegistry";

import { planWaves } from "./dagPlanner";
import { parseSpecFile } from "./specParser";
import { writeTeamContext } from "./teamContext";
import type { Lane } from "./types";
import {
  runValidationGates as defaultRunValidationGates,
  type ValidationOptions,
  type ValidationResult
} from "./validation";

export type ValidationGatesFn = (
  options: ValidationOptions
) => Promise<readonly ValidationResult[]>;

import type { FleetStore } from "./fleetStore";

const execFileAsync = promisify(execFile);

const ANDROMEDA_HOME_STAR_ID = "andromeda-home";
const TURN_END_MARKER = "__andromedaTurnEnd";
const SESSION_CLOSED_MARKER = "__andromedaSessionClosed";

export interface FleetRunnerDeps {
  readonly missionStore: MissionStore;
  readonly fleetStore: FleetStore;
  readonly worktreeManager: FleetWorktreeOps;
  readonly runtimeRegistry: RuntimeRegistry;
  readonly repoRoot: string;
  /**
   * Optional override for the validation gates step. Defaults to the
   * standard `runValidationGates` (typecheck + color-check, optionally
   * vitest). Tests inject a stub.
   */
  readonly runValidationGates?: ValidationGatesFn;
}

export interface FleetStartOptions {
  readonly forceReset?: boolean;
  readonly keepWorktrees?: boolean;
  readonly maxParallel?: number;
  readonly resumeFromWave?: number;
  readonly only?: readonly string[];
  readonly integrationBranch?: string;
  readonly model?: string;
}

/**
 * Spec input for FleetRunner.start. Either an existing markdown file path,
 * or inline spec markdown that the runner persists to a temp location
 * inside the repo before parsing. The compiler emits the inline variant.
 */
export type FleetSpecInput =
  | { readonly path: string }
  | { readonly content: string; readonly tmpName?: string };

export class FleetRunnerError extends Error {
  public constructor(
    public readonly stage:
      | "parse-spec"
      | "resolve-target"
      | "create-fleet"
      | "lane-spawn"
      | "lane-stream"
      | "validation"
      | "merge"
      | "cleanup",
    message: string,
    cause?: unknown
  ) {
    super(message, cause === undefined ? undefined : { cause });
    this.name = "FleetRunnerError";
  }
}

interface LaneLaunch {
  readonly lane: Lane;
  readonly worktreePath: string;
  readonly branchName: string;
  readonly mission: Mission;
  readonly worker: WorkerUnit;
  readonly adapter: RuntimeAdapter;
}

interface LaneOutcome {
  readonly launch: LaneLaunch;
  /** Final status reached. `awaiting` or `complete` count as success. */
  readonly terminalStatus: MissionStatus;
  readonly success: boolean;
  readonly validationOk: boolean;
  readonly validationStderr?: string;
}

export class FleetRunner {
  private readonly deps: FleetRunnerDeps;
  private readonly validate: ValidationGatesFn;
  private readonly activeRuns = new Map<string, AbortController>();
  private readonly activeWorkers = new Map<string, { adapter: RuntimeAdapter; workerId: string }>();

  public constructor(deps: FleetRunnerDeps) {
    this.deps = deps;
    this.validate = deps.runValidationGates ?? defaultRunValidationGates;
  }

  public async start(
    spec: FleetSpecInput,
    target: FleetTarget,
    opts: FleetStartOptions = {}
  ): Promise<FleetRun> {
    const specPath = await this.resolveSpecPath(spec);
    const lanes = await this.parseSafe(specPath);
    const waves = planWaves(lanes);
    const targetStarId = this.resolveTarget(target);

    const baseSha = await this.captureHead();
    const integrationBranch =
      opts.integrationBranch ?? `fleet/run-${formatRunId(new Date())}`;
    await this.deps.worktreeManager.createIntegrationBranch({
      repoRoot: this.deps.repoRoot,
      branchName: integrationBranch,
      baseSha
    });

    const fleet = await this.deps.fleetStore.create({
      specPath,
      integrationBranch,
      baseSha,
      target,
      waves: waves.map((w) => ({
        index: w.index,
        laneIds: w.laneIds,
        missionIds: w.laneIds.map(() => ""),
        merged: false
      }))
    });
    let runState = await this.deps.fleetStore.transition(fleet.id, "running");

    const abortController = new AbortController();
    this.activeRuns.set(runState.id, abortController);

    try {
      const onlySet = opts.only ? new Set(opts.only) : null;
      for (const wave of waves) {
        if (wave.index < (opts.resumeFromWave ?? 0)) continue;
        if (abortController.signal.aborted) break;

        const waveBaseSha = await this.refSha(integrationBranch);
        const lanesInWave = wave.laneIds
          .map((id) => lanes.find((l) => l.id === id))
          .filter((l): l is Lane => Boolean(l))
          .filter((l) => (onlySet === null ? true : onlySet.has(l.id)));

        const launches = await this.launchWave(
          lanesInWave,
          lanes,
          targetStarId,
          waveBaseSha,
          runState.id,
          wave.index,
          opts
        );
        const outcomes = await Promise.all(
          launches.map((launch) => this.driveLaneToTerminal(launch))
        );
        const allOk = outcomes.every((o) => o.success && o.validationOk);

        if (!allOk) {
          runState = await this.deps.fleetStore.transition(runState.id, "failed");
          // Worktrees preserved for inspection on failure.
          return runState;
        }

        // Merge each lane sequentially into the integration branch.
        for (const outcome of outcomes) {
          await this.deps.worktreeManager.commitLaneOutput({
            worktreePath: outcome.launch.worktreePath,
            message: `lane ${outcome.launch.lane.id}: ${outcome.launch.lane.title}`,
            excludePaths: ["team-context.md"]
          });
          await this.deps.worktreeManager.mergeLaneIntoIntegration({
            repoRoot: this.deps.repoRoot,
            laneBranch: outcome.launch.branchName,
            integrationBranch,
            waveIndex: wave.index,
            laneId: outcome.launch.lane.id
          });
        }
        runState = await this.deps.fleetStore.markWaveMerged(runState.id, wave.index);

        if (opts.keepWorktrees !== true) {
          for (const outcome of outcomes) {
            try {
              await this.deps.worktreeManager.cleanupLaneWorktree({
                repoRoot: this.deps.repoRoot,
                worktreePath: outcome.launch.worktreePath,
                branchName: outcome.launch.branchName
              });
            } catch (err) {
              // Cleanup is best-effort once the lane has merged.
              console.error(
                `FleetRunner.cleanup: lane ${outcome.launch.lane.id} cleanup failed`,
                err
              );
            }
          }
        }
      }

      runState = await this.deps.fleetStore.transition(
        runState.id,
        abortController.signal.aborted ? "aborted" : "succeeded"
      );
      return runState;
    } finally {
      this.activeRuns.delete(runState.id);
    }
  }

  public async abortLane(fleetRunId: string, laneId: string): Promise<void> {
    const fleet = await this.deps.fleetStore.get(fleetRunId);
    if (fleet === null) return;
    const wave = fleet.waves.find((w) => w.laneIds.includes(laneId));
    if (wave === undefined) return;
    const idx = wave.laneIds.indexOf(laneId);
    const missionId = wave.missionIds[idx];
    if (!missionId) return;
    const slot = this.activeWorkers.get(missionId);
    if (slot === undefined) return;
    try {
      await slot.adapter.stop(slot.workerId);
    } catch (err) {
      console.error(`FleetRunner.abortLane: adapter.stop failed`, err);
    }
  }

  public async abortRun(fleetRunId: string): Promise<void> {
    const controller = this.activeRuns.get(fleetRunId);
    controller?.abort();

    const fleet = await this.deps.fleetStore.get(fleetRunId);
    if (fleet !== null) {
      for (const missionId of fleet.missionIds) {
        const slot = this.activeWorkers.get(missionId);
        if (slot === undefined) continue;
        try {
          await slot.adapter.stop(slot.workerId);
        } catch (err) {
          console.error(`FleetRunner.abortRun: adapter.stop failed`, err);
        }
      }
    }
  }

  // ---------------------------------------------------------------------------
  // Internal helpers
  // ---------------------------------------------------------------------------

  private async parseSafe(specPath: string): Promise<readonly Lane[]> {
    try {
      return await parseSpecFile(specPath);
    } catch (err) {
      throw new FleetRunnerError(
        "parse-spec",
        `Failed to parse fleet-spec at ${specPath}.`,
        err
      );
    }
  }

  /**
   * Normalize a `FleetSpecInput` into a real path on disk. The `content`
   * variant gets persisted under `.claude/fleets/inline-<ts>.md` (or
   * `tmpName`) so the rest of the runner can treat all specs uniformly.
   */
  private async resolveSpecPath(spec: FleetSpecInput): Promise<string> {
    if ("path" in spec) return spec.path;
    const fleetsDir = path.join(this.deps.repoRoot, ".claude", "fleets");
    await mkdir(fleetsDir, { recursive: true });
    const fileName = spec.tmpName ?? `inline-${formatRunId(new Date())}.md`;
    const target = path.join(fleetsDir, fileName);
    await writeFile(target, spec.content, "utf8");
    return target;
  }

  private resolveTarget(target: FleetTarget): string {
    switch (target.kind) {
      case "home":
        return ANDROMEDA_HOME_STAR_ID;
      case "project":
        return target.starId;
      case "newProject":
        throw new FleetRunnerError(
          "resolve-target",
          "newProject target not implemented in V1"
        );
    }
  }

  private async captureHead(): Promise<string> {
    const { stdout } = await execFileAsync("git", ["rev-parse", "HEAD"], {
      cwd: this.deps.repoRoot,
      timeout: 30_000,
      windowsHide: true,
      maxBuffer: 8 * 1024 * 1024
    });
    return stdout.trim();
  }

  private async refSha(ref: string): Promise<string> {
    const { stdout } = await execFileAsync("git", ["rev-parse", ref], {
      cwd: this.deps.repoRoot,
      timeout: 30_000,
      windowsHide: true,
      maxBuffer: 8 * 1024 * 1024
    });
    return stdout.trim();
  }

  private async launchWave(
    lanesInWave: readonly Lane[],
    allLanes: readonly Lane[],
    targetStarId: string,
    waveBaseSha: string,
    fleetRunId: string,
    waveIndex: number,
    opts: FleetStartOptions
  ): Promise<readonly LaneLaunch[]> {
    const cap = Math.max(1, opts.maxParallel ?? 4);
    const launches: LaneLaunch[] = [];
    for (let i = 0; i < lanesInWave.length; i += cap) {
      const batch = lanesInWave.slice(i, i + cap);
      const batchLaunches = await Promise.all(
        batch.map((lane) =>
          this.launchLane(lane, allLanes, targetStarId, waveBaseSha, fleetRunId, waveIndex)
        )
      );
      launches.push(...batchLaunches);
    }
    return launches;
  }

  private async launchLane(
    lane: Lane,
    allLanes: readonly Lane[],
    targetStarId: string,
    fromSha: string,
    fleetRunId: string,
    waveIndex: number
  ): Promise<LaneLaunch> {
    const prep: PrepareLaneWorktreeInput = {
      repoRoot: this.deps.repoRoot,
      laneId: lane.id,
      fromSha
    };
    const prepared = await this.deps.worktreeManager.prepareLaneWorktree(prep);
    await writeTeamContext(
      lane,
      allLanes.filter((l) => l.id !== lane.id),
      prepared.worktreePath
    );

    const mission = await this.deps.missionStore.create({
      targetStarId,
      prompt: buildLanePrompt(lane),
      runtime: "andromeda-agent",
      role: "implementer",
      sandboxMode: "workspace-write",
      worktreePath: prepared.worktreePath,
      fleetRunId,
      laneId: lane.id,
      waveIndex
    });
    await this.deps.missionStore.transition(mission.id, "planned");
    const running = await this.deps.missionStore.transition(mission.id, "running");
    await this.deps.fleetStore.recordMissionForLane(
      fleetRunId,
      waveIndex,
      lane.id,
      mission.id
    );

    const adapter = this.deps.runtimeRegistry.get("andromeda-agent");
    let worker: WorkerUnit;
    try {
      worker = await adapter.spawn(running);
    } catch (err) {
      await this.deps.missionStore.transition(mission.id, "blocked");
      throw new FleetRunnerError(
        "lane-spawn",
        `Failed to spawn lane ${lane.id} (mission ${mission.id}).`,
        err
      );
    }
    this.activeWorkers.set(mission.id, { adapter, workerId: worker.id });
    return {
      lane,
      worktreePath: prepared.worktreePath,
      branchName: prepared.branchName,
      mission: running,
      worker,
      adapter
    };
  }

  private async driveLaneToTerminal(launch: LaneLaunch): Promise<LaneOutcome> {
    const terminal = await this.consumeStreamUntilTerminal(launch);
    this.activeWorkers.delete(launch.mission.id);

    const success = terminal === "awaiting" || terminal === "complete";
    let validationOk = true;
    let validationStderr: string | undefined;
    if (success) {
      const gates = await this.validate({
        worktreePath: launch.worktreePath,
        runTests: false
      });
      const failed = gates.find((g) => !g.ok);
      if (failed !== undefined) {
        validationOk = false;
        validationStderr = failed.stderr || failed.stdout;
      }
    }
    return {
      launch,
      terminalStatus: terminal,
      success,
      validationOk,
      ...(validationStderr !== undefined ? { validationStderr } : {})
    };
  }

  /**
   * Iterate the adapter's per-worker event stream until we see a terminal
   * marker (turn-end or session-closed) or the stream ends. Drive
   * MissionStore transitions as we go so downstream subscribers (renderer
   * via missionStore.onTransition) see live updates.
   *
   * Mirrors the markers + transition rules from missionIpc.watchStream but
   * runs in-process inside FleetRunner since fleet missions don't go
   * through the mission:start IPC flow that owns watchStream today.
   */
  private async consumeStreamUntilTerminal(launch: LaneLaunch): Promise<MissionStatus> {
    const stream = launch.adapter.streamEvents(launch.worker.id) as AsyncIterable<AndromedaEvent>;
    let terminal: MissionStatus | null = null;
    try {
      for await (const event of stream) {
        if (event.kind !== "telemetry") continue;
        const payload = event.payload as Record<string, unknown>;
        if (payload[TURN_END_MARKER] === true) {
          terminal = await this.safeTransition(launch.mission.id, "awaiting");
          break;
        }
        if (payload[SESSION_CLOSED_MARKER] === true) {
          terminal = await this.safeTransition(launch.mission.id, "complete");
          break;
        }
      }
    } catch (err) {
      console.error(
        `FleetRunner.stream: lane ${launch.lane.id} stream errored`,
        err
      );
      terminal = await this.safeTransition(launch.mission.id, "blocked");
    }
    if (terminal === null) {
      // Stream ended with no terminal marker — treat as complete (the
      // adapter closed cleanly after end_turn without emitting the marker).
      terminal = await this.safeTransition(launch.mission.id, "awaiting");
    }
    return terminal;
  }

  private async safeTransition(
    missionId: string,
    next: MissionStatus
  ): Promise<MissionStatus> {
    try {
      const updated = await this.deps.missionStore.transition(missionId, next);
      return updated.status;
    } catch {
      // Illegal-from-current — return the existing status best effort.
      const existing = await this.deps.missionStore.get(missionId);
      return existing?.status ?? next;
    }
  }
}

function buildLanePrompt(lane: Lane): string {
  return [
    `You are executing **${lane.title}** of a multi-lane parallel fleet deployment.`,
    "",
    "Read `./team-context.md` first - it lists every sibling lane's owned paths",
    "and any soft/hard dependency relationships. Then read the agent brief below",
    "and execute it.",
    "",
    "---",
    "",
    "## Agent brief",
    "",
    lane.agentBrief.trim(),
    "",
    "---",
    "",
    "When you have completed the lane's work, exit. The orchestrator will commit",
    "and validate."
  ].join("\n");
}

function formatRunId(d: Date): string {
  const pad = (n: number): string => String(n).padStart(2, "0");
  return (
    `${d.getFullYear()}${pad(d.getMonth() + 1)}${pad(d.getDate())}` +
    `-${pad(d.getHours())}${pad(d.getMinutes())}${pad(d.getSeconds())}`
  );
}
