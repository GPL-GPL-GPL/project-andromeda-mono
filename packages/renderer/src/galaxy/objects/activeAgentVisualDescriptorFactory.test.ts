import { describe, expect, it } from "vitest";

import { DEFAULT_MODEL_SELECTION } from "@andromeda/shared/domain/types";
import type {
  ExecutionNodeStatus,
  ExecutionRun,
  ExecutionRunNode,
  ExecutionRunStatus,
  FleetTarget
} from "@andromeda/shared/domain/types";

import {
  ANDROMEDA_HOME_TARGET_STAR_ID,
  ActiveAgentVisualDescriptorFactory,
  executionRunNodeMissionId
} from "./activeAgentVisualDescriptorFactory";
import {
  assertTokenMaterialReference,
  type ActiveAgentShipVisualDescriptor,
  type MissionTrailVisualDescriptor
} from "./visualObjectDescriptors";

const timestamp = "2026-04-28T00:00:00.000Z";

function executionRun(
  overrides: {
    readonly id?: string;
    readonly kind?: ExecutionRun["kind"];
    readonly status?: ExecutionRunStatus;
    readonly target?: FleetTarget;
    readonly legacyFleetRunId?: string;
  } = {}
): ExecutionRun {
  const kind = overrides.kind ?? "fleet";
  return {
    id: overrides.id ?? "run-1",
    kind,
    status: overrides.status ?? "running",
    title: "Run",
    target: overrides.target ?? { kind: "project", starId: "star-1" },
    topology: {
      kind,
      rootNodeIds: ["node-1"],
      waves: [{ index: 0, nodeIds: ["node-1"], dependsOnWaveIndexes: [] }]
    },
    ...(overrides.legacyFleetRunId !== undefined
      ? { legacyFleetRunId: overrides.legacyFleetRunId }
      : {}),
    createdAt: timestamp,
    updatedAt: timestamp
  };
}

function executionNode(
  id: string,
  status: ExecutionNodeStatus,
  overrides: {
    readonly executionRunId?: string;
    readonly targetStarId?: string;
    readonly laneId?: string | null;
  } = {}
): ExecutionRunNode {
  return {
    id,
    executionRunId: overrides.executionRunId ?? "run-1",
    kind: "fleet-lane",
    status,
    targetStarId: overrides.targetStarId ?? "star-1",
    prompt: "Do work.",
    runtime: "andromeda-agent",
    role: "implementer",
    modelSelection: DEFAULT_MODEL_SELECTION,
    sandboxMode: "workspace-write",
    worktreePath: null,
    waveIndex: 0,
    laneId: overrides.laneId ?? id,
    dependsOnNodeIds: [],
    createdAt: timestamp,
    updatedAt: timestamp
  };
}

function activeAgentShips(
  descriptors: ReturnType<ActiveAgentVisualDescriptorFactory["createExecutionRunDescriptors"]>
): readonly ActiveAgentShipVisualDescriptor[] {
  return descriptors.filter(
    (descriptor): descriptor is ActiveAgentShipVisualDescriptor =>
      descriptor.kind === "active-agent-ship"
  );
}

function missionTrails(
  descriptors: ReturnType<ActiveAgentVisualDescriptorFactory["createExecutionRunDescriptors"]>
): readonly MissionTrailVisualDescriptor[] {
  return descriptors.filter(
    (descriptor): descriptor is MissionTrailVisualDescriptor =>
      descriptor.kind === "mission-trail"
  );
}

function executionDescriptorIds(runId: string, nodeId: string): readonly [string, string] {
  const missionId = executionRunNodeMissionId(runId, nodeId);
  return [`active-agent-ship:${missionId}`, `mission-trail:${missionId}`];
}

describe("ActiveAgentVisualDescriptorFactory", () => {
  it("creates the active ship and trail descriptor pair for each mission", () => {
    const factory = new ActiveAgentVisualDescriptorFactory();

    const descriptors = factory.createManyDescriptors([
      {
        missionId: "mission-alpha",
        targetStarId: "star-alpha",
        runtime: "andromeda-agent",
        fleetRunId: "fleet-1"
      },
      {
        missionId: "mission-beta",
        targetStarId: "andromeda-home",
        runtime: "andromeda-agent"
      }
    ]);

    expect(descriptors.map((descriptor) => descriptor.id)).toEqual([
      "active-agent-ship:mission-alpha",
      "mission-trail:mission-alpha",
      "active-agent-ship:mission-beta",
      "mission-trail:mission-beta"
    ]);
    expect(descriptors[0]).toMatchObject({
      kind: "active-agent-ship",
      state: {
        missionId: "mission-alpha",
        targetStarId: "star-alpha",
        runtime: "andromeda-agent",
        fleetRunId: "fleet-1",
        material: {
          baseColorToken: "runtimeIdentity.andromedaAgent",
          opacity: 0.92
        }
      }
    });
    expect(descriptors[1]).toMatchObject({
      kind: "mission-trail",
      state: {
        missionId: "mission-alpha",
        material: {
          baseColorToken: "runtimeIdentity.andromedaAgent",
          opacity: 0.7
        }
      }
    });
    expect(descriptors[2]?.state).not.toHaveProperty("fleetRunId");
  });

  it("creates descriptors only for active ExecutionRun nodes in active runs", () => {
    const factory = new ActiveAgentVisualDescriptorFactory();
    const run = executionRun({ id: "run-active", status: "running" });
    const activeStatuses: readonly ExecutionNodeStatus[] = [
      "running",
      "awaiting",
      "reviewing",
      "blocked"
    ];
    const inactiveStatuses: readonly ExecutionNodeStatus[] = [
      "draft",
      "planned",
      "succeeded",
      "failed",
      "aborted",
      "cancelled"
    ];

    const descriptors = factory.createExecutionRunDescriptors({
      run,
      nodes: [...activeStatuses, ...inactiveStatuses].map((status) =>
        executionNode(`node-${status}`, status, { executionRunId: run.id })
      )
    });

    expect(descriptors.map((descriptor) => descriptor.id)).toEqual(
      activeStatuses.flatMap((status) => executionDescriptorIds(run.id, `node-${status}`))
    );
    expect(
      factory.createExecutionRunDescriptors({
        run: executionRun({ id: "run-draft", status: "draft" }),
        nodes: [executionNode("node-running", "running", { executionRunId: "run-draft" })]
      })
    ).toEqual([]);
  });

  it("uses deterministic ExecutionRun node ids without colliding across runs", () => {
    const factory = new ActiveAgentVisualDescriptorFactory();
    const runAlpha = executionRun({ id: "run-alpha" });
    const runBeta = executionRun({ id: "run-beta" });

    const descriptors = factory.createManyExecutionRunDescriptors([
      {
        run: runAlpha,
        nodes: [executionNode("worker", "running", { executionRunId: runAlpha.id })]
      },
      {
        run: runBeta,
        nodes: [executionNode("worker", "running", { executionRunId: runBeta.id })]
      }
    ]);
    const ids = descriptors.map((descriptor) => descriptor.id);

    expect(ids).toEqual([
      ...executionDescriptorIds("run-alpha", "worker"),
      ...executionDescriptorIds("run-beta", "worker")
    ]);
    expect(new Set(ids).size).toBe(ids.length);
    expect(
      factory
        .createManyExecutionRunDescriptors([
          {
            run: runAlpha,
            nodes: [executionNode("worker", "running", { executionRunId: runAlpha.id })]
          },
          {
            run: runBeta,
            nodes: [executionNode("worker", "running", { executionRunId: runBeta.id })]
          }
        ])
        .map((descriptor) => descriptor.id)
    ).toEqual(ids);
  });

  it("resolves ExecutionRun home and project targets for active ships", () => {
    const factory = new ActiveAgentVisualDescriptorFactory();
    const homeRun = executionRun({
      id: "run-home",
      target: { kind: "home" }
    });
    const projectRun = executionRun({
      id: "run-project",
      target: { kind: "project", starId: "star-project" }
    });

    const descriptors = factory.createManyExecutionRunDescriptors([
      {
        run: homeRun,
        nodes: [
          executionNode("node-home", "running", {
            executionRunId: homeRun.id,
            targetStarId: "composer-project"
          })
        ]
      },
      {
        run: projectRun,
        nodes: [
          executionNode("node-project", "running", {
            executionRunId: projectRun.id,
            targetStarId: "stale-node-target"
          })
        ]
      }
    ]);
    const ships = activeAgentShips(descriptors);

    expect(ships.map((ship) => ship.state.targetStarId)).toEqual([
      ANDROMEDA_HOME_TARGET_STAR_ID,
      "star-project"
    ]);
  });

  it("leaves duplicate source-node ids visible to registry duplicate detection", () => {
    const factory = new ActiveAgentVisualDescriptorFactory();
    const run = executionRun({ id: "run-duplicate" });

    const ids = factory
      .createExecutionRunDescriptors({
        run,
        nodes: [
          executionNode("node-duplicate", "running", { executionRunId: run.id }),
          executionNode("node-duplicate", "awaiting", { executionRunId: run.id })
        ]
      })
      .map((descriptor) => descriptor.id);

    expect(ids).toEqual([
      ...executionDescriptorIds(run.id, "node-duplicate"),
      ...executionDescriptorIds(run.id, "node-duplicate")
    ]);
    expect(new Set(ids).size).toBe(2);
  });

  it("projects ExecutionRun ship and trail materials as token references", () => {
    const factory = new ActiveAgentVisualDescriptorFactory();
    const run = executionRun({ id: "run-materials", legacyFleetRunId: "legacy-fleet" });

    const descriptors = factory.createExecutionRunDescriptors({
      run,
      nodes: [executionNode("node-materials", "running", { executionRunId: run.id })]
    });
    const [ship] = activeAgentShips(descriptors);
    const [trail] = missionTrails(descriptors);

    expect(ship?.state).toMatchObject({
      missionId: executionRunNodeMissionId(run.id, "node-materials"),
      targetStarId: "star-1",
      runtime: "andromeda-agent",
      fleetRunId: "legacy-fleet",
      material: {
        baseColorToken: "runtimeIdentity.andromedaAgent",
        opacity: 0.92
      }
    });
    expect(trail?.state.material).toEqual({
      baseColorToken: "runtimeIdentity.andromedaAgent",
      opacity: 0.7
    });
    if (ship === undefined || trail === undefined) {
      throw new Error("Expected ExecutionRun projection to create a ship and trail.");
    }
    expect(ship?.state.material).not.toHaveProperty("color");
    assertTokenMaterialReference(ship.state.material);
    assertTokenMaterialReference(trail.state.material);
  });
});
