import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";

import { describe, expect, it } from "vitest";

import { createMetricsCounter } from "./metricsCounter";

async function withTempProject(
  callback: (projectPath: string) => Promise<void>
): Promise<void> {
  const root = await mkdtemp(path.join(tmpdir(), "andromeda-metrics-"));
  try {
    await callback(root);
  } finally {
    await rm(root, { recursive: true, force: true });
  }
}

function createTestCounter(options: {
  readonly maxDepth?: number;
  readonly maxFiles?: number;
  readonly maxLocFiles?: number;
  readonly maxLocFileBytes?: number;
  readonly maxTotalLocBytes?: number;
} = {}) {
  return createMetricsCounter({
    ignoredDirectories: ["node_modules"],
    ignoredGlobs: ["**/*.min.js"],
    ...options
  });
}

describe("FilesystemMetricsCounter", () => {
  it("caps LOC reads without blocking file-count accounting", async () => {
    await withTempProject(async (projectPath) => {
      for (let index = 0; index < 5; index += 1) {
        await writeFile(path.join(projectPath, `source-${index}.ts`), "const value = 1;", "utf8");
      }

      const metrics = await createTestCounter({ maxLocFiles: 2 }).count(projectPath);

      expect(metrics.fileCount).toBe(5);
      expect(metrics.linesOfCode).toBe(2);
      expect(metrics.linesByLanguage).toEqual({ TypeScript: 2 });
    });
  });

  it("honors per-scan maxDepth for recursive metrics walks", async () => {
    await withTempProject(async (projectPath) => {
      await writeFile(path.join(projectPath, "root.ts"), "export const root = true;", "utf8");
      await mkdir(path.join(projectPath, "src", "deep"), { recursive: true });
      await writeFile(
        path.join(projectPath, "src", "deep", "nested.ts"),
        "export const nested = true;",
        "utf8"
      );

      const metrics = await createTestCounter({ maxDepth: 10 }).count(projectPath, {
        maxDepth: 0
      });

      expect(metrics.fileCount).toBe(1);
      expect(metrics.linesOfCode).toBe(1);
      expect(metrics.linesByLanguage).toEqual({ TypeScript: 1 });
    });
  });

  it("uses a deterministic byte budget for LOC reads", async () => {
    await withTempProject(async (projectPath) => {
      const source = "export const value = true;\n";
      await writeFile(path.join(projectPath, "a.ts"), source, "utf8");
      await writeFile(path.join(projectPath, "b.ts"), source, "utf8");

      const metrics = await createTestCounter({
        maxTotalLocBytes: Buffer.byteLength(source, "utf8")
      }).count(projectPath);

      expect(metrics.fileCount).toBe(2);
      expect(metrics.linesOfCode).toBe(1);
      expect(metrics.linesByLanguage).toEqual({ TypeScript: 1 });
    });
  });
});
