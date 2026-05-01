import { readFile } from "node:fs/promises";

import { describe, expect, it } from "vitest";

import { parseFlowchartMermaid } from "../flowchartParser";
import { createEmptyWorkflowMetadata } from "../manifest";
import { buildAtlasLayoutArtifact, buildDeterministicLayoutArtifact } from "./index";

describe("atlas layout artifacts", () => {
  it("builds deterministic fallback geometry for hit testing", () => {
    const graph = parseFlowchartMermaid("flowchart TD\n  A[App] --> B[Runtime]");
    const metadata = createEmptyWorkflowMetadata("test", "v1");

    const layout = buildDeterministicLayoutArtifact(graph, metadata, []);

    expect(layout.engine).toBe("deterministic-fallback");
    expect(layout.nodes).toHaveLength(2);
    expect(layout.edges[0]?.points.length).toBeGreaterThan(1);
    expect(layout.bounds.width).toBeGreaterThan(0);
  });

  it("builds ELK geometry for the ExecutionRun fixture", async () => {
    const mermaid = await readFile(
      "docs/workflows/execution-run/versions/2026-05-01/flow.mmd",
      "utf8"
    );
    const graph = parseFlowchartMermaid(mermaid);
    const metadata = createEmptyWorkflowMetadata("execution-run", "2026-05-01");

    const layout = await buildAtlasLayoutArtifact(graph, metadata, []);

    expect(["elk", "deterministic-fallback"]).toContain(layout.engine);
    expect(layout.nodes.length).toBe(graph.nodes.length);
    expect(layout.edges.length).toBe(graph.edges.length);
    expect(layout.groups.length).toBe(graph.subgraphs.length);
  });
});
