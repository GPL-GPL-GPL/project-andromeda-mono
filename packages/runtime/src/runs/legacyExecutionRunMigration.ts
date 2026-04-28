import type {
  ExecutionNodeStatus,
  ExecutionRunNodeCreateInput,
  ExecutionRunStatus,
  FleetRun,
  FleetRunStatus,
  FleetTarget,
  FleetWaveState,
  Mission,
  MissionStatus
} from "@andromeda/shared/domain/types";

import {
  ExecutionRunService,
  type CreateExecutionRunCommand,
  type ExecutionRunWithNodes
} from "./executionRunService";
import {
  validExecutionNodeTransitions,
  validExecutionRunTransitions,
  type ExecutionRunStore
} from "./executionRunStore";

export interface LegacyMissionExecutionRunOptions {
  readonly target?: FleetTarget;
  readonly title?: string;
}

export interface LegacyFleetRunExecutionRunInput {
  readonly fleetRun: FleetRun;
  readonly missions: readonly Mission[];
  readonly target?: FleetTarget;
  readonly title?: string;
}

export interface LegacyMissionExecutionRunDryRun {
  readonly kind: "mission";
  readonly legacyMissionId: string;
  readonly command: CreateExecutionRunCommand;
  readonly existingExecutionRunId: string | null;
  readonly existingExecutionNodeId: string | null;
  readonly willCreateRun: boolean;
  readonly willCreateNode: boolean;
  readonly expectedRunStatus: ExecutionRunStatus;
  readonly expectedNodeStatus: ExecutionNodeStatus;
}

export interface LegacyFleetRunNodeStatusDryRun {
  readonly missionId: string;
  readonly executionNodeId: string | null;
  readonly willCreateNode: boolean;
  readonly expectedNodeStatus: ExecutionNodeStatus;
}

export interface LegacyFleetRunExecutionRunDryRun {
  readonly kind: "fleetRun";
  readonly legacyFleetRunId: string;
  readonly command: CreateExecutionRunCommand | null;
  readonly validationError: string | null;
  readonly existingExecutionRunId: string | null;
  readonly willCreateRun: boolean;
  readonly nodesToCreate: readonly Omit<ExecutionRunNodeCreateInput, "executionRunId">[];
  readonly expectedMissionIds: readonly string[];
  readonly unmigratedMissionIds: readonly string[];
  readonly expectedRunStatus: ExecutionRunStatus;
  readonly nodeStatuses: readonly LegacyFleetRunNodeStatusDryRun[];
  readonly warnings: readonly LegacyExecutionRunMigrationWarning[];
}

export interface LegacyExecutionRunParityInput {
  readonly missions: readonly Mission[];
  readonly fleetRuns?: readonly FleetRun[];
}

export interface LegacyMigrationCoverageSummary {
  readonly total: number;
  readonly migrated: number;
  readonly unmigrated: number;
}

export interface LegacyMissionMigrationCoverageRow {
  readonly kind: "mission";
  readonly missionId: string;
  readonly fleetRunId?: string;
  readonly executionRunId: string | null;
  readonly executionNodeId: string | null;
  readonly migrated: boolean;
  readonly expectedRunStatus: ExecutionRunStatus;
  readonly expectedNodeStatus: ExecutionNodeStatus;
}

export interface LegacyFleetRunMigrationCoverageRow {
  readonly kind: "fleetRun";
  readonly fleetRunId: string;
  readonly executionRunId: string | null;
  readonly migrated: boolean;
  readonly expectedRunStatus: ExecutionRunStatus;
  readonly expectedMissionIds: readonly string[];
  readonly migratedMissionIds: readonly string[];
  readonly unmigratedMissionIds: readonly string[];
  readonly validationError: string | null;
  readonly warnings: readonly LegacyExecutionRunMigrationWarning[];
}

export type LegacyExecutionRunUnmigratedReason =
  | "missing-execution-node"
  | "missing-execution-run"
  | "missing-lane-nodes"
  | "invalid-fleet-run";

export interface LegacyExecutionRunUnmigratedRow {
  readonly kind: "mission" | "fleetRun";
  readonly id: string;
  readonly reason: LegacyExecutionRunUnmigratedReason;
  readonly fleetRunId?: string;
  readonly missingMissionIds?: readonly string[];
  readonly validationError?: string;
}

export interface LegacyExecutionRunMigrationWarning {
  readonly kind: "mixed-target-fleet";
  readonly fleetRunId: string;
  readonly missionIds: readonly string[];
  readonly targetStarIds: readonly string[];
  readonly message: string;
}

export interface LegacyExecutionRunParityReport {
  readonly missionCoverage: LegacyMigrationCoverageSummary;
  readonly fleetRunCoverage: LegacyMigrationCoverageSummary;
  readonly missions: readonly LegacyMissionMigrationCoverageRow[];
  readonly fleetRuns: readonly LegacyFleetRunMigrationCoverageRow[];
  readonly unmigratedRows: readonly LegacyExecutionRunUnmigratedRow[];
  readonly warnings: readonly LegacyExecutionRunMigrationWarning[];
}

export interface LegacyExecutionRunMigratorDependencies {
  readonly store: ExecutionRunStore;
  readonly service?: ExecutionRunService;
}

interface FleetLaneMission {
  readonly mission: Mission;
  readonly wave: FleetWaveState;
  readonly laneId: string;
}

/**
 * Temporary bridge for the legacy-removal window. Delete this when MissionStore
 * and FleetStore are no longer write sources and all callers create
 * ExecutionRun records directly.
 */
export class LegacyExecutionRunMigrator {
  private readonly service: ExecutionRunService;

  public constructor(private readonly deps: LegacyExecutionRunMigratorDependencies) {
    this.service = deps.service ?? new ExecutionRunService({ store: deps.store });
  }

  public async migrateMission(
    mission: Mission,
    options: LegacyMissionExecutionRunOptions = {}
  ): Promise<ExecutionRunWithNodes> {
    const command = legacyMissionToExecutionRunCommand(mission, options);
    const existing = await this.findExistingByLegacyMissionId(mission.id);
    const state =
      existing ??
      (await this.service.create(command));

    const withNode = await this.ensureMissionNode(
      state,
      mission,
      command.nodes?.[0]
    );
    await this.transitionNodeToStatus(
      this.requireNodeForMission(withNode, mission.id).id,
      missionStatusToExecutionNodeStatus(mission.status)
    );
    await this.transitionRunToStatus(
      withNode.run.id,
      missionStatusToExecutionRunStatus(mission.status)
    );
    return this.requireState(withNode.run.id);
  }

  public async migrateFleetRun(
    input: LegacyFleetRunExecutionRunInput
  ): Promise<ExecutionRunWithNodes> {
    const command = legacyFleetRunToExecutionRunCommand(input);
    const existing = await this.findExistingByLegacyFleetRunId(input.fleetRun.id);
    let state =
      existing ??
      (await this.service.create(command));

    for (const nodeInput of command.nodes ?? []) {
      if (
        nodeInput.legacyMissionId !== undefined &&
        !state.nodes.some((node) => node.legacyMissionId === nodeInput.legacyMissionId)
      ) {
        state = await this.service.createNode({
          ...nodeInput,
          executionRunId: state.run.id
        });
      }
    }

    for (const mission of input.missions) {
      const node = state.nodes.find((entry) => entry.legacyMissionId === mission.id);
      if (node !== undefined) {
        await this.transitionNodeToStatus(
          node.id,
          missionStatusToExecutionNodeStatus(mission.status)
        );
      }
    }
    await this.transitionRunToStatus(
      state.run.id,
      fleetRunStatusToExecutionRunStatus(input.fleetRun.status)
    );
    return this.requireState(state.run.id);
  }

  public async dryRunMission(
    mission: Mission,
    options: LegacyMissionExecutionRunOptions = {}
  ): Promise<LegacyMissionExecutionRunDryRun> {
    const command = legacyMissionToExecutionRunCommand(mission, options);
    const existing = await this.findExistingByLegacyMissionId(mission.id);
    const existingNode = existing?.nodes.find((node) => node.legacyMissionId === mission.id);

    return {
      kind: "mission",
      legacyMissionId: mission.id,
      command,
      existingExecutionRunId: existing?.run.id ?? null,
      existingExecutionNodeId: existingNode?.id ?? null,
      willCreateRun: existing === null,
      willCreateNode: existingNode === undefined,
      expectedRunStatus: missionStatusToExecutionRunStatus(mission.status),
      expectedNodeStatus: missionStatusToExecutionNodeStatus(mission.status)
    };
  }

  public async dryRunFleetRun(
    input: LegacyFleetRunExecutionRunInput
  ): Promise<LegacyFleetRunExecutionRunDryRun> {
    const warnings = collectFleetMigrationWarnings(input.fleetRun, input.missions);
    const build = tryBuildLegacyFleetRunCommand(input);
    const existing = await this.findExistingByLegacyFleetRunId(input.fleetRun.id);
    const existingNodeByMissionId = createExistingNodeByMissionId(existing);
    const expectedMissionIds = collectExpectedFleetMissionIds(input.fleetRun, input.missions);
    const nodesToCreate = (build.command?.nodes ?? []).filter(
      (node) =>
        node.legacyMissionId !== undefined &&
        !existingNodeByMissionId.has(node.legacyMissionId)
    );

    return {
      kind: "fleetRun",
      legacyFleetRunId: input.fleetRun.id,
      command: build.command,
      validationError: build.validationError,
      existingExecutionRunId: existing?.run.id ?? null,
      willCreateRun: build.command !== null && existing === null,
      nodesToCreate,
      expectedMissionIds,
      unmigratedMissionIds: expectedMissionIds.filter(
        (missionId) => !existingNodeByMissionId.has(missionId)
      ),
      expectedRunStatus: fleetRunStatusToExecutionRunStatus(input.fleetRun.status),
      nodeStatuses: collectFleetNodeStatusDryRuns(
        input.fleetRun,
        input.missions,
        existingNodeByMissionId
      ),
      warnings
    };
  }

  public async summarizeLegacyCoverage(
    input: LegacyExecutionRunParityInput
  ): Promise<LegacyExecutionRunParityReport> {
    const states = await this.listExecutionRunStates();
    const coverageIndex = createLegacyCoverageIndex(states);
    const missionRows = input.missions.map((mission) =>
      createMissionCoverageRow(mission, coverageIndex)
    );

    const fleetRows: LegacyFleetRunMigrationCoverageRow[] = [];
    for (const fleetRun of input.fleetRuns ?? []) {
      const dryRun = await this.dryRunFleetRun({
        fleetRun,
        missions: missionsForFleetRun(fleetRun, input.missions)
      });
      const migratedMissionIds = dryRun.expectedMissionIds.filter(
        (missionId) => !dryRun.unmigratedMissionIds.includes(missionId)
      );
      fleetRows.push({
        kind: "fleetRun",
        fleetRunId: fleetRun.id,
        executionRunId: dryRun.existingExecutionRunId,
        migrated:
          dryRun.existingExecutionRunId !== null &&
          dryRun.unmigratedMissionIds.length === 0,
        expectedRunStatus: dryRun.expectedRunStatus,
        expectedMissionIds: dryRun.expectedMissionIds,
        migratedMissionIds,
        unmigratedMissionIds: dryRun.unmigratedMissionIds,
        validationError: dryRun.validationError,
        warnings: dryRun.warnings
      });
    }

    const unmigratedRows = [
      ...missionRows
        .filter((row) => !row.migrated)
        .map((row) => createUnmigratedMissionRow(row)),
      ...fleetRows
        .filter((row) => !row.migrated)
        .map((row) => createUnmigratedFleetRunRow(row))
    ];

    return {
      missionCoverage: summarizeCoverage(missionRows),
      fleetRunCoverage: summarizeCoverage(fleetRows),
      missions: missionRows,
      fleetRuns: fleetRows,
      unmigratedRows,
      warnings: fleetRows.flatMap((row) => row.warnings)
    };
  }

  private async findExistingByLegacyMissionId(
    legacyMissionId: string
  ): Promise<ExecutionRunWithNodes | null> {
    const runs = await this.deps.store.listRuns({
      kind: "single",
      legacyMissionId
    });
    const run = runs[0];
    if (run === undefined) {
      return null;
    }
    return this.requireState(run.id);
  }

  private async findExistingByLegacyFleetRunId(
    legacyFleetRunId: string
  ): Promise<ExecutionRunWithNodes | null> {
    const runs = await this.deps.store.listRuns({
      kind: "fleet",
      legacyFleetRunId
    });
    const run = runs[0];
    if (run === undefined) {
      return null;
    }
    return this.requireState(run.id);
  }

  private async ensureMissionNode(
    state: ExecutionRunWithNodes,
    mission: Mission,
    input: Omit<ExecutionRunNodeCreateInput, "executionRunId"> | undefined
  ): Promise<ExecutionRunWithNodes> {
    if (state.nodes.some((node) => node.legacyMissionId === mission.id)) {
      return state;
    }
    if (input === undefined) {
      throw new Error(
        `LegacyExecutionRunMigrator: no node input for mission "${mission.id}".`
      );
    }
    return this.service.createNode({
      ...input,
      executionRunId: state.run.id
    });
  }

  private requireNodeForMission(
    state: ExecutionRunWithNodes,
    legacyMissionId: string
  ): ExecutionRunWithNodes["nodes"][number] {
    const node = state.nodes.find((entry) => entry.legacyMissionId === legacyMissionId);
    if (node === undefined) {
      throw new Error(
        `LegacyExecutionRunMigrator: no execution node for mission "${legacyMissionId}".`
      );
    }
    return node;
  }

  private async transitionRunToStatus(
    executionRunId: string,
    targetStatus: ExecutionRunStatus
  ): Promise<void> {
    const run = await this.deps.store.getRun(executionRunId);
    if (run === null) {
      throw new Error(`LegacyExecutionRunMigrator: no run with id "${executionRunId}".`);
    }
    for (const nextStatus of findTransitionPath(
      validExecutionRunTransitions,
      run.status,
      targetStatus,
      `run "${executionRunId}"`
    )) {
      await this.deps.store.transitionRun(executionRunId, nextStatus);
    }
  }

  private async transitionNodeToStatus(
    executionNodeId: string,
    targetStatus: ExecutionNodeStatus
  ): Promise<void> {
    const node = await this.deps.store.getNode(executionNodeId);
    if (node === null) {
      throw new Error(`LegacyExecutionRunMigrator: no node with id "${executionNodeId}".`);
    }
    for (const nextStatus of findTransitionPath(
      validExecutionNodeTransitions,
      node.status,
      targetStatus,
      `node "${executionNodeId}"`
    )) {
      await this.deps.store.transitionNode(executionNodeId, nextStatus);
    }
  }

  private async requireState(executionRunId: string): Promise<ExecutionRunWithNodes> {
    const state = await this.service.get(executionRunId);
    if (state === null) {
      throw new Error(`LegacyExecutionRunMigrator: no run with id "${executionRunId}".`);
    }
    return state;
  }

  private async listExecutionRunStates(): Promise<readonly ExecutionRunWithNodes[]> {
    const runs = await this.deps.store.listRuns();
    const states: ExecutionRunWithNodes[] = [];
    for (const run of runs) {
      states.push({
        run,
        nodes: await this.deps.store.listNodes(run.id)
      });
    }
    return states;
  }
}

interface LegacyNodeCoverageRef {
  readonly executionRunId: string;
  readonly executionNodeId: string;
}

interface LegacyCoverageIndex {
  readonly singleRunByLegacyMissionId: ReadonlyMap<string, string>;
  readonly nodeByLegacyMissionId: ReadonlyMap<string, LegacyNodeCoverageRef>;
}

interface LegacyFleetRunCommandBuild {
  readonly command: CreateExecutionRunCommand | null;
  readonly validationError: string | null;
}

function tryBuildLegacyFleetRunCommand(
  input: LegacyFleetRunExecutionRunInput
): LegacyFleetRunCommandBuild {
  try {
    return {
      command: legacyFleetRunToExecutionRunCommand(input),
      validationError: null
    };
  } catch (error) {
    return {
      command: null,
      validationError: errorMessage(error)
    };
  }
}

function createExistingNodeByMissionId(
  state: ExecutionRunWithNodes | null
): ReadonlyMap<string, ExecutionRunWithNodes["nodes"][number]> {
  const nodes = new Map<string, ExecutionRunWithNodes["nodes"][number]>();
  for (const node of state?.nodes ?? []) {
    if (node.legacyMissionId !== undefined && !nodes.has(node.legacyMissionId)) {
      nodes.set(node.legacyMissionId, node);
    }
  }
  return nodes;
}

function collectFleetNodeStatusDryRuns(
  fleetRun: FleetRun,
  missions: readonly Mission[],
  existingNodeByMissionId: ReadonlyMap<string, ExecutionRunWithNodes["nodes"][number]>
): readonly LegacyFleetRunNodeStatusDryRun[] {
  const laneMissions = safeCollectFleetLaneMissions(fleetRun, missions);
  if (laneMissions === null) {
    return [];
  }
  return laneMissions.map((entry) => {
    const existingNode = existingNodeByMissionId.get(entry.mission.id);
    return {
      missionId: entry.mission.id,
      executionNodeId: existingNode?.id ?? null,
      willCreateNode: existingNode === undefined,
      expectedNodeStatus: missionStatusToExecutionNodeStatus(entry.mission.status)
    };
  });
}

function collectExpectedFleetMissionIds(
  fleetRun: FleetRun,
  missions: readonly Mission[]
): readonly string[] {
  const laneMissions = safeCollectFleetLaneMissions(fleetRun, missions);
  if (laneMissions !== null) {
    return uniqueStrings(laneMissions.map((entry) => entry.mission.id));
  }

  const explicitMissionIds = fleetRunMissionIds(fleetRun);
  if (explicitMissionIds.length > 0) {
    return explicitMissionIds;
  }

  return uniqueStrings(missionsForFleetRun(fleetRun, missions).map((mission) => mission.id));
}

function collectFleetMigrationWarnings(
  fleetRun: FleetRun,
  missions: readonly Mission[]
): readonly LegacyExecutionRunMigrationWarning[] {
  const targetMissions = collectFleetWarningMissions(fleetRun, missions);
  const targetStarIds = uniqueStrings(targetMissions.map((mission) => mission.targetStarId));
  if (targetStarIds.length <= 1) {
    return [];
  }

  const missionIds = uniqueStrings(targetMissions.map((mission) => mission.id));
  return [
    {
      kind: "mixed-target-fleet",
      fleetRunId: fleetRun.id,
      missionIds,
      targetStarIds,
      message: `LegacyExecutionRunMigrator: fleet "${fleetRun.id}" spans ${targetStarIds.length} mission targets.`
    }
  ];
}

function collectFleetWarningMissions(
  fleetRun: FleetRun,
  missions: readonly Mission[]
): readonly Mission[] {
  const laneMissions = safeCollectFleetLaneMissions(fleetRun, missions);
  if (laneMissions !== null) {
    return laneMissions.map((entry) => entry.mission);
  }
  return missionsForFleetRun(fleetRun, missions);
}

function safeCollectFleetLaneMissions(
  fleetRun: FleetRun,
  missions: readonly Mission[]
): readonly FleetLaneMission[] | null {
  try {
    return collectFleetLaneMissions(fleetRun, missions);
  } catch {
    return null;
  }
}

function createLegacyCoverageIndex(
  states: readonly ExecutionRunWithNodes[]
): LegacyCoverageIndex {
  const singleRunByLegacyMissionId = new Map<string, string>();
  const nodeByLegacyMissionId = new Map<string, LegacyNodeCoverageRef>();

  for (const state of states) {
    if (
      state.run.kind === "single" &&
      state.run.legacyMissionId !== undefined &&
      !singleRunByLegacyMissionId.has(state.run.legacyMissionId)
    ) {
      singleRunByLegacyMissionId.set(state.run.legacyMissionId, state.run.id);
    }

    for (const node of state.nodes) {
      if (node.legacyMissionId !== undefined && !nodeByLegacyMissionId.has(node.legacyMissionId)) {
        nodeByLegacyMissionId.set(node.legacyMissionId, {
          executionRunId: state.run.id,
          executionNodeId: node.id
        });
      }
    }
  }

  return {
    singleRunByLegacyMissionId,
    nodeByLegacyMissionId
  };
}

function createMissionCoverageRow(
  mission: Mission,
  index: LegacyCoverageIndex
): LegacyMissionMigrationCoverageRow {
  const nodeRef = index.nodeByLegacyMissionId.get(mission.id);
  const runId = nodeRef?.executionRunId ?? index.singleRunByLegacyMissionId.get(mission.id) ?? null;
  return {
    kind: "mission",
    missionId: mission.id,
    ...(mission.fleetRunId !== undefined ? { fleetRunId: mission.fleetRunId } : {}),
    executionRunId: runId,
    executionNodeId: nodeRef?.executionNodeId ?? null,
    migrated: nodeRef !== undefined,
    expectedRunStatus: missionStatusToExecutionRunStatus(mission.status),
    expectedNodeStatus: missionStatusToExecutionNodeStatus(mission.status)
  };
}

function createUnmigratedMissionRow(
  row: LegacyMissionMigrationCoverageRow
): LegacyExecutionRunUnmigratedRow {
  return {
    kind: "mission",
    id: row.missionId,
    reason: "missing-execution-node",
    ...(row.fleetRunId !== undefined ? { fleetRunId: row.fleetRunId } : {})
  };
}

function createUnmigratedFleetRunRow(
  row: LegacyFleetRunMigrationCoverageRow
): LegacyExecutionRunUnmigratedRow {
  const reason: LegacyExecutionRunUnmigratedReason =
    row.validationError !== null
      ? "invalid-fleet-run"
      : row.executionRunId === null
        ? "missing-execution-run"
        : "missing-lane-nodes";
  return {
    kind: "fleetRun",
    id: row.fleetRunId,
    reason,
    ...(row.unmigratedMissionIds.length > 0
      ? { missingMissionIds: row.unmigratedMissionIds }
      : {}),
    ...(row.validationError !== null ? { validationError: row.validationError } : {})
  };
}

function summarizeCoverage(
  rows: readonly { readonly migrated: boolean }[]
): LegacyMigrationCoverageSummary {
  const migrated = rows.filter((row) => row.migrated).length;
  return {
    total: rows.length,
    migrated,
    unmigrated: rows.length - migrated
  };
}

export function legacyMissionToExecutionRunCommand(
  mission: Mission,
  options: LegacyMissionExecutionRunOptions = {}
): CreateExecutionRunCommand {
  return {
    run: {
      kind: "single",
      title: options.title ?? `Mission ${mission.id}`,
      target: options.target ?? { kind: "project", starId: mission.targetStarId },
      topology: {
        kind: "single",
        rootNodeIds: [mission.id],
        waves: [{ index: 0, nodeIds: [mission.id], dependsOnWaveIndexes: [] }]
      },
      legacyMissionId: mission.id
    },
    nodes: [
      legacyMissionToNodeInput(mission, {
        kind: "mission",
        waveIndex: 0,
        laneId: null,
        dependsOnNodeIds: []
      })
    ]
  };
}

export function legacyFleetRunToExecutionRunCommand(
  input: LegacyFleetRunExecutionRunInput
): CreateExecutionRunCommand {
  const waves = sortedWaves(input.fleetRun.waves);
  const laneMissions = collectFleetLaneMissions(input.fleetRun, input.missions);
  const laneMissionsByRef = new Map(
    laneMissions.map((entry) => [fleetLaneRef(entry.wave.index, entry.laneId), entry])
  );

  return {
    run: {
      kind: "fleet",
      title: input.title ?? `Fleet ${input.fleetRun.integrationBranch}`,
      target: input.target ?? input.fleetRun.target ?? inferFleetTarget(input.fleetRun, input.missions),
      topology: {
        kind: "fleet",
        rootNodeIds: waves[0]?.laneIds ?? [],
        waves: waves.map((wave, index) => ({
          index: wave.index,
          nodeIds: wave.laneIds,
          dependsOnWaveIndexes: waves.slice(0, index).map((previous) => previous.index)
        }))
      },
      legacyFleetRunId: input.fleetRun.id
    },
    nodes: waves.flatMap((wave, index) => {
      const dependsOnNodeIds = waves
        .slice(0, index)
        .flatMap((previous) => previous.laneIds);
      return wave.laneIds.flatMap((laneId) => {
        const laneMission = laneMissionsByRef.get(fleetLaneRef(wave.index, laneId));
        if (laneMission === undefined) {
          return [];
        }
        return [
          legacyMissionToNodeInput(laneMission.mission, {
            kind: "fleet-lane",
            waveIndex: wave.index,
            laneId,
            dependsOnNodeIds
          })
        ];
      });
    })
  };
}

export function missionStatusToExecutionNodeStatus(
  status: MissionStatus
): ExecutionNodeStatus {
  switch (status) {
    case "draft":
      return "draft";
    case "planned":
      return "planned";
    case "running":
      return "running";
    case "awaiting":
      return "awaiting";
    case "reviewing":
      return "reviewing";
    case "blocked":
      return "blocked";
    case "complete":
      return "succeeded";
    case "cancelled":
      return "cancelled";
    default:
      return assertNever(status);
  }
}

export function missionStatusToExecutionRunStatus(status: MissionStatus): ExecutionRunStatus {
  switch (status) {
    case "draft":
    case "planned":
      return "draft";
    case "running":
    case "reviewing":
      return "running";
    case "awaiting":
      return "awaiting";
    case "blocked":
      return "blocked";
    case "complete":
      return "succeeded";
    case "cancelled":
      return "cancelled";
    default:
      return assertNever(status);
  }
}

export function fleetRunStatusToExecutionRunStatus(
  status: FleetRunStatus
): ExecutionRunStatus {
  switch (status) {
    case "pending":
      return "draft";
    case "running":
      return "running";
    case "blocked":
      return "blocked";
    case "succeeded":
      return "succeeded";
    case "failed":
      return "failed";
    case "aborted":
      return "aborted";
    default:
      return assertNever(status);
  }
}

function legacyMissionToNodeInput(
  mission: Mission,
  options: {
    readonly kind: ExecutionRunNodeCreateInput["kind"];
    readonly waveIndex: number | null;
    readonly laneId: string | null;
    readonly dependsOnNodeIds: readonly string[];
  }
): Omit<ExecutionRunNodeCreateInput, "executionRunId"> {
  return {
    kind: options.kind,
    targetStarId: mission.targetStarId,
    prompt: mission.prompt,
    runtime: mission.runtime,
    role: mission.role,
    sandboxMode: mission.sandboxMode,
    worktreePath: mission.worktreePath,
    waveIndex: options.waveIndex,
    laneId: options.laneId,
    dependsOnNodeIds: options.dependsOnNodeIds,
    legacyMissionId: mission.id
  };
}

function collectFleetLaneMissions(
  fleetRun: FleetRun,
  missions: readonly Mission[]
): readonly FleetLaneMission[] {
  const missionsById = new Map<string, Mission>();
  for (const mission of missions) {
    if (missionsById.has(mission.id)) {
      throw new Error(
        `LegacyExecutionRunMigrator: duplicate mission "${mission.id}" supplied.`
      );
    }
    missionsById.set(mission.id, mission);
  }

  const laneMissions: FleetLaneMission[] = [];
  for (const wave of sortedWaves(fleetRun.waves)) {
    wave.laneIds.forEach((laneId, laneIndex) => {
      const mission = resolveLaneMission(fleetRun, wave, laneId, laneIndex, missions, missionsById);
      if (mission === null) {
        return;
      }
      assertMissionMatchesLane(fleetRun, wave, laneId, mission);
      laneMissions.push({ mission, wave, laneId });
    });
  }
  return laneMissions;
}

function resolveLaneMission(
  fleetRun: FleetRun,
  wave: FleetWaveState,
  laneId: string,
  laneIndex: number,
  missions: readonly Mission[],
  missionsById: ReadonlyMap<string, Mission>
): Mission | null {
  const missionId = wave.missionIds[laneIndex];
  if (missionId !== undefined && missionId.length > 0) {
    const mission = missionsById.get(missionId);
    if (mission === undefined) {
      throw new Error(
        `LegacyExecutionRunMigrator: fleet "${fleetRun.id}" wave ${wave.index} lane "${laneId}" references mission "${missionId}" that was not supplied.`
      );
    }
    return mission;
  }
  return (
    missions.find(
      (mission) =>
        mission.fleetRunId === fleetRun.id &&
        mission.waveIndex === wave.index &&
        mission.laneId === laneId
    ) ?? null
  );
}

function assertMissionMatchesLane(
  fleetRun: FleetRun,
  wave: FleetWaveState,
  laneId: string,
  mission: Mission
): void {
  if (mission.fleetRunId !== undefined && mission.fleetRunId !== fleetRun.id) {
    throw new Error(
      `LegacyExecutionRunMigrator: mission "${mission.id}" belongs to fleet "${mission.fleetRunId}", not "${fleetRun.id}".`
    );
  }
  if (mission.waveIndex !== undefined && mission.waveIndex !== wave.index) {
    throw new Error(
      `LegacyExecutionRunMigrator: mission "${mission.id}" belongs to wave ${mission.waveIndex}, not ${wave.index}.`
    );
  }
  if (mission.laneId !== undefined && mission.laneId !== laneId) {
    throw new Error(
      `LegacyExecutionRunMigrator: mission "${mission.id}" belongs to lane "${mission.laneId}", not "${laneId}".`
    );
  }
}

function inferFleetTarget(fleetRun: FleetRun, missions: readonly Mission[]): FleetTarget {
  const missionTargets = new Set(
    missions
      .filter((mission) => mission.fleetRunId === undefined || mission.fleetRunId === fleetRun.id)
      .map((mission) => mission.targetStarId)
  );
  if (missionTargets.size === 0) {
    return { kind: "home" };
  }
  if (missionTargets.size > 1) {
    throw new Error(
      `LegacyExecutionRunMigrator: cannot infer one target for fleet "${fleetRun.id}" from mixed mission targets.`
    );
  }
  const [targetStarId] = missionTargets;
  if (targetStarId === undefined || targetStarId === "andromeda-home") {
    return { kind: "home" };
  }
  return { kind: "project", starId: targetStarId };
}

function sortedWaves(waves: readonly FleetWaveState[]): readonly FleetWaveState[] {
  return [...waves].sort((left, right) => left.index - right.index);
}

function fleetLaneRef(waveIndex: number, laneId: string): string {
  return `${waveIndex}:${laneId}`;
}

function missionsForFleetRun(
  fleetRun: FleetRun,
  missions: readonly Mission[]
): readonly Mission[] {
  const missionIds = new Set(fleetRunMissionIds(fleetRun));
  return missions.filter(
    (mission) => mission.fleetRunId === fleetRun.id || missionIds.has(mission.id)
  );
}

function fleetRunMissionIds(fleetRun: FleetRun): readonly string[] {
  return uniqueStrings([
    ...fleetRun.missionIds,
    ...fleetRun.waves.flatMap((wave) => wave.missionIds)
  ].filter((missionId) => missionId.length > 0));
}

function uniqueStrings(values: readonly string[]): readonly string[] {
  const unique: string[] = [];
  const seen = new Set<string>();
  for (const value of values) {
    if (!seen.has(value)) {
      seen.add(value);
      unique.push(value);
    }
  }
  return unique;
}

function errorMessage(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

function findTransitionPath<TStatus extends string>(
  transitions: Readonly<Record<TStatus, readonly TStatus[]>>,
  from: TStatus,
  to: TStatus,
  context: string
): readonly TStatus[] {
  if (from === to) {
    return [];
  }

  const visited = new Set<TStatus>([from]);
  const queue: Array<{ readonly status: TStatus; readonly path: readonly TStatus[] }> = [
    { status: from, path: [] }
  ];
  for (let index = 0; index < queue.length; index += 1) {
    const entry = queue[index];
    if (entry === undefined) {
      continue;
    }
    for (const next of transitions[entry.status]) {
      if (visited.has(next)) {
        continue;
      }
      const path = [...entry.path, next];
      if (next === to) {
        return path;
      }
      visited.add(next);
      queue.push({ status: next, path });
    }
  }

  throw new Error(
    `LegacyExecutionRunMigrator: cannot transition ${context} from "${from}" to "${to}".`
  );
}

function assertNever(value: never): never {
  throw new Error(`LegacyExecutionRunMigrator: unhandled legacy status "${String(value)}".`);
}
