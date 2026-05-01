import { describe, expect, it } from "vitest";

import { validateWorkflowBundleManifest, validateWorkflowMetadata } from "./manifest";

describe("workflow atlas manifest validation", () => {
  it("accepts the v1 bundle shape", () => {
    expect(
      validateWorkflowBundleManifest({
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
      })
    ).toMatchObject({ workflowId: "execution-run", currentVersion: "v1" });
  });

  it("rejects metadata without an object node map", () => {
    expect(() =>
      validateWorkflowMetadata({
        schemaVersion: 1,
        workflowId: "execution-run",
        versionId: "v1",
        nodes: [],
        edges: {}
      })
    ).toThrow("nodes must be an object");
  });
});
