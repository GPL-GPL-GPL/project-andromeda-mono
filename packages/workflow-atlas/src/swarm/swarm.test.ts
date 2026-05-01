import { describe, expect, it } from "vitest";

import {
  buildExecutionTopologyAtlasFragment,
  buildFleetSwarmAtlasFragment
} from "./index";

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

    expect(fragment.graph.edges).toMatchObject([{ from: "core", to: "layout" }]);
    expect(fragment.graph.subgraphs).toHaveLength(2);
    expect(fragment.metadata.nodes["layout"]).toMatchObject({
      layer: "prompt",
      owner: "layout",
      ownedPaths: ["packages/workflow-atlas/src/layout/"],
      promptRefs: ["agentBrief:layout"]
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

    expect(fragment.graph.edges[0]).toMatchObject({ from: "A", to: "B" });
    expect(fragment.metadata.nodes["B"]).toMatchObject({
      layer: "runtime",
      liveWired: true,
      promptRefs: ["runtimePrompt:B"]
    });
  });
});
