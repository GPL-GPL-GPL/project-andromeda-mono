import { renderToStaticMarkup } from "react-dom/server";
import { beforeEach, describe, expect, it, vi } from "vitest";

import type { ProjectStar } from "@andromeda/shared/domain/types";

import { OperationsWorkspace } from "./OperationsWorkspace";

function stubExecutionRunApi(): void {
  (globalThis as { window?: unknown }).window = {
    andromeda: {
      executionRun: {
        listRuns: vi.fn(),
        getRun: vi.fn(),
        inspectAudit: vi.fn(),
        createSingleRun: vi.fn(),
        previewGitInit: vi.fn(),
        initializeGit: vi.fn(),
        compileFleetPlan: vi.fn(),
        parseFleetPlan: vi.fn(),
        startNode: vi.fn(),
        followUpNode: vi.fn(),
        completeNode: vi.fn(),
        abortNode: vi.fn(),
        abortRun: vi.fn(),
        revealWorktree: vi.fn(),
        mergeWorktree: vi.fn(),
        discardWorktree: vi.fn(),
        onEvent: vi.fn(() => vi.fn())
      }
    }
  };
}

function star(): ProjectStar {
  return {
    catalogEntry: {
      id: "project-1",
      name: "Project One",
      absolutePath: "C:/work/project-one",
      stack: {
        languages: ["TypeScript"],
        frameworks: ["React"],
        packageManagers: ["npm"],
        runtimes: ["node"]
      },
      gitState: {
        branch: "main",
        remoteUrl: null,
        hasUncommittedChanges: false,
        aheadBy: 0,
        behindBy: 0
      },
      metrics: {
        linesOfCode: 1200,
        fileCount: 42,
        lastScannedAt: new Date(0).toISOString(),
        linesByLanguage: { TypeScript: 1200 }
      },
      readmeSummary: null,
      devActions: [],
      localUrls: [],
      lifecycle: "selected"
    },
    position: { x: 0, y: 0, z: 0 },
    radius: 1,
    surfaceDensity: 1,
    lodState: "standard",
    overlays: [],
    activeMissionIds: [],
    activeWorkerIds: [],
    collisionZoneIds: [],
    memoryNodeIds: [],
    usageLedgerIds: []
  };
}

describe("OperationsWorkspace", () => {
  beforeEach(() => {
    delete (globalThis as { window?: unknown }).window;
    stubExecutionRunApi();
  });

  it("renders one Mission Control surface without legacy mission or fleet tabs", () => {
    const html = renderToStaticMarkup(
      <OperationsWorkspace composerStarId="project-1" stars={[star()]} />
    );

    expect(html).toContain("andromeda-operations-workspace");
    expect(html).toContain("andromeda-execution-runs-workspace");
    expect(html).toContain("Mission Control");
    expect(html).toContain("Single agent");
    expect(html).toContain("Fleet");
    expect(html).not.toContain("data-view=\"missions\"");
    expect(html).not.toContain("data-view=\"fleets\"");
    expect(html).not.toContain("compat");
    expect(html).not.toContain("andromeda-missions-tab");
    expect(html).not.toContain("andromeda-fleets-tab");
  });
});
