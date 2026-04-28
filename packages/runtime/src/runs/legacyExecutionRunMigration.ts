import { createHash } from "node:crypto";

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

export const LEGACY_EXECUTION_RUN_MIGRATION_ARTIFACT_TYPE =
  "andromeda.runtime.legacy-execution-run-migration.parity.v1" as const;

const LEGACY_EXECUTION_RUN_MIGRATION_INPUTS_METADATA_VERSION =
  "legacy-execution-run-migration-inputs.v1" as const;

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

export type LegacyExecutionRunMigrationArtifactType =
  typeof LEGACY_EXECUTION_RUN_MIGRATION_ARTIFACT_TYPE;

export type LegacyExecutionRunMigrationArtifactStatus = "pass" | "fail";

export interface LegacyExecutionRunMigrationArtifactOptions {
  readonly generatedAt?: string;
}

export interface LegacyExecutionRunMigrationInputsMetadata {
  readonly metadataVersion: typeof LEGACY_EXECUTION_RUN_MIGRATION_INPUTS_METADATA_VERSION;
  readonly checksumAlgorithm: "sha256";
  readonly checksum: string;
  readonly missionCount: number;
  readonly fleetRunCount: number;
  readonly fleetLaneCount: number;
  readonly fleetMissionReferenceCount: number;
  readonly missionIds: readonly string[];
  readonly fleetRunIds: readonly string[];
}

export interface LegacyExecutionRunMigrationArtifactCoverage {
  readonly missions: LegacyMigrationCoverageSummary;
  readonly fleetRuns: LegacyMigrationCoverageSummary;
  readonly overall: LegacyMigrationCoverageSummary;
}

export interface LegacyExecutionRunMigrationArtifact {
  readonly artifactType: LegacyExecutionRunMigrationArtifactType;
  readonly status: LegacyExecutionRunMigrationArtifactStatus;
  readonly generatedAt: string;
  readonly migrationInputs: LegacyExecutionRunMigrationInputsMetadata;
  readonly coverage: LegacyExecutionRunMigrationArtifactCoverage;
  readonly blockingUnmigratedRows: readonly LegacyExecutionRunUnmigratedRow[];
  readonly warnings: readonly LegacyExecutionRunMigrationWarning[];
  readonly parityReport: LegacyExecutionRunParityReport;
}

export interface BuildLegacyExecutionRunMigrationArtifactInput {
  readonly input: LegacyExecutionRunParityInput;
  readonly report: LegacyExecutionRunParityReport;
  readonly generatedAt?: string;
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

  public async createReleaseArtifact(
    input: LegacyExecutionRunParityInput,
    options: LegacyExecutionRunMigrationArtifactOptions = {}
  ): Promise<LegacyExecutionRunMigrationArtifact> {
    const report = await this.summarizeLegacyCoverage(input);
    return buildLegacyExecutionRunMigrationArtifact({
      input,
      report,
      ...(options.generatedAt !== undefined ? { generatedAt: options.generatedAt } : {})
    });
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

export function buildLegacyExecutionRunMigrationArtifact(
  input: BuildLegacyExecutionRunMigrationArtifactInput
): LegacyExecutionRunMigrationArtifact {
  const parityReport = normalizeLegacyParityReport(input.report);
  const blockingUnmigratedRows = parityReport.unmigratedRows;

  return {
    artifactType: LEGACY_EXECUTION_RUN_MIGRATION_ARTIFACT_TYPE,
    status: blockingUnmigratedRows.length === 0 ? "pass" : "fail",
    generatedAt: input.generatedAt ?? new Date().toISOString(),
    migrationInputs: createLegacyMigrationInputsMetadata(input.input),
    coverage: {
      missions: parityReport.missionCoverage,
      fleetRuns: parityReport.fleetRunCoverage,
      overall: combineCoverageSummaries(
        parityReport.missionCoverage,
        parityReport.fleetRunCoverage
      )
    },
    blockingUnmigratedRows,
    warnings: parityReport.warnings,
    parityReport
  };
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

function combineCoverageSummaries(
  first: LegacyMigrationCoverageSummary,
  second: LegacyMigrationCoverageSummary
): LegacyMigrationCoverageSummary {
  return {
    total: first.total + second.total,
    migrated: first.migrated + second.migrated,
    unmigrated: first.unmigrated + second.unmigrated
  };
}

function normalizeLegacyParityReport(
  report: LegacyExecutionRunParityReport
): LegacyExecutionRunParityReport {
  return {
    missionCoverage: report.missionCoverage,
    fleetRunCoverage: report.fleetRunCoverage,
    missions: report.missions
      .map((row) => normalizeMissionCoverageRow(row))
      .sort(compareMissionCoverageRows),
    fleetRuns: report.fleetRuns
      .map((row) => normalizeFleetRunCoverageRow(row))
      .sort(compareFleetRunCoverageRows),
    unmigratedRows: report.unmigratedRows
      .map((row) => normalizeUnmigratedRow(row))
      .sort(compareUnmigratedRows),
    warnings: normalizeWarnings(report.warnings)
  };
}

function normalizeMissionCoverageRow(
  row: LegacyMissionMigrationCoverageRow
): LegacyMissionMigrationCoverageRow {
  return {
    kind: "mission",
    missionId: row.missionId,
    ...(row.fleetRunId !== undefined ? { fleetRunId: row.fleetRunId } : {}),
    executionRunId: row.executionRunId,
    executionNodeId: row.executionNodeId,
    migrated: row.migrated,
    expectedRunStatus: row.expectedRunStatus,
    expectedNodeStatus: row.expectedNodeStatus
  };
}

function normalizeFleetRunCoverageRow(
  row: LegacyFleetRunMigrationCoverageRow
): LegacyFleetRunMigrationCoverageRow {
  return {
    kind: "fleetRun",
    fleetRunId: row.fleetRunId,
    executionRunId: row.executionRunId,
    migrated: row.migrated,
    expectedRunStatus: row.expectedRunStatus,
    expectedMissionIds: sortStrings(row.expectedMissionIds),
    migratedMissionIds: sortStrings(row.migratedMissionIds),
    unmigratedMissionIds: sortStrings(row.unmigratedMissionIds),
    validationError: row.validationError,
    warnings: normalizeWarnings(row.warnings)
  };
}

function normalizeUnmigratedRow(
  row: LegacyExecutionRunUnmigratedRow
): LegacyExecutionRunUnmigratedRow {
  return {
    kind: row.kind,
    id: row.id,
    reason: row.reason,
    ...(row.fleetRunId !== undefined ? { fleetRunId: row.fleetRunId } : {}),
    ...(row.missingMissionIds !== undefined
      ? { missingMissionIds: sortStrings(row.missingMissionIds) }
      : {}),
    ...(row.validationError !== undefined ? { validationError: row.validationError } : {})
  };
}

function normalizeWarnings(
  warnings: readonly LegacyExecutionRunMigrationWarning[]
): readonly LegacyExecutionRunMigrationWarning[] {
  return warnings
    .map((warning) => ({
      kind: warning.kind,
      fleetRunId: warning.fleetRunId,
      missionIds: sortStrings(warning.missionIds),
      targetStarIds: sortStrings(warning.targetStarIds),
      message: warning.message
    }))
    .sort(compareWarnings);
}

function createLegacyMigrationInputsMetadata(
  input: LegacyExecutionRunParityInput
): LegacyExecutionRunMigrationInputsMetadata {
  const fleetRuns = input.fleetRuns ?? [];
  const stableInputs = {
    metadataVersion: LEGACY_EXECUTION_RUN_MIGRATION_INPUTS_METADATA_VERSION,
    missions: input.missions
      .map((mission) => ({
        id: mission.id,
        targetStarId: mission.targetStarId,
        prompt: mission.prompt,
        runtime: mission.runtime,
        role: mission.role,
        sandboxMode: mission.sandboxMode,
        worktreePath: mission.worktreePath,
        status: mission.status,
        fleetRunId: mission.fleetRunId ?? null,
        laneId: mission.laneId ?? null,
        waveIndex: mission.waveIndex ?? null
      }))
      .sort(compareStableValues),
    fleetRuns: fleetRuns
      .map((fleetRun) => ({
        id: fleetRun.id,
        specPath: fleetRun.specPath,
        integrationBranch: fleetRun.integrationBranch,
        baseSha: fleetRun.baseSha,
        status: fleetRun.status,
        target: fleetRun.target ?? null,
        missionIds: [...fleetRun.missionIds],
        waves: sortedWaves(fleetRun.waves).map((wave) => ({
          index: wave.index,
          laneIds: [...wave.laneIds],
          missionIds: [...wave.missionIds]
        }))
      }))
      .sort(compareStableValues)
  };

  return {
    metadataVersion: LEGACY_EXECUTION_RUN_MIGRATION_INPUTS_METADATA_VERSION,
    checksumAlgorithm: "sha256",
    checksum: createStableChecksum(stableInputs),
    missionCount: input.missions.length,
    fleetRunCount: fleetRuns.length,
    fleetLaneCount: fleetRuns.reduce(
      (total, fleetRun) =>
        total + fleetRun.waves.reduce((laneTotal, wave) => laneTotal + wave.laneIds.length, 0),
      0
    ),
    fleetMissionReferenceCount: fleetRuns.reduce(
      (total, fleetRun) => total + countFleetMissionReferences(fleetRun),
      0
    ),
    missionIds: sortStrings(input.missions.map((mission) => mission.id)),
    fleetRunIds: sortStrings(fleetRuns.map((fleetRun) => fleetRun.id))
  };
}

function countFleetMissionReferences(fleetRun: FleetRun): number {
  return (
    fleetRun.missionIds.filter((missionId) => missionId.length > 0).length +
    fleetRun.waves.reduce(
      (total, wave) =>
        total + wave.missionIds.filter((missionId) => missionId.length > 0).length,
      0
    )
  );
}

function createStableChecksum(value: unknown): string {
  const hash = createHash("sha256");
  hash.update(stableStringify(value), "utf8");
  return hash.digest("hex");
}

function stableStringify(value: unknown): string {
  if (value === null || typeof value !== "object") {
    return JSON.stringify(value);
  }

  if (Array.isArray(value)) {
    return `[${value.map((entry) => stableStringify(entry)).join(",")}]`;
  }

  const entries = Object.entries(value)
    .filter(([, entryValue]) => entryValue !== undefined)
    .sort(([left], [right]) => compareStrings(left, right));

  return `{${entries
    .map(([key, entryValue]) => `${JSON.stringify(key)}:${stableStringify(entryValue)}`)
    .join(",")}}`;
}

function compareStableValues(left: unknown, right: unknown): number {
  return compareStrings(stableStringify(left), stableStringify(right));
}

function compareMissionCoverageRows(
  left: LegacyMissionMigrationCoverageRow,
  right: LegacyMissionMigrationCoverageRow
): number {
  return (
    compareStrings(left.missionId, right.missionId) ||
    compareOptionalStrings(left.fleetRunId, right.fleetRunId)
  );
}

function compareFleetRunCoverageRows(
  left: LegacyFleetRunMigrationCoverageRow,
  right: LegacyFleetRunMigrationCoverageRow
): number {
  return compareStrings(left.fleetRunId, right.fleetRunId);
}

function compareUnmigratedRows(
  left: LegacyExecutionRunUnmigratedRow,
  right: LegacyExecutionRunUnmigratedRow
): number {
  return (
    compareStrings(left.kind, right.kind) ||
    compareStrings(left.id, right.id) ||
    compareStrings(left.reason, right.reason) ||
    compareOptionalStrings(left.fleetRunId, right.fleetRunId)
  );
}

function compareWarnings(
  left: LegacyExecutionRunMigrationWarning,
  right: LegacyExecutionRunMigrationWarning
): number {
  return (
    compareStrings(left.fleetRunId, right.fleetRunId) ||
    compareStrings(left.kind, right.kind) ||
    compareStrings(left.message, right.message)
  );
}

function sortStrings(values: readonly string[]): readonly string[] {
  return [...values].sort(compareStrings);
}

function compareOptionalStrings(left: string | undefined, right: string | undefined): number {
  return compareStrings(left ?? "", right ?? "");
}

function compareStrings(left: string, right: string): number {
  if (left < right) {
    return -1;
  }
  if (left > right) {
    return 1;
  }
  return 0;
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
