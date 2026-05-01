import { describe, expect, it } from "vitest";

import { extractMermaidFences, pickPrimaryMermaidFence } from "./markdown";

describe("workflow atlas markdown ingestion", () => {
  it("extracts mermaid fences with source lines", () => {
    const markdown = [
      "# Notes",
      "",
      "```mermaid",
      "flowchart TD",
      "  A --> B",
      "```",
      "",
      "```ts",
      "const ignored = true;",
      "```"
    ].join("\n");

    expect(extractMermaidFences(markdown)).toEqual([
      {
        body: "flowchart TD\n  A --> B",
        startLine: 3,
        endLine: 6,
        info: "mermaid"
      }
    ]);
  });

  it("picks the flowchart fence as primary", () => {
    const fence = pickPrimaryMermaidFence(
      [
        "```mermaid",
        "sequenceDiagram",
        "  A->>B: hello",
        "```",
        "```mermaid",
        "flowchart LR",
        "  A --> B",
        "```"
      ].join("\n")
    );

    expect(fence.body).toContain("flowchart LR");
  });
});
