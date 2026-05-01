import { readFile } from "node:fs/promises";

import { describe, expect, it } from "vitest";

import { parseFlowchartMermaid } from "@andromeda/workflow-atlas/flowchartParser";
import type { WorkflowMetadata } from "@andromeda/workflow-atlas";

import { buildWorkflowAtlas3dLayout } from "./layout";
import type { WorkflowAtlas3dLayoutMode, WorkflowAtlas3dSceneInput } from "./types";

async function loadExecutionRunInput(): Promise<WorkflowAtlas3dSceneInput> {
  const mermaid = await readFile("docs/workflows/execution-run/versions/2026-05-01/flow.mmd", "utf8");
  const metadata = JSON.parse(
    await readFile("docs/workflows/execution-run/versions/2026-05-01/metadata.json", "utf8")
  ) as WorkflowMetadata;
  return {
    workflowId: "execution-run",
    versionId: "2026-05-01",
    graph: parseFlowchartMermaid(mermaid),
    metadata,
    findings: []
  };
}

describe("Workflow Atlas 3D layouts", () => {
  it.each<WorkflowAtlas3dLayoutMode>(["spine-ribs", "layered-wall", "free-cloud"])(
    "builds deterministic non-overlapping %s positions for the ExecutionRun graph",
    async (mode) => {
      const input = await loadExecutionRunInput();
      const first = buildWorkflowAtlas3dLayout(input, mode);
      const second = buildWorkflowAtlas3dLayout(input, mode);

      expect(first).toEqual(second);
      expect(first.nodes).toHaveLength(input.graph.nodes.length);
      expect(first.edges).toHaveLength(input.graph.edges.length);
      expect(new Set(first.nodes.map((node) => node.nodeId)).size).toBe(input.graph.nodes.length);
      expect(hasBasicOverlap(first.nodes)).toBe(false);
    }
  );
});

function hasBasicOverlap(
  nodes: readonly { readonly x: number; readonly y: number; readonly z: number }[]
): boolean {
  for (let left = 0; left < nodes.length; left += 1) {
    for (let right = left + 1; right < nodes.length; right += 1) {
      const a = nodes[left]!;
      const b = nodes[right]!;
      const distance = Math.hypot(a.x - b.x, a.y - b.y, a.z - b.z);
      if (distance < 74) {
        return true;
      }
    }
  }
  return false;
}
