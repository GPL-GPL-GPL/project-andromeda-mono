import { describe, expect, it } from "vitest";

import type { RendererDiagnostics } from "@andromeda/shared/domain/types";

import { RendererHealthMonitor } from "./rendererHealthMonitor";

function diagnostics(overrides: Partial<RendererDiagnostics> = {}): RendererDiagnostics {
  const lastFrameMs = overrides.lastFrameMs ?? 16;
  const averageFrameMs = overrides.averageFrameMs ?? lastFrameMs;
  return {
    framesPerSecond: averageFrameMs > 0 ? 1000 / averageFrameMs : 0,
    lastFrameMs,
    averageFrameMs,
    frameCount: overrides.frameCount ?? 1,
    drawCalls: 12,
    triangleCount: 20_000,
    devicePixelRatio: 1,
    starCount: 8,
    activeShipCount: 0,
    geometryCount: 4,
    textureCount: 1,
    materialCount: 4,
    shaderProgramCount: 2,
    geometryMemoryBytes: 4,
    textureMemoryBytes: 1,
    selectedObjectId: null,
    sampledAt: "1970-01-01T00:00:00.000Z",
    ...overrides
  };
}

describe("RendererHealthMonitor", () => {
  it("dedupes repeated low-fps issues until the cooldown expires", () => {
    const monitor = new RendererHealthMonitor({ cooldownMs: 1_000 }, 0);

    expect(monitor.record(diagnostics({ lastFrameMs: 36 }), 0)).toEqual([]);

    const firstIssues = monitor.record(diagnostics({ lastFrameMs: 36 }), 100);
    expect(firstIssues.map((issue) => issue.id)).toContain("render.fps.low");

    const suppressedIssues = monitor.record(diagnostics({ lastFrameMs: 36 }), 200);
    expect(suppressedIssues.map((issue) => issue.id)).not.toContain("render.fps.low");

    const resumedIssues = monitor.record(diagnostics({ lastFrameMs: 36 }), 1_200);
    expect(resumedIssues.map((issue) => issue.id)).toContain("render.fps.low");
  });

  it("classifies frame spikes and ship-correlated slow windows", () => {
    const monitor = new RendererHealthMonitor({ cooldownMs: 0 }, 0);

    monitor.record(diagnostics({ lastFrameMs: 16 }), 0);
    const spikeIssues = monitor.record(diagnostics({ lastFrameMs: 95 }), 100);
    expect(spikeIssues.map((issue) => issue.id)).toContain("render.frame.spike");
    expect(spikeIssues.find((issue) => issue.id === "render.frame.spike")?.severity).toBe(
      "critical"
    );

    const shipIssues = monitor.record(
      diagnostics({
        lastFrameMs: 28,
        activeShipCount: 14,
        drawCalls: 48
      }),
      200
    );
    expect(shipIssues.map((issue) => issue.id)).toContain("render.shipCount.correlated");
  });

  it("detects material growth and summarizes the session", () => {
    const monitor = new RendererHealthMonitor({ cooldownMs: 0, windowSize: 4 }, 0);

    monitor.record(diagnostics({ materialCount: 4 }), 0);
    monitor.record(diagnostics({ materialCount: 5 }), 100);
    monitor.record(diagnostics({ materialCount: 8 }), 200);
    const issues = monitor.record(diagnostics({ materialCount: 11 }), 300);

    expect(issues.map((issue) => issue.id)).toContain("render.materials.growing");

    const summary = monitor.summarize(400);
    expect(summary.sampleCount).toBe(4);
    expect(summary.maxMaterialCount).toBe(11);
    expect(summary.issueCounts["render.materials.growing"]).toBe(1);
    expect(summary.mostCommonIssueId).toBe("render.materials.growing");
  });
});
