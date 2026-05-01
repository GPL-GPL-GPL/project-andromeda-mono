import { describe, expect, it } from "vitest";

import type { AtlasLayoutArtifact } from "@andromeda/workflow-atlas";

import { fitAtlasViewToBounds, zoomAtlasViewAt } from "../atlasViewState";
import { hitTestAtlasLayout, screenToWorld } from "./hitTest";

const layout: AtlasLayoutArtifact = {
  engine: "deterministic-fallback",
  direction: "LR",
  bounds: { x: 0, y: 0, width: 400, height: 100 },
  nodes: [
    {
      id: "A",
      label: "App",
      line: 2,
      layer: "renderer",
      bounds: { x: 0, y: 0, width: 120, height: 60 },
      subgraphIds: []
    },
    {
      id: "B",
      label: "Runtime",
      line: 3,
      layer: "runtime",
      bounds: { x: 280, y: 0, width: 120, height: 60 },
      subgraphIds: []
    }
  ],
  edges: [
    {
      id: "A->B@4:1",
      from: "A",
      to: "B",
      label: "starts",
      line: 4,
      points: [
        { x: 120, y: 30 },
        { x: 280, y: 30 }
      ]
    }
  ],
  groups: [
    {
      id: "G",
      label: "Group",
      bounds: { x: -20, y: -20, width: 440, height: 100 },
      nodeIds: ["A", "B"]
    }
  ]
};

describe("atlas canvas hit testing", () => {
  it("selects nodes before groups and edges by distance", () => {
    expect(hitTestAtlasLayout(layout, { x: 30, y: 20 })).toEqual({ kind: "node", id: "A" });
    expect(hitTestAtlasLayout(layout, { x: 200, y: 31 })).toEqual({ kind: "edge", id: "A->B@4:1" });
    expect(hitTestAtlasLayout(layout, { x: 200, y: 80 })).toEqual({ kind: "subgraph", id: "G" });
  });

  it("converts screen coordinates and fits diagram bounds", () => {
    const view = { scale: 2, x: 20, y: 30 };

    expect(screenToWorld({ x: 60, y: 70 }, view)).toEqual({ x: 20, y: 20 });
    expect(zoomAtlasViewAt(view, 2, { x: 60, y: 70 })).toEqual({
      scale: 3,
      x: 0,
      y: 10
    });
    expect(fitAtlasViewToBounds(layout.bounds, { width: 1000, height: 500 }).scale).toBeGreaterThan(1);
  });
});
