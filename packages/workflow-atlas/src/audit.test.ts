import { describe, expect, it } from "vitest";

import { runAtlasAudits } from "./audit";
import { parseFlowchartMermaid } from "./flowchartParser";
import type { WorkflowBundleManifest, WorkflowMetadata } from "./types";

const manifest: WorkflowBundleManifest = {
  schemaVersion: 1,
  workflowId: "execution-run",
  title: "Execution Run",
  owner: "runtime",
  domain: "agent-workflows",
  currentVersion: "v1",
  versions: [
    {
      id: "v1",
      createdAt: "2026-05-01T00:00:00.000Z",
      status: "current",
      mermaidPath: "versions/v1/flow.mmd",
      metadataPath: "versions/v1/metadata.json"
    }
  ]
};

const metadata: WorkflowMetadata = {
  schemaVersion: 1,
  workflowId: "execution-run",
  versionId: "v1",
  nodes: {
    A: { layer: "renderer", liveWired: true },
    B: { layer: "prompt" }
  },
  edges: {}
};

describe("runAtlasAudits", () => {
  it("flags important missing metadata and unlabeled runtime edges", () => {
    const graph = parseFlowchartMermaid(
      ["flowchart TD", "  A[\"App\"]", "  B[\"Prompt Compiler\"]", "  A --> B"].join("\n")
    );

    const findings = runAtlasAudits({
      manifest,
      version: manifest.versions[0]!,
      metadata,
      graph
    });

    expect(findings.some((finding) => finding.id.includes("unlabeled-edge"))).toBe(true);
  });

  it("flags Mermaid syntax errors passed by the caller", () => {
    const findings = runAtlasAudits({
      manifest,
      version: manifest.versions[0]!,
      metadata,
      graph: parseFlowchartMermaid("flowchart TD\n  A --> B"),
      syntaxError: "bad graph"
    });

    expect(findings).toContainEqual(
      expect.objectContaining({
        severity: "error",
        message: "Mermaid syntax validation failed: bad graph"
      })
    );
  });

  it("flags swarm readiness gaps for prompt, ownership, and side effects", () => {
    const graph = parseFlowchartMermaid(
      [
        "flowchart TD",
        "  A[\"Fleet Compiler\"]",
        "  B[\"Worktree Manager\"]",
        "  C[\"Claude SDK\"]",
        "  A --> B --> C"
      ].join("\n")
    );
    const findings = runAtlasAudits({
      manifest,
      version: manifest.versions[0]!,
      metadata: {
        schemaVersion: 1,
        workflowId: "execution-run",
        versionId: "v1",
        nodes: {
          A: { layer: "prompt", liveWired: true },
          B: { layer: "worktree", liveWired: true },
          C: { layer: "external", sourceRefs: ["claude-sdk"], liveWired: true }
        },
        edges: {}
      },
      graph
    });

    expect(findings.map((finding) => finding.id)).toEqual(
      expect.arrayContaining([
        "execution-run:v1:missing-ownership-A",
        "execution-run:v1:missing-prompt-boundary-A",
        "execution-run:v1:missing-side-effects-B",
        "execution-run:v1:missing-side-effects-C"
      ])
    );
  });
});
