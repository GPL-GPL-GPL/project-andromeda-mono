import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";

import type {
  AtlasWorkflowIndex,
  AtlasWorkflowVersionArtifact
} from "@andromeda/workflow-atlas";

import { App } from "./App";
import { assessNode } from "./corpus";
import {
  createInitialAtlasViewState,
  fitAtlasViewToBounds,
  resetAtlasView,
  zoomAtlasView
} from "./atlasViewState";

const index: AtlasWorkflowIndex = {
  schemaVersion: 1,
  generatedAt: "2026-05-01T00:00:00.000Z",
  workflows: [
    {
      workflowId: "execution-run",
      title: "Execution Run",
      owner: "runtime",
      domain: "agent-workflows",
      currentVersion: "v1",
      versions: [
        {
          id: "v1",
          status: "current",
          createdAt: "2026-05-01T00:00:00.000Z",
          artifactPath: "/workflows/execution-run/versions/v1/artifact.json",
          mermaidPath: "/workflows/execution-run/versions/v1/flow.mmd",
          metadataPath: "/workflows/execution-run/versions/v1/metadata.json"
        }
      ]
    }
  ]
};

const artifact: AtlasWorkflowVersionArtifact = {
  schemaVersion: 1,
  workflowId: "execution-run",
  versionId: "v1",
  source: {
    mermaidPath: "versions/v1/flow.mmd",
    metadataPath: "versions/v1/metadata.json"
  },
  mermaid: "flowchart TD\n  A[\"App\"] --> B[\"Runtime\"]",
  metadata: {
    schemaVersion: 1,
    workflowId: "execution-run",
    versionId: "v1",
    nodes: {
      A: { layer: "renderer", liveWired: true }
    },
    edges: {}
  },
  graph: {
    diagramType: "flowchart",
    direction: "TD",
    nodes: [
      {
        id: "A",
        label: "App",
        line: 2,
        declared: true,
        declarationCount: 1,
        subgraphIds: []
      }
    ],
    edges: [],
    subgraphs: []
  },
  layout: {
    engine: "deterministic-fallback",
    direction: "TD",
    bounds: { x: 0, y: 0, width: 220, height: 76 },
    nodes: [
      {
        id: "A",
        label: "App",
        line: 2,
        layer: "renderer",
        bounds: { x: 0, y: 0, width: 220, height: 76 },
        subgraphIds: []
      }
    ],
    edges: [],
    groups: []
  },
  findings: []
};

describe("Workflow Atlas app", () => {
  it("renders workflow selectors and Canvas-first panels from lazy artifacts", () => {
    const html = renderToStaticMarkup(<App initialIndex={index} initialArtifact={artifact} />);

    expect(html).toContain("Workflow Atlas");
    expect(html).toContain("Execution Run");
    expect(html).toContain("Blocks");
    expect(html).toContain("Assessment");
    expect(html).toContain("Atlas");
    expect(html).toContain("Mermaid");
  });

  it("updates deterministic zoom and fit view state", () => {
    const initial = createInitialAtlasViewState();

    expect(zoomAtlasView(initial, 2).scale).toBe(1.8);
    expect(fitAtlasViewToBounds(artifact.layout.bounds, { width: 1000, height: 500 }).scale).toBeGreaterThan(1);
    expect(resetAtlasView()).toEqual(initial);
  });

  it("assesses node metadata for the detail panel", () => {
    const node = artifact.layout.nodes[0]!;

    expect(assessNode(artifact, node)).toMatchObject({
      kind: "node",
      id: "A",
      title: "App",
      metadata: { layer: "renderer", liveWired: true }
    });
  });
});
