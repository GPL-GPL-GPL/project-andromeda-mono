import { describe, expect, it, beforeEach, vi } from "vitest";
import { renderToStaticMarkup } from "react-dom/server";

import {
  buildExecutionRunFleetLaunchPayload,
  FleetOrchestrator,
  resolveFleetTargetStarId
} from "./FleetOrchestrator";

function stubFleetApi(overrides: Record<string, unknown> = {}): void {
  const fleet = {
    compile: vi.fn(),
    parseSpec: vi.fn(),
    start: vi.fn(),
    list: vi.fn(),
    get: vi.fn(),
    abortLane: vi.fn(),
    abortRun: vi.fn(),
    onEvent: vi.fn(() => () => {}),
    ...overrides
  };
  const executionRun = {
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
    onEvent: vi.fn(() => () => {})
  };
  // Bypass strict Window typing — we only need the fleet API to satisfy
  // FleetOrchestrator's `window.andromeda?.fleet` access during render.
  (globalThis as { window?: unknown }).window = {
    andromeda: { fleet, executionRun }
  };
}

function clearFleetApi(): void {
  delete (globalThis as { window?: unknown }).window;
}

describe("FleetOrchestrator", () => {
  beforeEach(() => {
    stubFleetApi();
  });

  it("renders the input mode with prose textarea + file upload + compile button", () => {
    const html = renderToStaticMarkup(
      <FleetOrchestrator
        catalog={[]}
        composerStarId={null}
        onLaunched={() => {}}
      />
    );

    expect(html).toContain("Fleet Orchestrator");
    expect(html).toContain("Describe the project");
    expect(html).toContain("Or upload a plan markdown");
    expect(html).toContain("data-testid=\"fleet-orchestrator-prose\"");
    expect(html).toContain("data-testid=\"fleet-orchestrator-compile\"");
    // Default target = home
    expect(html).toContain("Home base");
    // newProject radio exists but is disabled (attribute order may vary)
    expect(html).toContain("value=\"newProject\"");
    expect(html).toContain("disabled");
  });

  it("renders an unavailable card when window.andromeda.fleet is missing", () => {
    clearFleetApi();

    const html = renderToStaticMarkup(
      <FleetOrchestrator catalog={[]} composerStarId={null} onLaunched={() => {}} />
    );

    expect(html).toContain("Fleet Orchestrator unavailable");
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

  it("resolves native fleet targets for home and project launches", () => {
    expect(resolveFleetTargetStarId({ kind: "home" }, null)).toBe("andromeda-home");
    expect(resolveFleetTargetStarId({ kind: "project", starId: "project-1" }, null)).toBe(
      "project-1"
    );
  });
});
