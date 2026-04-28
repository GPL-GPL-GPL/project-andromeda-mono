import { execFile } from "node:child_process";
import { mkdir, readFile, writeFile } from "node:fs/promises";
import path from "node:path";
import { promisify } from "node:util";

import type {
  AndromedaEvent,
  FleetRun,
  FleetTarget,
  Mission,
  MissionStatus,
  RuntimeAdapter,
  TelemetryCorrelation,
  WorkerUnit
} from "@andromeda/shared/domain/types";

import type { MissionAuditLog } from "../missions/auditLog";
import type { MissionStore } from "../missions/missionStore";
import type {
  CleanupLaneWorktreeInput,
  CommitLaneOutputInput,
  CreateIntegrationBranchInput,
  FleetWorktreeOps,
  MergeLaneIntoIntegrationInput,
  PrepareLaneWorktreeInput
} from "../missions/worktreeManager";
import {
  AgentSessionService,
  agentSessionStatusToMissionStatus
} from "../runtime/agentSessionService";
import type { RuntimeRegistry } from "../runtime/runtimeRegistry";

import { planWaves } from "./dagPlanner";
import { parseSpecFile } from "./specParser";
import { writeTeamContext } from "./teamContext";
import type { Lane, Wave } from "./types";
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

export interface FleetRunnerDeps {
  readonly missionStore: MissionStore;
  readonly auditLog: MissionAuditLog;
  readonly fleetStore: FleetStore;
  readonly worktreeManager: FleetWorktreeOps;
  readonly runtimeRegistry: RuntimeRegistry;
  readonly repoRoot: string;
  /**
   * Where lane worktrees get materialized. MUST be outside `repoRoot` —
   * if a lane worktree is nested INSIDE the parent repo, git's path-
   * resolution walks up the tree and operations from the lane's cwd
   * silently target the parent's git state instead of the lane's. The
   * agent's per-turn auto-commit then captures the parent's untracked
   * files and lands them on the parent's HEAD branch (= the integration
   * branch), instead of the lane branch. Bug found 2026-04-28 smoke run.
   *
   * Production wires this to <home>/andromeda-worktrees/<repoName>/fleet
   * matching the existing per-mission worktree convention in
   * FilesystemWorktreeManager.computeWorktreeRoot.
   */
  readonly worktreeRoot: string;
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
  /**
   * When true, run typecheck + color-check inside each lane worktree
   * before merging the wave. V1 default is false because git worktrees
   * don't share node_modules with the parent repo, so `npx tsc` and
   * similar commands fail in the worktree even when the agent's output
   * is correct. The agent's per-turn auto-commit + the integration
   * merge step is the V1 source of truth for "did the work land."
   * Re-enable once worktree-aware gates are in place.
   */
  readonly runValidation?: boolean;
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

interface PreparedFleetRun {
  readonly specPath: string;
  readonly lanes: readonly Lane[];
  readonly waves: readonly Wave[];
  readonly target: FleetTarget;
  readonly targetStarId: string;
  readonly startingBranch: string | null;
  readonly baseSha: string;
  readonly integrationBranch: string;
  readonly runValidation: boolean;
  readonly opts: FleetStartOptions;
  readonly runState: FleetRun;
  readonly abortController: AbortController;
  readonly log: (msg: string) => void;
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
    const prepared = await this.prepareRun(spec, target, opts);
    return this.executePreparedRun(prepared);
  }

  /**
   * Initialize and persist a fleet run, then execute the wave loop in the
   * background. The returned FleetRun is already `running`; callers can poll
   * FleetStore or subscribe to mission transitions for completion.
   */
  public async startDetached(
    spec: FleetSpecInput,
    target: FleetTarget,
    opts: FleetStartOptions = {}
  ): Promise<FleetRun> {
    const prepared = await this.prepareRun(spec, target, opts);
    setImmediate(() => {
      void this.executePreparedRun(prepared).catch((err: unknown) => {
        prepared.log(
          `background task failed: ${(err as Error).message ?? String(err)}`
        );
      });
    });
    return prepared.runState;
  }

  private async prepareRun(
    spec: FleetSpecInput,
    target: FleetTarget,
    opts: FleetStartOptions
  ): Promise<PreparedFleetRun> {
    const specPath = await this.resolveSpecPath(spec);
    const lanes = await this.parseSafe(specPath);
    const waves = planWaves(lanes);
    const targetStarId = this.resolveTarget(target);

    // Capture the operator's current branch BEFORE we checkout the
    // integration branch, so we can restore it in finally regardless of
    // whether the run succeeds, fails, or aborts. Without this the
    // operator gets stranded on `fleet/run-<ts>`.
    const startingBranch = await this.captureCurrentBranch();
    const baseSha = await this.captureHead();
    const integrationBranch =
      opts.integrationBranch ?? `fleet/run-${formatRunId(new Date())}`;
    const runValidation = opts.runValidation === true;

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
    const runId = runState.id;
    const log = (msg: string): void => {
      console.log(`[fleet:${runId.slice(0, 8)}] ${msg}`);
    };

    log(
      `start: spec=${path.basename(specPath)} ` +
        `lanes=${lanes.length} waves=${waves.length} ` +
        `integrationBranch=${integrationBranch} baseSha=${baseSha.slice(0, 10)} ` +
        `target=${target.kind} runValidation=${runValidation}`
    );

    const abortController = new AbortController();
    this.activeRuns.set(runId, abortController);

    return {
      specPath,
      lanes,
      waves,
      target,
      targetStarId,
      startingBranch,
      baseSha,
      integrationBranch,
      runValidation,
      opts,
      runState,
      abortController,
      log
    };
  }

  private async executePreparedRun(prepared: PreparedFleetRun): Promise<FleetRun> {
    const {
      lanes,
      waves,
      targetStarId,
      startingBranch,
      integrationBranch,
      runValidation,
      opts,
      abortController,
      log
    } = prepared;
    let runState = prepared.runState;
    const runId = runState.id;
    const allOutcomes: LaneOutcome[] = [];
    let aborted = false;
    let runFailed = false;

    try {
      const onlySet = opts.only ? new Set(opts.only) : null;
      for (const wave of waves) {
        if (wave.index < (opts.resumeFromWave ?? 0)) continue;
        if (abortController.signal.aborted) {
          aborted = true;
          break;
        }

        const waveBaseSha = await this.refSha(integrationBranch);
        const lanesInWave = wave.laneIds
          .map((id) => lanes.find((l) => l.id === id))
          .filter((l): l is Lane => Boolean(l))
          .filter((l) => (onlySet === null ? true : onlySet.has(l.id)));

        log(
          `wave ${wave.index}: starting (${lanesInWave.length} lane(s): ${lanesInWave.map((l) => l.id).join(", ")}) baseSha=${waveBaseSha.slice(0, 10)}`
        );

        const launches = await this.launchWave(
          lanesInWave,
          lanes,
          targetStarId,
          waveBaseSha,
          runId,
          wave.index,
          opts
        );
        for (const launch of launches) {
          log(
            `wave ${wave.index}: lane ${launch.lane.id} spawned mission=${launch.mission.id.slice(0, 8)} worker=${launch.worker.id.slice(0, 8)}`
          );
        }

        const outcomes = await Promise.all(
          launches.map((launch) => this.driveLaneToTerminal(launch, runValidation))
        );
        for (const outcome of outcomes) {
          log(
            `wave ${wave.index}: lane ${outcome.launch.lane.id} terminal=${outcome.terminalStatus} success=${outcome.success} validationOk=${outcome.validationOk}` +
              (outcome.validationStderr !== undefined
                ? ` stderr="${outcome.validationStderr.slice(0, 120).replace(/\n/g, " ")}"`
                : "")
          );
        }
        allOutcomes.push(...outcomes);
        const allOk = outcomes.every((o) => o.success && o.validationOk);

        if (!allOk) {
          log(`wave ${wave.index}: at least one lane failed — aborting run`);
          runFailed = true;
          runState = await this.deps.fleetStore.transition(runState.id, "failed");
          break;
        }

        // The andromeda-agent adapter's per-turn auto-commit (commitTurn)
        // already captures the lane's work as a "mission turn @ <ts>" commit
        // on the lane branch. We do NOT run our own git add/commit here:
        // that would race with the auto-commit on .git/index.lock and fail
        // intermittently. The agent's commit is the source of truth; we
        // just merge the lane branch into integration.
        for (const outcome of outcomes) {
          try {
            await this.deps.worktreeManager.mergeLaneIntoIntegration({
              repoRoot: this.deps.repoRoot,
              laneBranch: outcome.launch.branchName,
              integrationBranch,
              waveIndex: wave.index,
              laneId: outcome.launch.lane.id
            });
            log(
              `wave ${wave.index}: lane ${outcome.launch.lane.id} merged into ${integrationBranch}`
            );
          } catch (err) {
            log(
              `wave ${wave.index}: lane ${outcome.launch.lane.id} merge FAILED: ${(err as Error).message ?? String(err)}`
            );
            runFailed = true;
            runState = await this.deps.fleetStore.transition(runState.id, "failed");
            break;
          }
        }
        if (runFailed) break;
        runState = await this.deps.fleetStore.markWaveMerged(runState.id, wave.index);
        log(`wave ${wave.index}: MERGED`);

        if (opts.keepWorktrees !== true) {
          for (const outcome of outcomes) {
            try {
              await this.deps.worktreeManager.cleanupLaneWorktree({
                repoRoot: this.deps.repoRoot,
                worktreePath: outcome.launch.worktreePath,
                branchName: outcome.launch.branchName
              });
            } catch (err) {
              console.error(
                `[fleet:${runId.slice(0, 8)}] cleanup: lane ${outcome.launch.lane.id} cleanup failed`,
                err
              );
            }
          }
        }
      }

      if (!runFailed) {
        runState = await this.deps.fleetStore.transition(
          runState.id,
          aborted ? "aborted" : "succeeded"
        );
        log(`run finished: status=${runState.status}`);
      }
      return runState;
    } catch (err) {
      log(`unexpected error: ${(err as Error).message ?? String(err)}`);
      try {
        runState = await this.deps.fleetStore.transition(runState.id, "failed");
      } catch {
        // already terminal — ignore
      }
      throw err;
    } finally {
      this.activeRuns.delete(runId);
      // Restore HEAD to the operator's starting branch so they're not
      // stranded on the integration branch after the run.
      if (startingBranch !== null) {
        try {
          await execFileAsync("git", ["checkout", startingBranch], {
            cwd: this.deps.repoRoot,
            timeout: 30_000,
            windowsHide: true,
            maxBuffer: 8 * 1024 * 1024
          });
          log(`HEAD restored to ${startingBranch}`);
        } catch (err) {
          log(`HEAD restore to ${startingBranch} FAILED: ${(err as Error).message ?? String(err)}`);
        }
      }
      // Persist a JSON summary alongside the spec for post-mortem.
      try {
        await this.persistRunSummary(runId, runState, allOutcomes);
      } catch (err) {
        log(`run summary persist FAILED: ${(err as Error).message ?? String(err)}`);
      }
    }
  }

  private async captureCurrentBranch(): Promise<string | null> {
    try {
      const { stdout } = await execFileAsync(
        "git",
        ["rev-parse", "--abbrev-ref", "HEAD"],
        {
          cwd: this.deps.repoRoot,
          timeout: 30_000,
          windowsHide: true,
          maxBuffer: 8 * 1024 * 1024
        }
      );
      const ref = stdout.trim();
      // Detached HEAD comes back as "HEAD" — useless to checkout, return null.
      return ref === "HEAD" || ref.length === 0 ? null : ref;
    } catch {
      return null;
    }
  }

  /**
   * Append a pattern to the worktree's per-worktree exclude file
   * (`.git/worktrees/<name>/info/exclude`). Per-worktree, not tracked,
   * not shared with other worktrees. Used to keep team-context.md out
   * of the agent's auto-commit so wave merges don't conflict on it.
   */
  private async appendWorktreeExclude(
    worktreePath: string,
    pattern: string
  ): Promise<void> {
    try {
      const { stdout } = await execFileAsync(
        "git",
        ["rev-parse", "--git-path", "info/exclude"],
        {
          cwd: worktreePath,
          timeout: 30_000,
          windowsHide: true,
          maxBuffer: 8 * 1024 * 1024
        }
      );
      const excludeRel = stdout.trim();
      // git returns a path that may be relative to the worktree (or absolute
      // depending on git version). Resolve against the worktree to be safe.
      const excludePath = path.isAbsolute(excludeRel)
        ? excludeRel
        : path.join(worktreePath, excludeRel);
      await mkdir(path.dirname(excludePath), { recursive: true });
      const existing = await readFile(excludePath, "utf8").catch(() => "");
      if (existing.split(/\r?\n/u).includes(pattern)) return;
      const next =
        existing.length === 0 || existing.endsWith("\n")
          ? `${existing}${pattern}\n`
          : `${existing}\n${pattern}\n`;
      await writeFile(excludePath, next, "utf8");
    } catch (err) {
      // Best effort. If this fails the worst case is the team-context file
      // gets included in the agent's auto-commit, which causes a merge
      // conflict at wave merge — surfaced via the FleetWorktreeError.
      console.error(
        `[fleet] appendWorktreeExclude failed for ${worktreePath}: ${(err as Error).message ?? String(err)}`
      );
    }
  }

  private async persistRunSummary(
    runId: string,
    runState: FleetRun,
    outcomes: readonly LaneOutcome[]
  ): Promise<void> {
    const fleetsDir = path.join(this.deps.repoRoot, ".claude", "fleets");
    await mkdir(fleetsDir, { recursive: true });
    const summary = {
      runId,
      status: runState.status,
      integrationBranch: runState.integrationBranch,
      baseSha: runState.baseSha,
      specPath: runState.specPath,
      createdAt: runState.createdAt,
      finishedAt: runState.finishedAt,
      waves: runState.waves,
      outcomes: outcomes.map((o) => ({
        laneId: o.launch.lane.id,
        worktreePath: o.launch.worktreePath,
        branchName: o.launch.branchName,
        missionId: o.launch.mission.id,
        terminalStatus: o.terminalStatus,
        success: o.success,
        validationOk: o.validationOk,
        ...(o.validationStderr !== undefined
          ? { validationStderr: o.validationStderr }
          : {})
      }))
    };
    const summaryPath = path.join(fleetsDir, `run-${runId}.json`);
    await writeFile(summaryPath, JSON.stringify(summary, null, 2), "utf8");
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
      fromSha,
      // Materialize the worktree OUTSIDE the parent repo to prevent git
      // path-walk-up confusion (see FleetRunnerDeps.worktreeRoot doc).
      worktreePath: path.join(this.deps.worktreeRoot, `lane-${lane.id}`)
    };
    const prepared = await this.deps.worktreeManager.prepareLaneWorktree(prep);
    // Exclude team-context.md from this worktree's git index BEFORE writing
    // it. Each lane gets its own version (different sibling content), so
    // committing it would cause merge conflicts when waves merge into the
    // integration branch. .git/info/exclude is per-worktree and not
    // tracked, so the agent's `git add -A` quietly skips the file.
    await this.appendWorktreeExclude(prepared.worktreePath, "team-context.md");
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

  private async driveLaneToTerminal(
    launch: LaneLaunch,
    runValidation: boolean
  ): Promise<LaneOutcome> {
    const terminal = await this.consumeStreamUntilTerminal(launch);
    this.activeWorkers.delete(launch.mission.id);

    const success = terminal === "awaiting" || terminal === "complete";
    let validationOk = true;
    let validationStderr: string | undefined;
    if (success && runValidation) {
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
   * Delegate SDK stream interpretation to AgentSessionService so mission and
   * fleet execution share turn-end, blocker, closed-session, and audit rules.
   */
  private async consumeStreamUntilTerminal(launch: LaneLaunch): Promise<MissionStatus> {
    const stream = launch.adapter.streamEvents(launch.worker.id) as AsyncIterable<AndromedaEvent>;
    const service = new AgentSessionService({ auditLog: this.deps.auditLog });
    await service.consume({
      stream,
      status: {
        getStatus: async () => (await this.deps.missionStore.get(launch.mission.id))?.status ?? null,
        transition: async (nextStatus) =>
          this.safeTransition(
            launch.mission.id,
            agentSessionStatusToMissionStatus(nextStatus)
          )
      },
      stopOnTurnEnd: true,
      stopOnSessionClosed: true,
      audit: {
        missionId: launch.mission.id,
        workerId: launch.worker.id,
        projectId: launch.mission.targetStarId,
        correlation: buildLaneTelemetryCorrelation(launch)
      }
    });
    let terminal: MissionStatus | null =
      (await this.deps.missionStore.get(launch.mission.id))?.status ?? null;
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

function buildLaneTelemetryCorrelation(launch: LaneLaunch): TelemetryCorrelation {
  return {
    traceId:
      launch.mission.fleetRunId !== undefined
        ? `fleet:${launch.mission.fleetRunId}:lane:${launch.lane.id}`
        : `mission:${launch.mission.id}:lane:${launch.lane.id}`,
    actionKind: "runtime.stream",
    ...(launch.mission.fleetRunId !== undefined
      ? { fleetRunId: launch.mission.fleetRunId }
      : {}),
    ...(launch.mission.laneId !== undefined ? { laneId: launch.mission.laneId } : {}),
    ...(launch.mission.waveIndex !== undefined ? { waveIndex: launch.mission.waveIndex } : {})
  };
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
