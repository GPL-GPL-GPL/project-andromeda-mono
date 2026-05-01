import { describe, expect, it } from "vitest";

import type { AtlasWorkflowIndex, AtlasWorkflowVersionArtifact } from "@andromeda/workflow-atlas";

import {
  assessNode,
  getVersionEntry,
  getWorkflowEntry,
  loadWorkflowIndex,
  loadWorkflowVersionArtifact,
  resolveSelectedBlock,
  selectCurrentVersionEntry
} from "./atlasData";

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
  mermaid: "flowchart TD\n  A[App] --> B[Runtime]",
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
    nodes: [],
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

describe("workflow atlas app data", () => {
  it("loads index and selected artifacts lazily", async () => {
    const fetchImpl = async (input: string) => ({
      ok: true,
      status: 200,
      json: async () => (input.endsWith("workflow-index.json") ? index : artifact),
      text: async () => ""
    });

    expect(await loadWorkflowIndex(fetchImpl)).toEqual(index);
    expect(
      await loadWorkflowVersionArtifact("/workflows/execution-run/versions/v1/artifact.json", fetchImpl)
    ).toEqual(artifact);
  });

  it("selects workflows, versions, and block assessments", () => {
    const workflow = getWorkflowEntry(index, "execution-run");
    const version = getVersionEntry(workflow, "v1");
    const selected = resolveSelectedBlock(artifact, { kind: "node", id: "A" });

    expect(selectCurrentVersionEntry(workflow)).toEqual(version);
    expect(assessNode(artifact, artifact.layout.nodes[0]!)).toMatchObject({
      kind: "node",
      title: "App"
    });
    expect(selected?.metadata).toMatchObject({ layer: "renderer" });
  });
});
