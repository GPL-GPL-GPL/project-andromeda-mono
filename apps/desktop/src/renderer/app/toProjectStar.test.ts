import { describe, expect, it } from "vitest";

import type { ProjectCatalogEntry } from "@andromeda/shared/domain/types";

import {
  DEFAULT_LAYOUT_SETTINGS,
  DEFAULT_RING_DISTANCE_AXIS,
  DEFAULT_SIZE_AXIS,
  type LayoutSettings
} from "./layoutSettings";
import { toProjectStar } from "./toProjectStar";

function makeEntry(overrides: Partial<ProjectCatalogEntry>): ProjectCatalogEntry {
  return {
    id: overrides.id ?? "project-id",
    name: overrides.name ?? "project",
    absolutePath: overrides.absolutePath ?? "/tmp/project",
    stack: overrides.stack ?? {
      languages: [],
      frameworks: [],
      packageManagers: [],
      runtimes: []
    },
    gitState: overrides.gitState ?? {
      branch: null,
      remoteUrl: null,
      hasUncommittedChanges: false,
      aheadBy: 0,
      behindBy: 0
    },
    metrics: overrides.metrics ?? {
      linesOfCode: 0,
      fileCount: 0,
      lastScannedAt: "1970-01-01T00:00:00.000Z",
      linesByLanguage: {}
    },
    readmeSummary: overrides.readmeSummary ?? null,
    devActions: overrides.devActions ?? [],
    localUrls: overrides.localUrls ?? [],
    lifecycle: overrides.lifecycle ?? "selected"
  };
}

function withSettings(overrides: Partial<LayoutSettings>): LayoutSettings {
  return {
    ...DEFAULT_LAYOUT_SETTINGS,
    ...overrides
  };
}

describe("toProjectStar", () => {
  it("returns the same position whenever called with the same project id", () => {
    const entry = makeEntry({ id: "stable-id-001", metrics: {
      linesOfCode: 1500,
      fileCount: 12,
      lastScannedAt: "2026-01-01T00:00:00.000Z",
      linesByLanguage: { ts: 1500 }
    } });

    const a = toProjectStar(entry);
    const b = toProjectStar(entry);

    expect(a.position.x).toBe(b.position.x);
    expect(a.position.y).toBe(b.position.y);
    expect(a.position.z).toBe(b.position.z);
    expect(a.radius).toBe(b.radius);
  });

  it("places different ids at distinct positions on the ring", () => {
    const entryA = makeEntry({ id: "alpha-project" });
    const entryB = makeEntry({ id: "beta-project" });
    const entryC = makeEntry({ id: "gamma-project" });

    const positions = [entryA, entryB, entryC]
      .map((entry) => toProjectStar(entry).position)
      .map((position) => `${position.x.toFixed(4)}|${position.z.toFixed(4)}`);

    const distinct = new Set(positions);
    expect(distinct.size).toBe(3);
  });

  it("clamps the log-scaled star radius into the [2, 8] range and ring distance into [90, 280]", () => {
    const tinyProject = toProjectStar(
      makeEntry({
        id: "tiny",
        metrics: {
          linesOfCode: 0,
          fileCount: 0,
          lastScannedAt: "2026-01-01T00:00:00.000Z",
          linesByLanguage: {}
        }
      })
    );
    const hugeProject = toProjectStar(
      makeEntry({
        id: "huge",
        metrics: {
          linesOfCode: 100_000_000,
          fileCount: 100_000,
          lastScannedAt: "2026-01-01T00:00:00.000Z",
          linesByLanguage: { ts: 100_000_000 }
        }
      })
    );

    expect(tinyProject.radius).toBeGreaterThanOrEqual(2);
    expect(tinyProject.radius).toBeLessThanOrEqual(8);
    expect(hugeProject.radius).toBeGreaterThanOrEqual(2);
    expect(hugeProject.radius).toBeLessThanOrEqual(8);

    const tinyDistance = Math.hypot(tinyProject.position.x, tinyProject.position.z);
    const hugeDistance = Math.hypot(hugeProject.position.x, hugeProject.position.z);
    expect(tinyDistance).toBeGreaterThanOrEqual(89);
    expect(tinyDistance).toBeLessThanOrEqual(281);
    expect(hugeDistance).toBeGreaterThanOrEqual(89);
    expect(hugeDistance).toBeLessThanOrEqual(281);
  });

  it("applies a linear size curve when settings request it (small project shrinks, large project grows)", () => {
    const linearSettings = withSettings({
      size: { ...DEFAULT_SIZE_AXIS, mode: "linear", min: 1, max: 30, multiplier: 1 }
    });
    const small = toProjectStar(
      makeEntry({
        id: "small-linear",
        metrics: {
          linesOfCode: 1_000,
          fileCount: 5,
          lastScannedAt: "2026-01-01T00:00:00.000Z",
          linesByLanguage: { ts: 1_000 }
        }
      }),
      linearSettings
    );
    const large = toProjectStar(
      makeEntry({
        id: "large-linear",
        metrics: {
          linesOfCode: 50_000,
          fileCount: 200,
          lastScannedAt: "2026-01-01T00:00:00.000Z",
          linesByLanguage: { ts: 50_000 }
        }
      }),
      linearSettings
    );
    // Linear (loc * 0.003 * multiplier=1): 1k => 3, 50k => 150 (clamped to 30).
    // The point: large should be visibly bigger than small in linear mode,
    // not the ~1.7x ratio log10 produces at default settings.
    expect(large.radius).toBeGreaterThan(small.radius * 3);
  });

  it("respects custom min/max overrides for the size axis", () => {
    const tightSettings = withSettings({
      size: { ...DEFAULT_SIZE_AXIS, min: 5, max: 6 }
    });
    const tiny = toProjectStar(
      makeEntry({ id: "tiny-tight" }),
      tightSettings
    );
    const huge = toProjectStar(
      makeEntry({
        id: "huge-tight",
        metrics: {
          linesOfCode: 1_000_000,
          fileCount: 10_000,
          lastScannedAt: "2026-01-01T00:00:00.000Z",
          linesByLanguage: {}
        }
      }),
      tightSettings
    );
    expect(tiny.radius).toBe(5);
    expect(huge.radius).toBe(6);
  });

  it("widens the ring band when ring distance settings request it", () => {
    const wideSettings = withSettings({
      ringDistance: { ...DEFAULT_RING_DISTANCE_AXIS, mode: "sqrt", min: 60, max: 800, multiplier: 4, baseOffset: 60 }
    });
    const small = toProjectStar(
      makeEntry({
        id: "small-ring",
        metrics: {
          linesOfCode: 500,
          fileCount: 5,
          lastScannedAt: "2026-01-01T00:00:00.000Z",
          linesByLanguage: {}
        }
      }),
      wideSettings
    );
    const large = toProjectStar(
      makeEntry({
        id: "large-ring",
        metrics: {
          linesOfCode: 100_000,
          fileCount: 1_000,
          lastScannedAt: "2026-01-01T00:00:00.000Z",
          linesByLanguage: {}
        }
      }),
      wideSettings
    );
    const smallDistance = Math.hypot(small.position.x, small.position.z);
    const largeDistance = Math.hypot(large.position.x, large.position.z);
    expect(largeDistance).toBeGreaterThan(smallDistance + 100);
  });

  it("supports power-mode curves with the supplied exponent", () => {
    const powerSettings = withSettings({
      size: { mode: "power", powerExponent: 0.5, min: 1, max: 50, multiplier: 0.1 }
    });
    const project = toProjectStar(
      makeEntry({
        id: "power-project",
        metrics: {
          linesOfCode: 10_000,
          fileCount: 50,
          lastScannedAt: "2026-01-01T00:00:00.000Z",
          linesByLanguage: {}
        }
      }),
      powerSettings
    );
    // pow(10001, 0.5) ~= 100; * 0.1 = 10.0; clamped to [1, 50] -> 10.0.
    expect(project.radius).toBeCloseTo(10.0, 1);
  });
});
