import { mkdir, writeFile } from "node:fs/promises";
import path from "node:path";

import { planWaves, summarizePlan } from "./dagPlanner.js";
import { createLaneLogger } from "./laneLogger.js";
import { runLane } from "./laneRunner.js";
import { detectPathOverlaps, parseSpecFile } from "./specParser.js";
import { writeTeamContext } from "./teamContext.js";
import type {
  DeployPlan,
  Lane,
  LaneOutcome,
  LaneResult,
  RunSummary,
  Wave
} from "./types.js";
import { runValidationGates } from "./validation.js";
import { WorktreeManager, type PreparedLane } from "./worktreeManager.js";

export interface DeployOptions {
  readonly specPath: string;
  readonly repoRoot: string;
  readonly dryRun: boolean;
  readonly forceReset: boolean;
  readonly keepWorktrees: boolean;
  readonly quiet: boolean;
  readonly runTests: boolean;
  readonly maxParallel: number;
  readonly resumeFromWave: number;
  readonly only?: readonly string[];
  readonly integrationBranch?: string;
  readonly model?: string;
}

export async function loadDeployPlan(specPath: string): Promise<DeployPlan> {
  const lanes = await parseSpecFile(specPath);
  const waves = planWaves(lanes);
  return { specPath, lanes, waves };
}

export async function runDeploy(options: DeployOptions): Promise<RunSummary> {
  const plan = await loadDeployPlan(options.specPath);

  process.stdout.write(summarizePlan(plan.lanes, plan.waves) + "\n");

  const overlaps = detectPathOverlaps(plan.lanes);
  if (overlaps.length > 0) {
    process.stdout.write("Path overlaps (informational - merge friction risk):\n");
    for (const o of overlaps) {
      const tag = o.coveredBySoftDep ? "soft-dep" : "UNDECLARED";
      process.stdout.write(
        `  [${tag}] lanes ${o.laneA} <-> ${o.laneB}: ${o.path}\n`
      );
    }
    process.stdout.write("\n");
  }

  if (options.dryRun) {
    return {
      runId: "dry-run",
      specPath: options.specPath,
      integrationBranch: "(dry-run)",
      startedAt: new Date().toISOString(),
      finishedAt: new Date().toISOString(),
      waves: plan.waves.map((w) => ({ index: w.index, results: [], merged: false })),
      succeeded: true
    };
  }

  const runId = formatRunId(new Date());
  const integrationBranch =
    options.integrationBranch ?? `deployer/run-${runId}`;
  const summaryDir = path.join(
    options.repoRoot,
    ".claude",
    "worktrees",
    `_run-${runId}`
  );
  await mkdir(summaryDir, { recursive: true });

  const wt = new WorktreeManager({
    repoRoot: options.repoRoot,
    forceReset: options.forceReset
  });
  await wt.captureBaseSha();
  await wt.createIntegrationBranch(integrationBranch);

  const startedAt = new Date().toISOString();
  const waveSummaries: Array<{
    index: number;
    results: LaneResult[];
    merged: boolean;
  }> = [];
  const allLanes = plan.lanes;
  const onlySet = options.only ? new Set(options.only) : null;
  let aborted = false;

  for (const wave of plan.waves) {
    if (wave.index < options.resumeFromWave) {
      waveSummaries.push({ index: wave.index, results: [], merged: true });
      continue;
    }
    if (aborted) {
      waveSummaries.push({ index: wave.index, results: [], merged: false });
      continue;
    }

    const lanesInWave = wave.laneIds
      .map((id) => allLanes.find((l) => l.id === id))
      .filter((l): l is Lane => Boolean(l))
      .filter((l) => (onlySet ? onlySet.has(l.id) : true));

    process.stdout.write(
      `\n=== Wave ${wave.index}: ${lanesInWave.map((l) => l.id).join(", ")} ===\n`
    );

    const waveBaseSha = await wt.resolveBranchHead(integrationBranch);
    process.stdout.write(`    base sha for this wave: ${waveBaseSha.slice(0, 10)}\n`);

    const results = await runWave({
      wave,
      lanesInWave,
      allLanes,
      wt,
      options,
      waveBaseSha
    });
    const allOk = results.every((r) => r.outcome === "success");

    if (allOk) {
      try {
        for (const result of results) {
          const prepared: PreparedLane = {
            laneId: result.laneId,
            worktreePath: result.worktreePath,
            branchName: result.branchName
          };
          await wt.mergeLaneIntoIntegration(prepared, wave.index);
        }
        waveSummaries.push({ index: wave.index, results, merged: true });

        if (!options.keepWorktrees) {
          for (const result of results) {
            try {
              await wt.cleanupLane({
                laneId: result.laneId,
                worktreePath: result.worktreePath,
                branchName: result.branchName
              });
            } catch (err) {
              process.stderr.write(
                `[warn] cleanup of lane ${result.laneId} failed: ${(err as Error).message}\n`
              );
            }
          }
        }
      } catch (err) {
        process.stderr.write(
          `[error] wave ${wave.index} merge failed: ${(err as Error).message}\n`
        );
        waveSummaries.push({ index: wave.index, results, merged: false });
        aborted = true;
      }
    } else {
      waveSummaries.push({ index: wave.index, results, merged: false });
      aborted = true;
    }
  }

  const finishedAt = new Date().toISOString();
  const succeeded = !aborted && waveSummaries.every((w) => w.merged);

  const summary: RunSummary = {
    runId,
    specPath: options.specPath,
    integrationBranch,
    startedAt,
    finishedAt,
    waves: waveSummaries,
    succeeded
  };
  await writeFile(
    path.join(summaryDir, "summary.json"),
    JSON.stringify(summary, null, 2),
    "utf8"
  );

  process.stdout.write(renderFinalReport(summary, plan.waves) + "\n");
  return summary;
}

interface WaveContext {
  readonly wave: Wave;
  readonly lanesInWave: readonly Lane[];
  readonly allLanes: readonly Lane[];
  readonly wt: WorktreeManager;
  readonly options: DeployOptions;
  readonly waveBaseSha: string;
}

async function runWave(ctx: WaveContext): Promise<LaneResult[]> {
  const { lanesInWave, allLanes, wt, options, waveBaseSha } = ctx;
  const cap = Math.max(1, options.maxParallel);
  const results: LaneResult[] = [];

  for (let i = 0; i < lanesInWave.length; i += cap) {
    const batch = lanesInWave.slice(i, i + cap);
    const batchResults = await Promise.all(
      batch.map((lane) => executeLane(lane, allLanes, wt, options, waveBaseSha))
    );
    results.push(...batchResults);
  }

  return results;
}

async function executeLane(
  lane: Lane,
  allLanes: readonly Lane[],
  wt: WorktreeManager,
  options: DeployOptions,
  waveBaseSha: string
): Promise<LaneResult> {
  const startedAt = Date.now();
  let prepared: PreparedLane | null = null;

  try {
    prepared = await wt.prepareLane(lane.id, waveBaseSha);
    const logger = createLaneLogger({
      laneId: lane.id,
      worktreePath: prepared.worktreePath,
      quiet: options.quiet
    });
    await logger.init();
    await writeTeamContext(lane, allLanes, prepared.worktreePath);
    await logger.onLifecycle("worktree_ready", { path: prepared.worktreePath });

    const runOutcome = await runLane({
      lane,
      worktreePath: prepared.worktreePath,
      logger,
      ...(options.model ? { model: options.model } : {})
    });

    if (
      runOutcome.errorMessage ||
      !runOutcome.result ||
      runOutcome.result.subtype !== "success"
    ) {
      return finalizeLane(
        lane,
        prepared,
        startedAt,
        "sdk_error",
        runOutcome.errorMessage ??
          `SDK terminated with subtype=${runOutcome.result?.subtype ?? "none"}`,
        runOutcome.result
      );
    }

    await wt.commitLaneOutput(prepared, `lane ${lane.id}: ${lane.title}`);
    await logger.onLifecycle("commit_done");

    const validations = await runValidationGates({
      worktreePath: prepared.worktreePath,
      runTests: options.runTests
    });
    const failed = validations.find((v) => !v.ok);
    if (failed) {
      await logger.onLifecycle("validation_failed", {
        gate: failed.gate,
        stderr: failed.stderr.slice(0, 2000)
      });
      return finalizeLane(
        lane,
        prepared,
        startedAt,
        "validation_failed",
        `Gate '${failed.gate}' failed:\n${failed.stderr || failed.stdout}`,
        runOutcome.result
      );
    }

    await logger.onLifecycle("lane_complete");
    return finalizeLane(
      lane,
      prepared,
      startedAt,
      "success",
      undefined,
      runOutcome.result
    );
  } catch (err) {
    const message = (err as Error).message ?? String(err);
    if (prepared) {
      return finalizeLane(lane, prepared, startedAt, "sdk_error", message);
    }
    return {
      laneId: lane.id,
      outcome: "sdk_error",
      worktreePath: "",
      branchName: "",
      durationMs: Date.now() - startedAt,
      errorMessage: message
    };
  }
}

function finalizeLane(
  lane: Lane,
  prepared: PreparedLane,
  startedAt: number,
  outcome: LaneOutcome,
  errorMessage: string | undefined,
  result?: { num_turns?: number; total_cost_usd?: number } | null
): LaneResult {
  return {
    laneId: lane.id,
    outcome,
    worktreePath: prepared.worktreePath,
    branchName: prepared.branchName,
    durationMs: Date.now() - startedAt,
    ...(errorMessage !== undefined ? { errorMessage } : {}),
    ...(typeof result?.num_turns === "number" ? { turnCount: result.num_turns } : {}),
    ...(typeof result?.total_cost_usd === "number" ? { costUsd: result.total_cost_usd } : {})
  };
}

function formatRunId(d: Date): string {
  const pad = (n: number) => String(n).padStart(2, "0");
  return (
    `${d.getFullYear()}${pad(d.getMonth() + 1)}${pad(d.getDate())}` +
    `-${pad(d.getHours())}${pad(d.getMinutes())}${pad(d.getSeconds())}`
  );
}

function renderFinalReport(
  summary: RunSummary,
  waves: readonly Wave[]
): string {
  const lines: string[] = [];
  lines.push("");
  lines.push(`=== Deployment ${summary.succeeded ? "succeeded" : "FAILED"} ===`);
  lines.push(`runId:               ${summary.runId}`);
  lines.push(`spec:                ${summary.specPath}`);
  lines.push(`integration branch:  ${summary.integrationBranch}`);
  lines.push("");
  for (const ws of summary.waves) {
    const wave = waves.find((w) => w.index === ws.index);
    const lanesLabel = wave ? wave.laneIds.join(", ") : "";
    lines.push(
      `  Wave ${ws.index} [${lanesLabel}] ${ws.merged ? "MERGED" : "not merged"}`
    );
    for (const r of ws.results) {
      const tag = r.outcome === "success" ? "OK" : r.outcome.toUpperCase();
      const cost = typeof r.costUsd === "number" ? ` $${r.costUsd.toFixed(4)}` : "";
      lines.push(
        `    ${tag.padEnd(18)} ${r.laneId.padEnd(8)} ${(r.durationMs / 1000).toFixed(1)}s${cost}`
      );
      if (r.errorMessage) {
        lines.push(`        ${r.errorMessage.split("\n")[0] ?? ""}`);
      }
    }
  }
  return lines.join("\n");
}
