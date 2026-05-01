import { mkdtemp, readFile, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { execFile } from "node:child_process";
import { promisify } from "node:util";

import { describe, expect, it } from "vitest";

const execFileAsync = promisify(execFile);

describe("workflow atlas CLI", () => {
  it("ingests markdown and builds a corpus", async () => {
    const tempDir = await mkdtemp(path.join(os.tmpdir(), "atlas-cli-"));
    const markdownPath = path.join(tempDir, "workflow.md");
    const workflowDir = path.join(tempDir, "execution-run");
    const corpusPath = path.join(tempDir, "corpus.json");
    const publicDir = path.join(tempDir, "public");

    await writeFile(
      markdownPath,
      ["# Workflow", "```mermaid", "flowchart TD", "  A[\"App\"] --> B[\"Runtime\"]", "```"].join(
        "\n"
      ),
      "utf8"
    );

    await execFileAsync("node", [
      "--import",
      "tsx",
      "packages/workflow-atlas/src/cli.ts",
      "ingest-md",
      markdownPath,
      "--out",
      workflowDir,
      "--workflow-id",
      "execution-run",
      "--title",
      "Execution Run",
      "--version",
      "v1"
    ]);

    await execFileAsync("node", [
      "--import",
      "tsx",
      "packages/workflow-atlas/src/cli.ts",
      "build-corpus",
      tempDir,
      "--out",
      corpusPath
    ]);

    const corpus = JSON.parse(await readFile(corpusPath, "utf8")) as {
      readonly workflows: readonly { readonly workflowId: string }[];
    };

    expect(corpus.workflows).toMatchObject([{ workflowId: "execution-run" }]);

    await execFileAsync("node", [
      "--import",
      "tsx",
      "packages/workflow-atlas/src/cli.ts",
      "build-index",
      tempDir,
      "--out-dir",
      publicDir
    ]);
    await execFileAsync("node", [
      "--import",
      "tsx",
      "packages/workflow-atlas/src/cli.ts",
      "build-index",
      tempDir,
      "--out-dir",
      publicDir
    ]);

    const index = JSON.parse(await readFile(path.join(publicDir, "workflow-index.json"), "utf8")) as {
      readonly workflows: readonly {
        readonly workflowId: string;
        readonly versions: readonly { readonly artifactPath: string }[];
      }[];
    };
    const artifactPath = index.workflows[0]?.versions[0]?.artifactPath;

    expect(index.workflows).toMatchObject([{ workflowId: "execution-run" }]);
    expect(artifactPath).toBe("/workflows/execution-run/versions/v1/artifact.json");
    expect(
      JSON.parse(await readFile(path.join(publicDir, artifactPath!.slice(1)), "utf8"))
    ).toMatchObject({
      workflowId: "execution-run",
      versionId: "v1",
      layout: { nodes: expect.any(Array), edges: expect.any(Array) }
    });
  }, 20_000);
});
