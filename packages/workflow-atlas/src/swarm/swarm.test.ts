import { describe, expect, it } from "vitest";

import {
  ATLAS_SYNTHETIC_END_NODE_ID,
  ATLAS_SYNTHETIC_START_NODE_ID,
  buildExecutionTopologyAtlasFragment,
  buildFleetSwarmAtlasFragment,
  withSyntheticAuditBoundaries
} from "./index";
import type { AtlasGraphMetadataFragment } from "./index";

describe("workflow atlas swarm adapters", () => {
  it("converts fleet lanes into a dependency graph with prompt/worktree metadata", () => {
    const fragment = buildFleetSwarmAtlasFragment({
      workflowId: "fleet",
      versionId: "plan-1",
      lanes: [
        {
          id: "core",
          title: "Core contracts",
          dependsOn: [],
          ownedPaths: ["packages/workflow-atlas/src/types.ts"],
          agentBrief: "Freeze shared contracts."
        },
        {
          id: "layout",
          title: "Layout engine",
          dependsOn: ["core"],
          ownedPaths: ["packages/workflow-atlas/src/layout/"],
          agentBrief: "Build ELK layout."
        }
      ]
    });

    expect(fragment.graph.edges).toEqual(
      expect.arrayContaining([
        expect.objectContaining({ from: ATLAS_SYNTHETIC_START_NODE_ID, to: "core" }),
        expect.objectContaining({ from: "core", to: "layout" }),
        expect.objectContaining({ from: "layout", to: ATLAS_SYNTHETIC_END_NODE_ID })
      ])
    );
    expect(fragment.graph.subgraphs).toHaveLength(2);
    expect(fragment.metadata.nodes["layout"]).toMatchObject({
      layer: "prompt",
      atlasRole: "task",
      owner: "layout",
      ownedPaths: ["packages/workflow-atlas/src/layout/"],
      promptRefs: ["agentBrief:layout"]
    });
    expect(fragment.metadata.nodes[ATLAS_SYNTHETIC_START_NODE_ID]).toMatchObject({
      layer: "boundary",
      atlasRole: "start"
    });
  });

  it("converts live execution topology into runtime metadata", () => {
    const fragment = buildExecutionTopologyAtlasFragment({
      workflowId: "execution-run",
      versionId: "live",
      nodes: [
        { id: "A", title: "Compiler", status: "completed" },
        {
          id: "B",
          title: "Worker",
          status: "running",
          dependsOn: ["A"],
          prompt: "Implement layout",
          ownedPaths: ["apps/workflow-atlas/src/"]
        }
      ]
    });

    expect(fragment.graph.edges).toEqual(
      expect.arrayContaining([
        expect.objectContaining({ from: ATLAS_SYNTHETIC_START_NODE_ID, to: "A" }),
        expect.objectContaining({ from: "A", to: "B" }),
        expect.objectContaining({ from: "B", to: ATLAS_SYNTHETIC_END_NODE_ID })
      ])
    );
    expect(fragment.metadata.nodes["B"]).toMatchObject({
      layer: "runtime",
      atlasRole: "task",
      liveWired: true,
      promptRefs: ["runtimePrompt:B"]
    });
  });

  it("adds Start and End around an empty incoming workflow", () => {
    const fragment = withSyntheticAuditBoundaries(makeFragment([]));

    expect(fragment.graph.nodes.map((node) => node.id)).toEqual([
      ATLAS_SYNTHETIC_START_NODE_ID,
      ATLAS_SYNTHETIC_END_NODE_ID
    ]);
    expect(fragment.graph.edges).toMatchObject([
      { from: ATLAS_SYNTHETIC_START_NODE_ID, to: ATLAS_SYNTHETIC_END_NODE_ID }
    ]);
  });

  it("wraps a single task between Start and End", () => {
    const fragment = withSyntheticAuditBoundaries(makeFragment(["A"]));

    expect(fragment.graph.edges).toEqual(
      expect.arrayContaining([
        expect.objectContaining({ from: ATLAS_SYNTHETIC_START_NODE_ID, to: "A" }),
        expect.objectContaining({ from: "A", to: ATLAS_SYNTHETIC_END_NODE_ID })
      ])
    );
  });

  it("connects Start to parallel roots and terminal branches to End", () => {
    const fragment = withSyntheticAuditBoundaries(
      makeFragment(["A", "B", "C"], [
        { from: "A", to: "C", label: "depends on", operator: "-->" },
        { from: "B", to: "C", label: "depends on", operator: "-->" }
      ])
    );

    expect(fragment.graph.edges).toEqual(
      expect.arrayContaining([
        expect.objectContaining({ from: ATLAS_SYNTHETIC_START_NODE_ID, to: "A" }),
        expect.objectContaining({ from: ATLAS_SYNTHETIC_START_NODE_ID, to: "B" }),
        expect.objectContaining({ from: "C", to: ATLAS_SYNTHETIC_END_NODE_ID })
      ])
    );
  });

  it("does not let soft dependencies determine Start and End", () => {
    const fragment = withSyntheticAuditBoundaries(
      makeFragment(["A", "B"], [
        { from: "A", to: "B", label: "soft dependency", operator: "-.->" }
      ])
    );

    expect(fragment.graph.edges).toEqual(
      expect.arrayContaining([
        expect.objectContaining({ from: ATLAS_SYNTHETIC_START_NODE_ID, to: "A" }),
        expect.objectContaining({ from: ATLAS_SYNTHETIC_START_NODE_ID, to: "B" }),
        expect.objectContaining({ from: "A", to: ATLAS_SYNTHETIC_END_NODE_ID }),
        expect.objectContaining({ from: "B", to: ATLAS_SYNTHETIC_END_NODE_ID })
      ])
    );
  });
});

function makeFragment(
  nodeIds: readonly string[],
  edges: readonly {
    readonly from: string;
    readonly to: string;
    readonly label: string;
    readonly operator: string;
  }[] = []
): AtlasGraphMetadataFragment {
  const graphEdges = edges.map((edge, index) => ({
    id: `${edge.from}->${edge.to}@${index}`,
    from: edge.from,
    to: edge.to,
    label: edge.label,
    line: index + 1,
    operator: edge.operator
  }));
  return {
    graph: {
      diagramType: "flowchart",
      direction: "LR",
      nodes: nodeIds.map((id, index) => ({
        id,
        label: id,
        line: index + 1,
        declared: true,
        declarationCount: 1,
        subgraphIds: []
      })),
      edges: graphEdges,
      subgraphs: []
    },
    metadata: {
      schemaVersion: 1,
      workflowId: "test",
      versionId: "v1",
      nodes: Object.fromEntries(nodeIds.map((id) => [id, { layer: "runtime" }])),
      edges: Object.fromEntries(
        graphEdges.map((edge) => [
          edge.id,
          {
            kind: edge.operator === "-.->" ? "dependency" : "control",
            notes: edge.label
          }
        ])
      )
    }
  };
}
