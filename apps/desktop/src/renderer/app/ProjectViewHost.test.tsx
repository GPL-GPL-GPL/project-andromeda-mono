import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";

import { DEFAULT_MODEL_SELECTION } from "@andromeda/shared/domain/types";
import type {
  ExecutionRun,
  ExecutionRunNode,
  ProjectExecutionActivity,
  ProjectStar
} from "@andromeda/shared/domain/types";

import {
  buildProjectActiveMissionDescriptors,
  buildProjectViewportStar,
  ProjectViewHost
} from "./ProjectViewHost";

function makeProjectStar(overrides: Partial<ProjectStar> = {}): ProjectStar {
  return {
    catalogEntry: {
      id: "project-1",
      name: "Project One",
      absolutePath: "C:/projects/project-one",
      stack: { languages: ["TypeScript"], frameworks: [], packageManagers: [], runtimes: [] },
      gitState: {
        branch: null,
        remoteUrl: null,
        hasUncommittedChanges: false,
        aheadBy: 0,
        behindBy: 0
      },
      metrics: {
        linesOfCode: 100,
        fileCount: 10,
        lastScannedAt: "2026-04-28T10:00:00.000Z",
        linesByLanguage: { TypeScript: 100 }
      },
      readmeSummary: null,
      devActions: [],
      localUrls: [],
      lifecycle: "selected"
    },
    position: { x: 900, y: 12, z: -400 },
    radius: 7,
    surfaceDensity: 0.4,
    lodState: "inspection",
    overlays: [],
    activeMissionIds: [],
    activeWorkerIds: [],
    collisionZoneIds: [],
    memoryNodeIds: [],
    usageLedgerIds: [],
    ...overrides
  };
}

function makeRun(overrides: Partial<ExecutionRun> = {}): ExecutionRun {
  return {
    id: "run-1",
    kind: "fleet",
    status: "running",
    title: "Fleet",
    target: { kind: "project", starId: "project-1" },
    topology: {
      kind: "fleet",
      rootNodeIds: ["node-a"],
      waves: [{ index: 0, nodeIds: ["node-a"], dependsOnWaveIndexes: [] }]
    },
    createdAt: "2026-04-28T10:00:00.000Z",
    updatedAt: "2026-04-28T10:01:00.000Z",
    ...overrides
  };
}

function makeNode(overrides: Partial<ExecutionRunNode> = {}): ExecutionRunNode {
  return {
    id: "node-a",
    executionRunId: "run-1",
    kind: "fleet-lane",
    status: "running",
    targetStarId: "project-1",
    prompt: "Do work",
    runtime: "andromeda-agent",
    role: "implementer",
    modelSelection: DEFAULT_MODEL_SELECTION,
    sandboxMode: "workspace-write",
    worktreePath: null,
    waveIndex: 0,
    laneId: "A",
    dependsOnNodeIds: [],
    createdAt: "2026-04-28T10:00:00.000Z",
    updatedAt: "2026-04-28T10:01:00.000Z",
    ...overrides
  };
}

function makeActivity(
  nodes: readonly ExecutionRunNode[],
  liveSessionNodeIds: readonly string[] = nodes.map((node) => node.id)
): ProjectExecutionActivity {
  return {
    projectId: "project-1",
    summary: {
      projectId: "project-1",
      activeRunCount: 1,
      totalRunCount: 1,
      activeNodeCount: nodes.length,
      totalNodeCount: nodes.length,
      blockedNodeCount: 0,
      awaitingNodeCount: 0,
      reviewingNodeCount: 0,
      terminalNodeCount: 0,
      modelBreakdown: [],
      signal: "active",
      updatedAt: "2026-04-28T10:01:00.000Z"
    },
    liveSessionNodeIds,
    runs: [{ run: makeRun(), nodes }]
  };
}

describe("ProjectViewHost", () => {
  it("renders the scoped project viewport shell", () => {
    const html = renderToStaticMarkup(
      <ProjectViewHost
        projectId="project-1"
        projectStars={[makeProjectStar()]}
        onBack={() => {}}
      />
    );

    expect(html).toContain("data-component=\"andromeda-project-view-host\"");
    expect(html).toContain("data-component=\"andromeda-project-planet-viewport\"");
    expect(html).toContain("data-component=\"andromeda-project-planet-canvas\"");
    expect(html).toContain("Project One");
  });

  it("scopes one real project star without changing its material inputs", () => {
    const star = makeProjectStar();
    const scoped = buildProjectViewportStar(star);

    expect(scoped.catalogEntry).toBe(star.catalogEntry);
    expect(scoped.radius).toBe(star.radius);
    expect(scoped.surfaceDensity).toBe(star.surfaceDensity);
    expect(scoped.position).toEqual({ x: 260, y: 0, z: 0 });
  });

  it("maps active project nodes to active mission descriptors", () => {
    expect(
      buildProjectActiveMissionDescriptors(
        makeActivity([
          makeNode({ id: "node-a", status: "running" }),
          makeNode({ id: "node-b", status: "succeeded" }),
          makeNode({ id: "node-c", targetStarId: "project-2" })
        ]),
        "project-1"
      )
    ).toEqual([
      {
        missionId: "execution-run:run-1:node:node-a",
        targetStarId: "project-1",
        runtime: "andromeda-agent",
        fleetRunId: "run-1"
      }
    ]);
  });

  it("does not render durable active nodes without a live backend session", () => {
    expect(
      buildProjectActiveMissionDescriptors(
        makeActivity([makeNode({ id: "node-a", status: "running" })], []),
        "project-1"
      )
    ).toEqual([]);
  });
});
