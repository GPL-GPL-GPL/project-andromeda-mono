import { describe, expect, it } from "vitest";

import {
  DEFAULT_ANTHROPIC_MODEL,
  DEFAULT_MODEL_SELECTION
} from "@andromeda/shared/domain/types";
import type { FleetTarget, ModelSelection } from "@andromeda/shared/domain/types";

import { planWaves } from "../fleets/dagPlanner";
import { parseSpec } from "../fleets/specParser";
import type { DeployPlan, Lane, Wave } from "../fleets/types";

import { InMemoryExecutionRunStore } from "./executionRunStore";
import {
  buildFleetExecutionRunCommand,
  buildFleetExecutionRunCommandFromPlan,
  buildFleetTopologyPlan,
  buildSingleExecutionRunCommand
} from "./executionRunPlanner";
import { ExecutionRunService } from "./executionRunService";

const PROJECT_TARGET = { kind: "project", starId: "star-1" } satisfies FleetTarget;

const HAIKU_MODEL_SELECTION: ModelSelection = {
  requested: {
    ...DEFAULT_ANTHROPIC_MODEL,
    id: "claude-haiku-4-5",
    displayName: "Claude Haiku 4.5",
    family: "claude-haiku",
    version: "4.5"
  },
  effective: {
    ...DEFAULT_ANTHROPIC_MODEL,
    id: "claude-haiku-4-5",
    displayName: "Claude Haiku 4.5",
    family: "claude-haiku",
    version: "4.5"
  },
  routingPolicy: "fixed",
  fallbackModelIds: []
};

function fleetSpec(): string {
  return `# Native execution fleet

## Lane A - Foundation

### Scope
Create the native execution plan foundation.

### File boundary
Allowed:
- \`packages/runtime/src/runs/foundation.ts\`
Must not modify:
- \`apps/**\`

### Dependencies
None.

### Agent brief
> Build the foundation.

## Lane B - Builder

### Scope
Build command construction.

### File boundary
Allowed:
- \`packages/runtime/src/runs/builder.ts\`
Must not modify:
- \`apps/**\`

### Dependencies
Hard deps on Lane A.

### Agent brief
> Build the command builder.

## Lane C - Validation

### Scope
Build command validation.

### File boundary
Allowed:
- \`packages/runtime/src/runs/validation.ts\`
Must not modify:
- \`apps/**\`

### Dependencies
Hard deps on Lane A.
Soft deps on Lane B.

### Agent brief
> Build the validation layer.

## Lane D - Tests

### Scope
Test the native execution planner.

### File boundary
Allowed:
- \`packages/runtime/src/runs/planner.test.ts\`
Must not modify:
- \`apps/**\`

### Dependencies
Hard deps on Lane B and Lane C.

### Agent brief
> Test the planner.
`;
}

function parsedFleet(): { readonly lanes: readonly Lane[]; readonly waves: readonly Wave[] } {
  const lanes = parseSpec(fleetSpec());
  return { lanes, waves: planWaves(lanes) };
}

describe("ExecutionRun native planner", () => {
  it("builds a single-run command without legacy mission state", async () => {
    const command = buildSingleExecutionRunCommand({
      title: "Native single run",
      target: PROJECT_TARGET,
      prompt: "Implement the task.",
      nodeId: "single-node"
    });

    expect(command.run).toEqual({
      kind: "single",
      title: "Native single run",
      target: PROJECT_TARGET,
      topology: {
        kind: "single",
        rootNodeIds: ["single-node"],
        waves: [{ index: 0, nodeIds: ["single-node"], dependsOnWaveIndexes: [] }]
      }
    });
    expect(command.nodes).toEqual([
      {
        kind: "mission",
        targetStarId: "star-1",
        prompt: "Implement the task.",
        runtime: "andromeda-agent",
        role: "implementer",
        modelSelection: DEFAULT_MODEL_SELECTION,
        sandboxMode: "workspace-write",
        worktreePath: null,
        waveIndex: 0,
        laneId: null,
        dependsOnNodeIds: []
      }
    ]);

    const service = new ExecutionRunService({ store: new InMemoryExecutionRunStore() });
    const created = await service.create(command);

    expect(created.run.legacyMissionId).toBeUndefined();
    expect(created.run.legacyFleetRunId).toBeUndefined();
    expect(created.nodes).toHaveLength(1);
    expect(created.nodes[0]?.legacyMissionId).toBeUndefined();
  });

  it("builds a fleet-run command from parsed lanes and planned waves", async () => {
    const { lanes, waves } = parsedFleet();
    const command = buildFleetExecutionRunCommand({
      title: "Native fleet run",
      target: PROJECT_TARGET,
      lanes,
      waves
    });

    expect(command.run.topology).toEqual({
      kind: "fleet",
      rootNodeIds: ["A"],
      waves: [
        { index: 0, nodeIds: ["A"], dependsOnWaveIndexes: [] },
        { index: 1, nodeIds: ["B", "C"], dependsOnWaveIndexes: [0] },
        { index: 2, nodeIds: ["D"], dependsOnWaveIndexes: [1] }
      ]
    });
    expect(command.nodes?.map((node) => node.laneId)).toEqual(["A", "B", "C", "D"]);
    expect(command.nodes?.find((node) => node.laneId === "B")).toMatchObject({
      kind: "fleet-lane",
      waveIndex: 1,
      dependsOnNodeIds: ["A"]
    });
    expect(command.nodes?.find((node) => node.laneId === "D")).toMatchObject({
      waveIndex: 2,
      dependsOnNodeIds: ["B", "C"]
    });
    expect(command.nodes?.find((node) => node.laneId === "C")?.prompt).toContain(
      "Soft dependencies: `B`"
    );
    expect(command.nodes?.find((node) => node.laneId === "A")?.prompt).toContain(
      "Build the foundation."
    );
    expect(command.nodes?.map((node) => node.modelSelection)).toEqual([
      DEFAULT_MODEL_SELECTION,
      DEFAULT_MODEL_SELECTION,
      DEFAULT_MODEL_SELECTION,
      DEFAULT_MODEL_SELECTION
    ]);

    const service = new ExecutionRunService({ store: new InMemoryExecutionRunStore() });
    const created = await service.create(command);

    expect(created.run.kind).toBe("fleet");
    expect(created.run.legacyFleetRunId).toBeUndefined();
    expect(created.nodes).toHaveLength(4);
    expect(created.nodes.every((node) => node.legacyMissionId === undefined)).toBe(true);
  });

  it("normalizes supplied wave maps and builds commands from deploy plans", () => {
    const { lanes } = parsedFleet();
    const suppliedWaves: readonly Wave[] = [
      { index: 2, laneIds: ["D"] },
      { index: 0, laneIds: ["A"] },
      { index: 1, laneIds: ["B", "C"] }
    ];
    const plan = {
      specPath: "C:/tmp/native-fleet.md",
      lanes,
      waves: suppliedWaves
    } satisfies DeployPlan;
    const topology = buildFleetTopologyPlan(lanes, suppliedWaves);
    const command = buildFleetExecutionRunCommandFromPlan({
      title: "Deploy plan fleet",
      target: PROJECT_TARGET,
      plan,
      lanePromptBuilder: ({ lane }) => `Run lane ${lane.id}.`
    });

    expect(topology.waves.map((wave) => wave.index)).toEqual([0, 1, 2]);
    expect(topology.waveIndexByLaneId.get("D")).toBe(2);
    expect(command.run.topology.waves.map((wave) => wave.index)).toEqual([0, 1, 2]);
    expect(command.nodes?.map((node) => node.prompt)).toEqual([
      "Run lane A.",
      "Run lane B.",
      "Run lane C.",
      "Run lane D."
    ]);
  });

  it("propagates model defaults and lane overrides into execution nodes", () => {
    const { lanes, waves } = parsedFleet();
    const command = buildFleetExecutionRunCommand({
      title: "Model-aware fleet",
      target: PROJECT_TARGET,
      modelSelection: HAIKU_MODEL_SELECTION,
      lanes: lanes.map((lane) =>
        lane.id === "B"
          ? { ...lane, modelSelection: DEFAULT_MODEL_SELECTION }
          : lane
      ),
      waves
    });

    expect(command.nodes?.find((node) => node.laneId === "A")?.modelSelection).toEqual(
      HAIKU_MODEL_SELECTION
    );
    expect(command.nodes?.find((node) => node.laneId === "B")?.modelSelection).toEqual(
      DEFAULT_MODEL_SELECTION
    );
  });

  it("rejects invalid native fleet topology", () => {
    const { lanes } = parsedFleet();

    expect(() =>
      buildFleetExecutionRunCommand({
        title: "Invalid",
        target: PROJECT_TARGET,
        lanes: [],
        waves: []
      })
    ).toThrow(/at least one lane/u);

    expect(() =>
      buildFleetExecutionRunCommand({
        title: "Invalid",
        target: PROJECT_TARGET,
        lanes,
        waves: [{ index: 0, laneIds: ["A", "B", "C", "D"] }]
      })
    ).toThrow(/later wave than dependency/u);

    expect(() =>
      buildFleetExecutionRunCommand({
        title: "Invalid",
        target: PROJECT_TARGET,
        lanes,
        waves: [{ index: 0, laneIds: ["A", "missing"] }]
      })
    ).toThrow(/unknown lane "missing"/u);

    expect(() =>
      buildSingleExecutionRunCommand({
        title: "Home target",
        target: { kind: "home" },
        prompt: "Run against home."
      })
    ).toThrow(/targetStarId is required/u);
  });
});
