import { describe, expect, it } from "vitest";
import { renderToStaticMarkup } from "react-dom/server";

import { FleetDetailView } from "./FleetsTab";
import type { FleetRun, Mission } from "@andromeda/shared/domain/types";

function fleet(): FleetRun {
  return {
    id: "fleet-x",
    specPath: "docs/dev-spec.md",
    integrationBranch: "fleet/run-test",
    baseSha: "0123456789abcdef",
    status: "running",
    waves: [
      {
        index: 0,
        laneIds: ["L0"],
        missionIds: ["m0"],
        merged: true
      },
      {
        index: 1,
        laneIds: ["L1", "L2"],
        missionIds: ["m1", ""],
        merged: false
      }
    ],
    missionIds: ["m0", "m1"],
    createdAt: new Date(0).toISOString()
  };
}

function mission(id: string, laneId: string, status: Mission["status"]): Mission {
  return {
    id,
    targetStarId: "andromeda-home",
    prompt: "do work",
    runtime: "andromeda-agent",
    role: "implementer",
    sandboxMode: "workspace-write",
    worktreePath: `/tmp/.claude/worktrees/lane-${laneId}`,
    status,
    eventStreamId: `evt-${id}`,
    reviewBundleId: null,
    memoryLinkIds: [],
    lastTurnAt: null,
    fleetRunId: "fleet-x",
    laneId,
    waveIndex: 0
  };
}

describe("FleetDetailView", () => {
  it("renders the wave map with one card per lane and shows mission status", () => {
    const html = renderToStaticMarkup(
      <FleetDetailView
        detail={{
          fleet: fleet(),
          missions: [
            mission("m0", "L0", "awaiting"),
            mission("m1", "L1", "running")
          ]
        }}
        onAbortLane={async () => {}}
        onAbortRun={async () => {}}
      />
    );

    // Header
    expect(html).toContain("integration: fleet/run-test");
    expect(html).toContain("base: 0123456789");
    // Wave 0 merged + Wave 1 not merged
    expect(html).toContain("Wave 0");
    expect(html).toContain("[MERGED]");
    expect(html).toContain("Wave 1");
    // Lane cards present
    expect(html).toContain("data-lane-id=\"L0\"");
    expect(html).toContain("data-lane-id=\"L1\"");
    expect(html).toContain("data-lane-id=\"L2\"");
    // L0 awaiting → "awaiting (lane done)" label
    expect(html).toContain("awaiting (lane done)");
    // L1 running shows mission id prefix
    expect(html).toContain("mission m1");
    // L2 has no mission yet
    expect(html).toContain("not yet spawned");
  });

  it("disables abort button for terminal missions", () => {
    const html = renderToStaticMarkup(
      <FleetDetailView
        detail={{
          fleet: fleet(),
          missions: [mission("m0", "L0", "complete")]
        }}
        onAbortLane={async () => {}}
        onAbortRun={async () => {}}
      />
    );
    // L0 mission is complete → its abort button should be disabled
    // (The fleet itself is still 'running' so the run-level abort stays enabled.)
    const laneSection = html.split("data-lane-id=\"L0\"")[1] ?? "";
    const cardEnd = laneSection.indexOf("</li>");
    const justL0Card = cardEnd === -1 ? laneSection : laneSection.slice(0, cardEnd);
    expect(justL0Card).toContain("disabled");
  });
});
