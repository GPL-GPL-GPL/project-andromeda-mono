import { describe, expect, it } from "vitest";

import { parseFlowchartMermaid } from "./flowchartParser";

describe("parseFlowchartMermaid", () => {
  it("parses nodes, labels, chains, edges, and subgraphs", () => {
    const graph = parseFlowchartMermaid(
      [
        "flowchart TD",
        "  subgraph R[\"Renderer\"]",
        "    A[\"App.tsx\"]",
        "    B[\"OperationsWorkspace\"]",
        "  end",
        "  A -->|\"mounts\"| B --> C[\"ExecutionRunsWorkspace\"]",
        "  C -.-> D"
      ].join("\n")
    );

    expect(graph.diagramType).toBe("flowchart");
    expect(graph.direction).toBe("TD");
    expect(graph.nodes.map((node) => node.id)).toEqual(["A", "B", "C", "D"]);
    expect(graph.nodes.find((node) => node.id === "A")).toMatchObject({
      label: "App.tsx",
      declared: true,
      subgraphIds: ["R"]
    });
    expect(graph.edges).toMatchObject([
      { from: "A", to: "B", label: "mounts", operator: "-->" },
      { from: "B", to: "C", label: "", operator: "-->" },
      { from: "C", to: "D", label: "", operator: "-.->" }
    ]);
    expect(graph.subgraphs).toEqual([
      {
        id: "R",
        label: "Renderer",
        line: 2,
        nodeIds: ["A", "B"]
      }
    ]);
  });
});
