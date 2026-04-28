import { describe, expect, it } from "vitest";

import type {
  ExecutionNodeStatus,
  ExecutionRunStatus,
  FleetRun,
  FleetWaveState,
  Mission,
  MissionStatus
} from "@andromeda/shared/domain/types";

import { InMemoryExecutionRunStore } from "./executionRunStore";
import {
  LEGACY_EXECUTION_RUN_MIGRATION_ARTIFACT_TYPE,
  LegacyExecutionRunMigrator,
  legacyFleetRunToExecutionRunCommand,
  legacyMissionToExecutionRunCommand
} from "./legacyExecutionRunMigration";

function mission(overrides: Partial<Mission> = {}): Mission {
  return {
    id: "mission-1",
    targetStarId: "star-1",
    prompt: "Refactor the runtime boundary",
    runtime: "andromeda-agent",
    role: "implementer",
    sandboxMode: "workspace-write",
    worktreePath: null,
    status: "draft",
    eventStreamId: "event-stream-1",
    reviewBundleId: null,
    memoryLinkIds: [],
    lastTurnAt: null,
    ...overrides
  };
}

function fleetRun(
  waves: readonly FleetWaveState[],
  overrides: Partial<FleetRun> = {}
): FleetRun {
  return {
    id: "fleet-1",
    specPath: "C:/tmp/fleet.md",
    integrationBranch: "fleet/execution-run",
    baseSha: "abc123",
    status: "pending",
    waves,
    missionIds: waves.flatMap((wave) => wave.missionIds).filter((id) => id.length > 0),
    createdAt: "2026-04-28T00:00:00.000Z",
    ...overrides
  };
}

describe("LegacyExecutionRunMigrator", () => {
  it("translates and migrates a completed mission into a succeeded single execution run", async () => {
    const legacyMission = mission({
      id: "mission-complete",
      status: "complete",
      worktreePath: "C:/tmp/worktree"
    });
    const store = new InMemoryExecutionRunStore();
    const migrator = new LegacyExecutionRunMigrator({ store });

    const command = legacyMissionToExecutionRunCommand(legacyMission);
    const migrated = await migrator.migrateMission(legacyMission);
    const migratedAgain = await migrator.migrateMission(legacyMission);

    expect(command.run).toMatchObject({
      kind: "single",
      legacyMissionId: "mission-complete",
      target: { kind: "project", starId: "star-1" },
      topology: {
        kind: "single",
        rootNodeIds: ["mission-complete"],
        waves: [{ index: 0, nodeIds: ["mission-complete"], dependsOnWaveIndexes: [] }]
      }
    });
    expect(migrated.run.status).toBe("succeeded");
    expect(migrated.run.legacyMissionId).toBe("mission-complete");
    expect(migrated.nodes).toHaveLength(1);
    expect(migrated.nodes[0]).toMatchObject({
      kind: "mission",
      status: "succeeded",
      targetStarId: "star-1",
      worktreePath: "C:/tmp/worktree",
      legacyMissionId: "mission-complete"
    });
    expect(migratedAgain.run.id).toBe(migrated.run.id);
    expect(migratedAgain.nodes).toHaveLength(1);
    await expect(store.listRuns({ legacyMissionId: "mission-complete" })).resolves.toHaveLength(1);
  });

  it("projects fleet waves and lane missions into fleet execution nodes", async () => {
    const waves: FleetWaveState[] = [
      { index: 0, laneIds: ["lane-a"], missionIds: ["mission-a"], merged: true },
      {
        index: 1,
        laneIds: ["lane-b", "lane-c"],
        missionIds: ["mission-b", "mission-c"],
        merged: false
      }
    ];
    const legacyFleet = fleetRun(waves, { status: "running" });
    const missions = [
      mission({
        id: "mission-a",
        status: "complete",
        fleetRunId: legacyFleet.id,
        laneId: "lane-a",
        waveIndex: 0
      }),
      mission({
        id: "mission-b",
        status: "awaiting",
        fleetRunId: legacyFleet.id,
        laneId: "lane-b",
        waveIndex: 1
      }),
      mission({
        id: "mission-c",
        status: "running",
        fleetRunId: legacyFleet.id,
        laneId: "lane-c",
        waveIndex: 1
      })
    ];
    const store = new InMemoryExecutionRunStore();
    const migrator = new LegacyExecutionRunMigrator({ store });

    const command = legacyFleetRunToExecutionRunCommand({
      fleetRun: legacyFleet,
      missions,
      target: { kind: "project", starId: "star-fleet" },
      title: "Fleet migration"
    });
    const migrated = await migrator.migrateFleetRun({
      fleetRun: legacyFleet,
      missions,
      target: { kind: "project", starId: "star-fleet" },
      title: "Fleet migration"
    });

    expect(command.run).toMatchObject({
      kind: "fleet",
      title: "Fleet migration",
      legacyFleetRunId: "fleet-1",
      topology: {
        kind: "fleet",
        rootNodeIds: ["lane-a"],
        waves: [
          { index: 0, nodeIds: ["lane-a"], dependsOnWaveIndexes: [] },
          { index: 1, nodeIds: ["lane-b", "lane-c"], dependsOnWaveIndexes: [0] }
        ]
      }
    });
    expect(command.nodes?.map((node) => node.laneId)).toEqual([
      "lane-a",
      "lane-b",
      "lane-c"
    ]);
    expect(command.nodes?.find((node) => node.laneId === "lane-b")?.dependsOnNodeIds).toEqual([
      "lane-a"
    ]);
    expect(migrated.run.status).toBe("running");
    expect(migrated.run.legacyFleetRunId).toBe("fleet-1");
    expect(migrated.nodes).toHaveLength(3);
    expect(migrated.nodes.find((node) => node.legacyMissionId === "mission-a")?.status).toBe(
      "succeeded"
    );
    expect(migrated.nodes.find((node) => node.legacyMissionId === "mission-b")?.status).toBe(
      "awaiting"
    );
    expect(migrated.nodes.find((node) => node.legacyMissionId === "mission-c")?.status).toBe(
      "running"
    );
  });

  it("rejects a fleet wave that references an unsupplied mission", () => {
    const legacyFleet = fleetRun([
      { index: 0, laneIds: ["lane-a"], missionIds: ["missing-mission"], merged: false }
    ]);

    expect(() =>
      legacyFleetRunToExecutionRunCommand({
        fleetRun: legacyFleet,
        missions: [],
        target: { kind: "home" }
      })
    ).toThrow(/references mission "missing-mission"/);
  });

  it("uses the persisted fleet target when no migration override is supplied", () => {
    const legacyFleet = fleetRun(
      [{ index: 0, laneIds: ["lane-a"], missionIds: ["mission-a"], merged: false }],
      { target: { kind: "project", starId: "star-from-fleet" } }
    );
    const command = legacyFleetRunToExecutionRunCommand({
      fleetRun: legacyFleet,
      missions: [
        mission({
          id: "mission-a",
          fleetRunId: legacyFleet.id,
          laneId: "lane-a",
          waveIndex: 0
        })
      ]
    });

    expect(command.run.target).toEqual({ kind: "project", starId: "star-from-fleet" });
  });

  it("dry-runs a mission migration without mutating the run store", async () => {
    const legacyMission = mission({
      id: "mission-dry-run",
      status: "complete"
    });
    const store = new InMemoryExecutionRunStore();
    const migrator = new LegacyExecutionRunMigrator({ store });

    const dryRun = await migrator.dryRunMission(legacyMission);

    expect(dryRun).toMatchObject({
      kind: "mission",
      legacyMissionId: "mission-dry-run",
      existingExecutionRunId: null,
      existingExecutionNodeId: null,
      willCreateRun: true,
      willCreateNode: true,
      expectedRunStatus: "succeeded",
      expectedNodeStatus: "succeeded"
    });
    expect(dryRun.command.run.legacyMissionId).toBe("mission-dry-run");
    await expect(store.listRuns()).resolves.toHaveLength(0);
  });

  it("dry-runs a partial fleet migration and reports nodes that would be created", async () => {
    const waves: FleetWaveState[] = [
      {
        index: 0,
        laneIds: ["lane-a", "lane-b"],
        missionIds: ["mission-a", "mission-b"],
        merged: false
      }
    ];
    const legacyFleet = fleetRun(waves, { status: "running" });
    const missions = [
      mission({
        id: "mission-a",
        status: "complete",
        fleetRunId: legacyFleet.id,
        laneId: "lane-a",
        waveIndex: 0
      }),
      mission({
        id: "mission-b",
        status: "running",
        fleetRunId: legacyFleet.id,
        laneId: "lane-b",
        waveIndex: 0
      })
    ];
    const store = new InMemoryExecutionRunStore();
    const command = legacyFleetRunToExecutionRunCommand({
      fleetRun: legacyFleet,
      missions,
      target: { kind: "project", starId: "star-fleet" }
    });
    const existingRun = await store.createRun(command.run);
    const [firstNode] = command.nodes ?? [];
    if (firstNode === undefined) {
      throw new Error("Expected fleet command to create a node.");
    }
    await store.createNode({
      ...firstNode,
      executionRunId: existingRun.id
    });
    const migrator = new LegacyExecutionRunMigrator({ store });

    const dryRun = await migrator.dryRunFleetRun({
      fleetRun: legacyFleet,
      missions,
      target: { kind: "project", starId: "star-fleet" }
    });

    expect(dryRun).toMatchObject({
      kind: "fleetRun",
      legacyFleetRunId: "fleet-1",
      existingExecutionRunId: existingRun.id,
      willCreateRun: false,
      expectedRunStatus: "running",
      validationError: null
    });
    expect(dryRun.expectedMissionIds).toEqual(["mission-a", "mission-b"]);
    expect(dryRun.unmigratedMissionIds).toEqual(["mission-b"]);
    expect(dryRun.nodesToCreate.map((node) => node.legacyMissionId)).toEqual(["mission-b"]);
    expect(dryRun.nodeStatuses).toEqual([
      {
        missionId: "mission-a",
        executionNodeId: expect.any(String),
        willCreateNode: false,
        expectedNodeStatus: "succeeded"
      },
      {
        missionId: "mission-b",
        executionNodeId: null,
        willCreateNode: true,
        expectedNodeStatus: "running"
      }
    ]);
    await expect(store.listNodes(existingRun.id)).resolves.toHaveLength(1);
  });

  it("summarizes coverage, unmigrated rows, and mixed-target fleet warnings", async () => {
    const migratedMission = mission({ id: "mission-migrated", status: "complete" });
    const unmigratedMission = mission({ id: "mission-unmigrated", status: "planned" });
    const legacyFleet = fleetRun(
      [
        {
          index: 0,
          laneIds: ["lane-a", "lane-b"],
          missionIds: ["mission-fleet-a", "mission-fleet-b"],
          merged: false
        }
      ],
      { id: "fleet-mixed" }
    );
    const fleetMissions = [
      mission({
        id: "mission-fleet-a",
        targetStarId: "star-a",
        fleetRunId: legacyFleet.id,
        laneId: "lane-a",
        waveIndex: 0
      }),
      mission({
        id: "mission-fleet-b",
        targetStarId: "star-b",
        fleetRunId: legacyFleet.id,
        laneId: "lane-b",
        waveIndex: 0
      })
    ];
    const store = new InMemoryExecutionRunStore();
    const migrator = new LegacyExecutionRunMigrator({ store });
    await migrator.migrateMission(migratedMission);

    const report = await migrator.summarizeLegacyCoverage({
      missions: [migratedMission, unmigratedMission, ...fleetMissions],
      fleetRuns: [legacyFleet]
    });

    expect(report.missionCoverage).toEqual({ total: 4, migrated: 1, unmigrated: 3 });
    expect(report.fleetRunCoverage).toEqual({ total: 1, migrated: 0, unmigrated: 1 });
    expect(report.fleetRuns[0]).toMatchObject({
      fleetRunId: "fleet-mixed",
      executionRunId: null,
      expectedMissionIds: ["mission-fleet-a", "mission-fleet-b"],
      migratedMissionIds: [],
      unmigratedMissionIds: ["mission-fleet-a", "mission-fleet-b"],
      validationError: expect.stringContaining("mixed mission targets")
    });
    expect(report.unmigratedRows).toEqual(
      expect.arrayContaining([
        { kind: "mission", id: "mission-unmigrated", reason: "missing-execution-node" },
        {
          kind: "mission",
          id: "mission-fleet-a",
          reason: "missing-execution-node",
          fleetRunId: "fleet-mixed"
        },
        {
          kind: "fleetRun",
          id: "fleet-mixed",
          reason: "invalid-fleet-run",
          missingMissionIds: ["mission-fleet-a", "mission-fleet-b"],
          validationError: expect.stringContaining("mixed mission targets")
        }
      ])
    );
    expect(report.warnings).toEqual([
      {
        kind: "mixed-target-fleet",
        fleetRunId: "fleet-mixed",
        missionIds: ["mission-fleet-a", "mission-fleet-b"],
        targetStarIds: ["star-a", "star-b"],
        message: 'LegacyExecutionRunMigrator: fleet "fleet-mixed" spans 2 mission targets.'
      }
    ]);
  });

  it("creates a deterministic failing release artifact for parity blockers", async () => {
    const migratedMission = mission({ id: "mission-migrated", status: "complete" });
    const unmigratedMission = mission({ id: "mission-unmigrated", status: "planned" });
    const legacyFleet = fleetRun(
      [
        {
          index: 0,
          laneIds: ["lane-a", "lane-b"],
          missionIds: ["mission-fleet-a", "mission-fleet-b"],
          merged: false
        }
      ],
      { id: "fleet-mixed" }
    );
    const fleetMissions = [
      mission({
        id: "mission-fleet-a",
        targetStarId: "star-a",
        fleetRunId: legacyFleet.id,
        laneId: "lane-a",
        waveIndex: 0
      }),
      mission({
        id: "mission-fleet-b",
        targetStarId: "star-b",
        fleetRunId: legacyFleet.id,
        laneId: "lane-b",
        waveIndex: 0
      })
    ];
    const store = new InMemoryExecutionRunStore();
    const migrator = new LegacyExecutionRunMigrator({ store });
    await migrator.migrateMission(migratedMission);

    const generatedAt = "2026-04-28T12:00:00.000Z";
    const artifact = await migrator.createReleaseArtifact(
      {
        missions: [unmigratedMission, ...fleetMissions, migratedMission],
        fleetRuns: [legacyFleet]
      },
      { generatedAt }
    );
    const reorderedArtifact = await migrator.createReleaseArtifact(
      {
        missions: [migratedMission, ...[...fleetMissions].reverse(), unmigratedMission],
        fleetRuns: [legacyFleet]
      },
      { generatedAt }
    );

    expect(reorderedArtifact).toEqual(artifact);
    expect(artifact).toMatchObject({
      artifactType: LEGACY_EXECUTION_RUN_MIGRATION_ARTIFACT_TYPE,
      status: "fail",
      generatedAt,
      coverage: {
        missions: { total: 4, migrated: 1, unmigrated: 3 },
        fleetRuns: { total: 1, migrated: 0, unmigrated: 1 },
        overall: { total: 5, migrated: 1, unmigrated: 4 }
      },
      migrationInputs: {
        metadataVersion: "legacy-execution-run-migration-inputs.v1",
        checksumAlgorithm: "sha256",
        missionCount: 4,
        fleetRunCount: 1,
        fleetLaneCount: 2,
        fleetMissionReferenceCount: 4,
        missionIds: [
          "mission-fleet-a",
          "mission-fleet-b",
          "mission-migrated",
          "mission-unmigrated"
        ],
        fleetRunIds: ["fleet-mixed"]
      }
    });
    expect(artifact.migrationInputs.checksum).toMatch(/^[a-f0-9]{64}$/);
    expect(artifact.blockingUnmigratedRows).toEqual([
      {
        kind: "fleetRun",
        id: "fleet-mixed",
        reason: "invalid-fleet-run",
        missingMissionIds: ["mission-fleet-a", "mission-fleet-b"],
        validationError: expect.stringContaining("mixed mission targets")
      },
      {
        kind: "mission",
        id: "mission-fleet-a",
        reason: "missing-execution-node",
        fleetRunId: "fleet-mixed"
      },
      {
        kind: "mission",
        id: "mission-fleet-b",
        reason: "missing-execution-node",
        fleetRunId: "fleet-mixed"
      },
      {
        kind: "mission",
        id: "mission-unmigrated",
        reason: "missing-execution-node"
      }
    ]);
    expect(artifact.warnings).toEqual([
      {
        kind: "mixed-target-fleet",
        fleetRunId: "fleet-mixed",
        missionIds: ["mission-fleet-a", "mission-fleet-b"],
        targetStarIds: ["star-a", "star-b"],
        message: 'LegacyExecutionRunMigrator: fleet "fleet-mixed" spans 2 mission targets.'
      }
    ]);
  });

  it("marks the release artifact pass when all legacy rows have coverage", async () => {
    const legacyMission = mission({
      id: "mission-artifact-pass",
      status: "complete"
    });
    const store = new InMemoryExecutionRunStore();
    const migrator = new LegacyExecutionRunMigrator({ store });
    await migrator.migrateMission(legacyMission);

    const artifact = await migrator.createReleaseArtifact(
      { missions: [legacyMission] },
      { generatedAt: "2026-04-28T12:30:00.000Z" }
    );

    expect(artifact.status).toBe("pass");
    expect(artifact.blockingUnmigratedRows).toEqual([]);
    expect(artifact.coverage).toEqual({
      missions: { total: 1, migrated: 1, unmigrated: 0 },
      fleetRuns: { total: 0, migrated: 0, unmigrated: 0 },
      overall: { total: 1, migrated: 1, unmigrated: 0 }
    });
    expect(artifact.parityReport.missions).toEqual([
      expect.objectContaining({
        missionId: "mission-artifact-pass",
        migrated: true,
        expectedRunStatus: "succeeded",
        expectedNodeStatus: "succeeded"
      })
    ]);
  });

  it.each([
    ["planned", "planned", "draft"],
    ["running", "running", "running"],
    ["awaiting", "awaiting", "awaiting"],
    ["reviewing", "reviewing", "running"],
    ["blocked", "blocked", "blocked"],
    ["complete", "succeeded", "succeeded"],
    ["cancelled", "cancelled", "cancelled"]
  ] as const satisfies ReadonlyArray<
    readonly [MissionStatus, ExecutionNodeStatus, ExecutionRunStatus]
  >)(
    "preserves mission status parity for %s",
    async (status, expectedNodeStatus, expectedRunStatus) => {
      const legacyMission = mission({ id: `mission-${status}`, status });
      const store = new InMemoryExecutionRunStore();
      const migrator = new LegacyExecutionRunMigrator({ store });

      const migrated = await migrator.migrateMission(legacyMission);

      expect(migrated.run.status).toBe(expectedRunStatus);
      expect(migrated.nodes[0]?.status).toBe(expectedNodeStatus);
    }
  );
});
