import type {
  ExecutionRunNodeCreateInput,
  FleetTarget,
  ModelSelection,
  WorkerRole,
  WorkerRuntime
} from "@andromeda/shared/domain/types";
import { DEFAULT_MODEL_SELECTION } from "@andromeda/shared/domain/types";

import { planWaves } from "../fleets/dagPlanner";
import type { DeployPlan, Lane, Wave } from "../fleets/types";

import type { CreateExecutionRunCommand } from "./executionRunService";

type SandboxMode = ExecutionRunNodeCreateInput["sandboxMode"];

const DEFAULT_RUNTIME = "andromeda-agent" satisfies WorkerRuntime;
const DEFAULT_ROLE = "implementer" satisfies WorkerRole;
const DEFAULT_SANDBOX_MODE = "workspace-write" satisfies SandboxMode;
const DEFAULT_SINGLE_NODE_ID = "root";

export interface ExecutionRunWorkerDefaults {
  readonly targetStarId?: string;
  readonly runtime?: WorkerRuntime;
  readonly role?: WorkerRole;
  readonly modelSelection?: ModelSelection;
  readonly sandboxMode?: SandboxMode;
  readonly worktreePath?: string | null;
}

export interface BuildSingleExecutionRunCommandInput extends ExecutionRunWorkerDefaults {
  readonly title: string;
  readonly target: FleetTarget;
  readonly prompt: string;
  readonly nodeId?: string;
}

export interface BuildFleetExecutionRunCommandInput extends ExecutionRunWorkerDefaults {
  readonly title: string;
  readonly target: FleetTarget;
  readonly lanes: readonly Lane[];
  readonly waves?: readonly Wave[];
  readonly worktreePathsByLaneId?: Readonly<Record<string, string | null>>;
  readonly lanePromptBuilder?: FleetLanePromptBuilder;
}

export interface BuildFleetExecutionRunCommandFromPlanInput
  extends Omit<BuildFleetExecutionRunCommandInput, "lanes" | "waves"> {
  readonly plan: DeployPlan;
}

export interface FleetLanePromptContext {
  readonly lane: Lane;
  readonly wave: Wave;
  readonly lanes: readonly Lane[];
  readonly waves: readonly Wave[];
}

export type FleetLanePromptBuilder = (context: FleetLanePromptContext) => string;

export interface FleetTopologyPlan {
  readonly lanesById: ReadonlyMap<string, Lane>;
  readonly waves: readonly Wave[];
  readonly waveIndexByLaneId: ReadonlyMap<string, number>;
}

export function buildSingleExecutionRunCommand(
  input: BuildSingleExecutionRunCommandInput
): CreateExecutionRunCommand {
  const title = requireNonEmpty(input.title, "title");
  const prompt = requireNonEmpty(input.prompt, "prompt");
  const nodeId = requireNonEmpty(input.nodeId ?? DEFAULT_SINGLE_NODE_ID, "nodeId");
  const targetStarId = resolveTargetStarId(input.target, input.targetStarId);
  const worker = resolveWorkerDefaults(input);

  return {
    run: {
      kind: "single",
      title,
      target: input.target,
      topology: {
        kind: "single",
        rootNodeIds: [nodeId],
        waves: [{ index: 0, nodeIds: [nodeId], dependsOnWaveIndexes: [] }]
      }
    },
    nodes: [
      {
        kind: "mission",
        targetStarId,
        prompt,
        runtime: worker.runtime,
        role: worker.role,
        modelSelection: worker.modelSelection,
        sandboxMode: worker.sandboxMode,
        worktreePath: worker.worktreePath,
        waveIndex: 0,
        laneId: null,
        dependsOnNodeIds: []
      }
    ]
  };
}

export function buildFleetExecutionRunCommandFromPlan(
  input: BuildFleetExecutionRunCommandFromPlanInput
): CreateExecutionRunCommand {
  return buildFleetExecutionRunCommand({
    ...input,
    lanes: input.plan.lanes,
    waves: input.plan.waves
  });
}

export function buildFleetExecutionRunCommand(
  input: BuildFleetExecutionRunCommandInput
): CreateExecutionRunCommand {
  const title = requireNonEmpty(input.title, "title");
  const targetStarId = resolveTargetStarId(input.target, input.targetStarId);
  const worker = resolveWorkerDefaults(input);
  const topologyPlan = buildFleetTopologyPlan(input.lanes, input.waves);
  const lanePromptBuilder = input.lanePromptBuilder ?? buildDefaultFleetLanePrompt;

  return {
    run: {
      kind: "fleet",
      title,
      target: input.target,
      topology: {
        kind: "fleet",
        rootNodeIds: topologyPlan.waves[0]?.laneIds ?? [],
        waves: topologyPlan.waves.map((wave) => ({
          index: wave.index,
          nodeIds: wave.laneIds,
          dependsOnWaveIndexes: collectWaveDependencyIndexes(wave, topologyPlan)
        }))
      }
    },
    nodes: topologyPlan.waves.flatMap((wave) =>
      wave.laneIds.map((laneId) => {
        const lane = requireLane(topologyPlan.lanesById, laneId);
        const prompt = requireNonEmpty(
          lanePromptBuilder({
            lane,
            wave,
            lanes: input.lanes,
            waves: topologyPlan.waves
          }),
          `prompt for lane "${lane.id}"`
        );
        return {
          kind: "fleet-lane",
          targetStarId,
          prompt,
          runtime: worker.runtime,
          role: worker.role,
          modelSelection: lane.modelSelection ?? worker.modelSelection,
          sandboxMode: worker.sandboxMode,
          worktreePath: resolveLaneWorktreePath(input, lane.id, worker.worktreePath),
          waveIndex: wave.index,
          laneId: lane.id,
          dependsOnNodeIds: dedupePreserveOrder(lane.dependsOn)
        } satisfies Omit<ExecutionRunNodeCreateInput, "executionRunId">;
      })
    )
  };
}

export function buildDefaultFleetLanePrompt(context: FleetLanePromptContext): string {
  const { lane, wave } = context;
  const lines: string[] = [];
  lines.push(`You are executing ${lane.title} as lane ${lane.id} in a fleet ExecutionRun.`);
  lines.push("");
  lines.push("## Lane topology");
  lines.push(`- Wave: ${wave.index}`);
  lines.push(`- Hard dependencies: ${formatLaneList(lane.dependsOn)}`);
  lines.push(`- Soft dependencies: ${formatLaneList(lane.softDeps)}`);
  lines.push("");
  lines.push("## Owned paths");
  for (const ownedPath of lane.ownedPaths) {
    lines.push(`- \`${ownedPath}\``);
  }
  if (lane.rawScope.trim().length > 0) {
    lines.push("");
    lines.push("## Scope");
    lines.push("");
    lines.push(lane.rawScope.trim());
  }
  lines.push("");
  lines.push("## Agent brief");
  lines.push("");
  lines.push(lane.agentBrief.trim());
  return lines.join("\n");
}

export function buildFleetTopologyPlan(
  lanes: readonly Lane[],
  waves: readonly Wave[] = planWaves(lanes)
): FleetTopologyPlan {
  const lanesById = buildLaneCatalog(lanes);
  const sortedWaves = normalizeWaves(waves, lanesById);
  const waveIndexByLaneId = indexWavesByLane(sortedWaves, lanesById);
  assertLaneDependenciesFitWaves(lanes, waveIndexByLaneId);
  return { lanesById, waves: sortedWaves, waveIndexByLaneId };
}

function resolveWorkerDefaults(input: ExecutionRunWorkerDefaults): {
  readonly runtime: WorkerRuntime;
  readonly role: WorkerRole;
  readonly modelSelection: ModelSelection;
  readonly sandboxMode: SandboxMode;
  readonly worktreePath: string | null;
} {
  return {
    runtime: input.runtime ?? DEFAULT_RUNTIME,
    role: input.role ?? DEFAULT_ROLE,
    modelSelection: input.modelSelection ?? DEFAULT_MODEL_SELECTION,
    sandboxMode: input.sandboxMode ?? DEFAULT_SANDBOX_MODE,
    worktreePath: input.worktreePath ?? null
  };
}

function resolveTargetStarId(target: FleetTarget, explicitTargetStarId: string | undefined): string {
  if (explicitTargetStarId !== undefined) {
    return requireNonEmpty(explicitTargetStarId, "targetStarId");
  }
  if (target.kind === "project") {
    return requireNonEmpty(target.starId, "target.starId");
  }
  throw new Error(
    `ExecutionRunPlanner: targetStarId is required for target kind "${target.kind}".`
  );
}

function buildLaneCatalog(lanes: readonly Lane[]): ReadonlyMap<string, Lane> {
  if (lanes.length === 0) {
    throw new Error("ExecutionRunPlanner: fleet runs require at least one lane.");
  }
  const lanesById = new Map<string, Lane>();
  for (const lane of lanes) {
    const laneId = requireNonEmpty(lane.id, "lane.id");
    requireNonEmpty(lane.title, `title for lane "${laneId}"`);
    requireNonEmpty(lane.agentBrief, `agent brief for lane "${laneId}"`);
    if (lane.ownedPaths.length === 0) {
      throw new Error(`ExecutionRunPlanner: lane "${laneId}" must own at least one path.`);
    }
    if (lanesById.has(laneId)) {
      throw new Error(`ExecutionRunPlanner: duplicate lane id "${laneId}".`);
    }
    lanesById.set(laneId, lane);
  }
  for (const lane of lanes) {
    for (const dependencyId of lane.dependsOn) {
      if (!lanesById.has(dependencyId)) {
        throw new Error(
          `ExecutionRunPlanner: lane "${lane.id}" depends on unknown lane "${dependencyId}".`
        );
      }
    }
  }
  return lanesById;
}

function normalizeWaves(
  waves: readonly Wave[],
  lanesById: ReadonlyMap<string, Lane>
): readonly Wave[] {
  if (waves.length === 0) {
    throw new Error("ExecutionRunPlanner: fleet topology requires at least one wave.");
  }
  const seenWaveIndexes = new Set<number>();
  for (const wave of waves) {
    if (!Number.isInteger(wave.index) || wave.index < 0) {
      throw new Error(`ExecutionRunPlanner: invalid wave index "${wave.index}".`);
    }
    if (seenWaveIndexes.has(wave.index)) {
      throw new Error(`ExecutionRunPlanner: duplicate wave index "${wave.index}".`);
    }
    seenWaveIndexes.add(wave.index);
    if (wave.laneIds.length === 0) {
      throw new Error(`ExecutionRunPlanner: wave ${wave.index} must contain at least one lane.`);
    }
    for (const laneId of wave.laneIds) {
      if (!lanesById.has(laneId)) {
        throw new Error(
          `ExecutionRunPlanner: wave ${wave.index} references unknown lane "${laneId}".`
        );
      }
    }
  }
  return [...waves].sort((left, right) => left.index - right.index);
}

function indexWavesByLane(
  waves: readonly Wave[],
  lanesById: ReadonlyMap<string, Lane>
): ReadonlyMap<string, number> {
  const waveIndexByLaneId = new Map<string, number>();
  for (const wave of waves) {
    for (const laneId of wave.laneIds) {
      if (waveIndexByLaneId.has(laneId)) {
        throw new Error(`ExecutionRunPlanner: lane "${laneId}" appears in multiple waves.`);
      }
      waveIndexByLaneId.set(laneId, wave.index);
    }
  }
  for (const laneId of lanesById.keys()) {
    if (!waveIndexByLaneId.has(laneId)) {
      throw new Error(`ExecutionRunPlanner: lane "${laneId}" is not assigned to a wave.`);
    }
  }
  return waveIndexByLaneId;
}

function assertLaneDependenciesFitWaves(
  lanes: readonly Lane[],
  waveIndexByLaneId: ReadonlyMap<string, number>
): void {
  for (const lane of lanes) {
    const laneWaveIndex = waveIndexByLaneId.get(lane.id);
    if (laneWaveIndex === undefined) {
      throw new Error(`ExecutionRunPlanner: lane "${lane.id}" is not assigned to a wave.`);
    }
    for (const dependencyId of lane.dependsOn) {
      const dependencyWaveIndex = waveIndexByLaneId.get(dependencyId);
      if (dependencyWaveIndex === undefined) {
        throw new Error(
          `ExecutionRunPlanner: lane "${lane.id}" depends on unassigned lane "${dependencyId}".`
        );
      }
      if (dependencyWaveIndex >= laneWaveIndex) {
        throw new Error(
          `ExecutionRunPlanner: lane "${lane.id}" must be in a later wave than dependency "${dependencyId}".`
        );
      }
    }
  }
}

function collectWaveDependencyIndexes(
  wave: Wave,
  plan: FleetTopologyPlan
): readonly number[] {
  const dependencyWaveIndexes = new Set<number>();
  for (const laneId of wave.laneIds) {
    const lane = requireLane(plan.lanesById, laneId);
    for (const dependencyId of lane.dependsOn) {
      const dependencyWaveIndex = plan.waveIndexByLaneId.get(dependencyId);
      if (dependencyWaveIndex !== undefined && dependencyWaveIndex !== wave.index) {
        dependencyWaveIndexes.add(dependencyWaveIndex);
      }
    }
  }
  return [...dependencyWaveIndexes].sort((left, right) => left - right);
}

function resolveLaneWorktreePath(
  input: BuildFleetExecutionRunCommandInput,
  laneId: string,
  defaultWorktreePath: string | null
): string | null {
  if (
    input.worktreePathsByLaneId !== undefined &&
    Object.prototype.hasOwnProperty.call(input.worktreePathsByLaneId, laneId)
  ) {
    return input.worktreePathsByLaneId[laneId] ?? null;
  }
  return defaultWorktreePath;
}

function requireLane(lanesById: ReadonlyMap<string, Lane>, laneId: string): Lane {
  const lane = lanesById.get(laneId);
  if (lane === undefined) {
    throw new Error(`ExecutionRunPlanner: unknown lane "${laneId}".`);
  }
  return lane;
}

function requireNonEmpty(value: string, label: string): string {
  const trimmed = value.trim();
  if (trimmed.length === 0) {
    throw new Error(`ExecutionRunPlanner: ${label} cannot be empty.`);
  }
  return trimmed;
}

function formatLaneList(laneIds: readonly string[]): string {
  return laneIds.length === 0 ? "(none)" : laneIds.map((laneId) => `\`${laneId}\``).join(", ");
}

function dedupePreserveOrder(items: readonly string[]): readonly string[] {
  const seen = new Set<string>();
  const output: string[] = [];
  for (const item of items) {
    if (seen.has(item)) {
      continue;
    }
    seen.add(item);
    output.push(item);
  }
  return output;
}
