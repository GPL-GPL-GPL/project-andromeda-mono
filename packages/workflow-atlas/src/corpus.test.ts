import { mkdtemp, readFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";

import { describe, expect, it } from "vitest";

import { assessWorkflowVersion, buildAtlasCorpus, writeAtlasArtifacts } from "./corpus";

describe("workflow atlas corpus artifacts", () => {
  it("assesses the ExecutionRun fixture with graph, layout, source, and findings", async () => {
    const assessment = await assessWorkflowVersion("docs/workflows/execution-run");

    expect(assessment.source).toEqual({
      mermaidPath: "versions/2026-05-01/flow.mmd",
      metadataPath: "versions/2026-05-01/metadata.json"
    });
    expect(assessment.graph.nodes.length).toBeGreaterThan(0);
    expect(assessment.layout.nodes).toHaveLength(assessment.graph.nodes.length);
  });

  it("keeps the compatibility corpus shape while adding layout artifacts", async () => {
    const corpus = await buildAtlasCorpus("docs/workflows");
    const version = corpus.workflows[0]?.versions[0];

    expect(corpus.workflows[0]?.workflowId).toBe("execution-run");
    expect(version?.layout?.nodes.length).toBeGreaterThan(0);
  });

  it("writes lazy index and per-version artifacts", async () => {
    const outDir = await mkdtemp(path.join(os.tmpdir(), "atlas-artifacts-"));
    const result = await writeAtlasArtifacts("docs/workflows", outDir);
    const indexPath = path.join(outDir, "workflow-index.json");
    const artifactPath = path.join(
      outDir,
      result.index.workflows[0]!.versions[0]!.artifactPath.slice(1)
    );

    expect(result.index.workflows[0]?.workflowId).toBe("execution-run");
    expect(result.artifactPaths).toHaveLength(1);
    expect(await readFile(indexPath, "utf8")).toContain("artifactPath");
    expect(JSON.parse(await readFile(artifactPath, "utf8"))).toMatchObject({
      workflowId: "execution-run",
      layout: { engine: expect.any(String) }
    });
  });
});
