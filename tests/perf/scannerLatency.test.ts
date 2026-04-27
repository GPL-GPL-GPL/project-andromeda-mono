import { mkdtemp, rm, mkdir, writeFile } from "node:fs/promises";
import path from "node:path";
import { tmpdir } from "node:os";

import { afterAll, beforeAll, describe, expect, it } from "vitest";

import { createProjectScanner } from "@andromeda/catalog";
import { defaultPerformanceBudgets, checkBudget, findBudget } from "@andromeda/shared/performance";

import { graceCeiling, measureTotalMs } from "./measureMs";

/**
 * Phase 7 sub-task 105 — catalog regression slice.
 *
 * Scaffolds N synthetic projects (each: a dir with a `package.json`) under a
 * tmp root, runs `FilesystemProjectScanner.scan` once, and asserts the
 * amortized per-project latency is inside `catalog.scanLatencyMsPerProject`
 * with the documented 2x CI grace factor.
 */

const SYNTHETIC_PROJECT_COUNT = 20;
let tmpRoot: string;

async function buildSyntheticProject(root: string, name: string): Promise<void> {
  const projectDir = path.join(root, name);
  await mkdir(projectDir, { recursive: true });
  const pkg = {
    name,
    version: "0.0.1",
    private: true,
    dependencies: { react: "^18.0.0" }
  };
  await writeFile(path.join(projectDir, "package.json"), JSON.stringify(pkg, null, 2), "utf8");
}

beforeAll(async () => {
  tmpRoot = await mkdtemp(path.join(tmpdir(), "andromeda-perf-scanner-"));
  for (let i = 0; i < SYNTHETIC_PROJECT_COUNT; i += 1) {
    await buildSyntheticProject(tmpRoot, `proj-${String(i).padStart(3, "0")}`);
  }
});

afterAll(async () => {
  if (tmpRoot !== undefined) {
    await rm(tmpRoot, { recursive: true, force: true });
  }
});

describe("perf: catalog scanner latency", () => {
  it("amortizes per-project under the catalog.scanLatencyMsPerProject budget", async () => {
    const scanner = createProjectScanner();
    const budget = findBudget("catalog.scanLatencyMsPerProject");
    expect(budget).toBeDefined();
    if (budget === undefined) {
      throw new Error("missing budget catalog.scanLatencyMsPerProject");
    }

    // Warm up the detectors once so the first-iteration JIT cost is excluded
    // from the measurement.
    await scanner.scan(tmpRoot);

    const totalMs = await measureTotalMs(async () => {
      const entries = await scanner.scan(tmpRoot);
      expect(entries.length).toBe(SYNTHETIC_PROJECT_COUNT);
    });

    const perProject = totalMs / SYNTHETIC_PROJECT_COUNT;
    const result = checkBudget(perProject, budget);

    // Log observed headroom so a regression in ratio is visible even when
    // the assertion still passes.
    console.log(
      `[perf] scanner: ${SYNTHETIC_PROJECT_COUNT} projects in ${totalMs.toFixed(2)}ms ` +
        `(${perProject.toFixed(2)}ms/project, ratio ${result.ratio.toFixed(3)})`
    );

    expect(perProject).toBeLessThan(graceCeiling(budget));
  }, 30_000);

  it("publishes a default budget for catalog.scanLatencyMsPerProject", () => {
    const ids = defaultPerformanceBudgets.map((b) => b.id);
    expect(ids).toContain("catalog.scanLatencyMsPerProject");
  });
});
