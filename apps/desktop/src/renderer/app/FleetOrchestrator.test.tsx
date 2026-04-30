import { describe, expect, it, beforeEach, vi } from "vitest";
import { renderToStaticMarkup } from "react-dom/server";

import {
  buildExecutionRunFleetLaunchPayload,
  FleetOrchestrator,
  resolveFleetTargetStarId
} from "./FleetOrchestrator";

function stubExecutionRunApi(overrides: Record<string, unknown> = {}): void {
  const executionRun = {
    compileFleetPlan: vi.fn(),
    parseFleetPlan: vi.fn(),
    createFleetRunFromPlan: vi.fn(),
    createRun: vi.fn(),
    createSingleRun: vi.fn(),
    createFleetRun: vi.fn(),
    createNode: vi.fn(),
    getRun: vi.fn(),
    listRuns: vi.fn(),
    startNode: vi.fn(),
    followUpNode: vi.fn(),
    completeNode: vi.fn(),
    abortNode: vi.fn(),
    abortRun: vi.fn(),
    inspectAudit: vi.fn(),
    onEvent: vi.fn(() => () => {}),
    ...overrides
  };
  (globalThis as { window?: unknown }).window = {
    andromeda: { executionRun }
  };
}

function clearExecutionRunApi(): void {
  delete (globalThis as { window?: unknown }).window;
}

describe("FleetOrchestrator", () => {
  beforeEach(() => {
    stubExecutionRunApi();
  });

  it("renders the input mode with prose textarea, file upload, target picker, and compile button", () => {
    const html = renderToStaticMarkup(
      <FleetOrchestrator
        catalog={[]}
        catalogRoot="C:/projects"
        composerStarId={null}
        onLaunched={() => {}}
      />
    );

    expect(html).toContain("Fleet deployment");
    expect(html).toContain("Describe the project");
    expect(html).toContain("Or upload a plan markdown");
    expect(html).toContain("data-testid=\"fleet-orchestrator-prose\"");
    expect(html).toContain("data-testid=\"fleet-orchestrator-compile\"");
    expect(html).toContain("Home base");
    expect(html).toContain("value=\"newProject\"");
  });

  it("renders an unavailable card when ExecutionRun fleet planning is missing", () => {
    clearExecutionRunApi();

    const html = renderToStaticMarkup(
      <FleetOrchestrator catalog={[]} composerStarId={null} onLaunched={() => {}} />
    );

    expect(html).toContain("Fleet deployment unavailable");
    expect(html).toContain("preload bundle");
  });

  it("builds native ExecutionRun fleet launch payloads from compiled lanes", () => {
    expect(
      buildExecutionRunFleetLaunchPayload({
        title: "Compiled fleet",
        target: { kind: "project", starId: "project-1" },
        targetStarId: "project-1",
        specPath: "C:/repo/.claude/fleets/compile.md",
        lanes: [
          {
            id: "A",
            title: "Foundation",
            dependsOn: [],
            softDeps: [],
            ownedPaths: ["packages/runtime"],
            agentBrief: "Build the foundation.",
            rawScope: "Runtime scope",
            sourceLine: 3
          },
          {
            id: "B",
            title: "Tests",
            dependsOn: ["A"],
            softDeps: [],
            ownedPaths: ["tests/runtime"],
            agentBrief: "Test the foundation.",
            rawScope: "Test scope",
            sourceLine: 12
          }
        ],
        waves: [
          { index: 0, laneIds: ["A"] },
          { index: 1, laneIds: ["B"] }
        ]
      })
    ).toMatchObject({
      title: "Compiled fleet",
      target: { kind: "project", starId: "project-1" },
      targetStarId: "project-1",
      plan: {
        specPath: "C:/repo/.claude/fleets/compile.md",
        lanes: [
          { id: "A", agentBrief: "Build the foundation.", rawScope: "Runtime scope" },
          { id: "B", dependsOn: ["A"], sourceLine: 12 }
        ],
        waves: [
          { index: 0, laneIds: ["A"] },
          { index: 1, laneIds: ["B"] }
        ]
      }
    });
  });

  it("omits targetStarId for new project launches so main provisions the project", () => {
    expect(
      buildExecutionRunFleetLaunchPayload({
        title: "New project fleet",
        target: { kind: "newProject", name: "nova", repoLocation: "C:/projects" },
        specPath: "C:/repo/.claude/fleets/compile.md",
        lanes: [
          {
            id: "A",
            title: "Foundation",
            dependsOn: [],
            softDeps: [],
            ownedPaths: ["packages/runtime"],
            agentBrief: "Build the foundation.",
            rawScope: "Runtime scope",
            sourceLine: 3
          }
        ],
        waves: [{ index: 0, laneIds: ["A"] }]
      })
    ).not.toHaveProperty("targetStarId");
  });

  it("resolves native fleet targets for home, project, and new-project launches", () => {
    expect(resolveFleetTargetStarId({ kind: "home" }, null)).toBe("andromeda-home");
    expect(resolveFleetTargetStarId({ kind: "project", starId: "project-1" }, null)).toBe(
      "project-1"
    );
    expect(
      resolveFleetTargetStarId(
        { kind: "newProject", name: "nova", repoLocation: "C:/projects" },
        "project-1"
      )
    ).toBeUndefined();
  });
});
