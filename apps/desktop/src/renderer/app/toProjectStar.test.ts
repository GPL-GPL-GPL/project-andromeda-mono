import { describe, expect, it } from "vitest";

import type { ProjectCatalogEntry } from "@andromeda/shared/domain/types";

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
});
