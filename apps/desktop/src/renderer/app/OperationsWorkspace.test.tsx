import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";

import type { ProjectStar } from "@andromeda/shared/domain/types";

import {
  DEFAULT_OPERATIONS_WORKSPACE_VIEW,
  OperationsWorkspace
} from "./OperationsWorkspace";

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

function findViewTab(html: string, view: string): string {
  const match = html.match(new RegExp(`<button[^>]*data-view="${view}"[^>]*>`));
  expect(match).not.toBeNull();
  return match?.[0] ?? "";
}

describe("OperationsWorkspace", () => {
  it("renders runs as the default operations view before compatibility views", () => {
    const html = renderToStaticMarkup(
      <OperationsWorkspace
        composerStarId="project-1"
        stars={[star()]}
        view={DEFAULT_OPERATIONS_WORKSPACE_VIEW}
        onViewChange={() => {}}
        onMissionsChanged={() => {}}
      />
    );

    expect(html).toContain("andromeda-operations-workspace");
    expect(DEFAULT_OPERATIONS_WORKSPACE_VIEW).toBe("runs");
    expect(html).toContain("data-view=\"runs\"");
    expect(html.indexOf("data-view=\"runs\"")).toBeLessThan(html.indexOf("data-view=\"missions\""));
    expect(html.indexOf("data-view=\"missions\"")).toBeLessThan(html.indexOf("data-view=\"fleets\""));
    expect(findViewTab(html, "runs")).toContain("data-default-view=\"true\"");
    expect(html).toContain("andromeda-execution-runs-workspace");
    expect(html).toContain("Execution run API unavailable");
    expect(html).not.toContain("andromeda-missions-tab");
  });

  it("marks mission and fleet tabs as compatibility views", () => {
    const html = renderToStaticMarkup(
      <OperationsWorkspace
        composerStarId="project-1"
        stars={[star()]}
        view="missions"
        onViewChange={() => {}}
        onMissionsChanged={() => {}}
      />
    );

    expect(findViewTab(html, "missions")).toContain("aria-label=\"Missions compatibility view\"");
    expect(findViewTab(html, "missions")).toContain("data-compatibility-view=\"true\"");
    expect(findViewTab(html, "fleets")).toContain("aria-label=\"Fleets compatibility view\"");
    expect(findViewTab(html, "fleets")).toContain("data-compatibility-view=\"true\"");
    expect(findViewTab(html, "runs")).toContain("data-compatibility-view=\"false\"");
    expect(html).toContain("andromeda-operations-compatibility-badge");
    expect(html).toContain("andromeda-missions-tab");
  });
});
