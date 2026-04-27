import { describe, expect, it } from "vitest";

import type { MemoryEdge, MemoryNode } from "@andromeda/shared/memory/types";

import { LocalMemoryGraph } from "./memoryGraph";

function makeNode(id: string): MemoryNode {
  return {
    id,
    kind: "event",
    createdAt: "2026-01-01T00:00:00.000Z",
    freshness: "fresh",
    payload: {},
    embeddingId: null
  };
}

function makeEdge(id: string, from: string, to: string): MemoryEdge {
  return {
    id,
    kind: "references",
    from,
    to,
    weight: 1
  };
}

describe("LocalMemoryGraph.subgraph BFS", () => {
  it("returns only the root at depth 0", async () => {
    const graph = new LocalMemoryGraph();
    await graph.addNode(makeNode("a"));
    await graph.addNode(makeNode("b"));
    await graph.addEdge(makeEdge("ab", "a", "b"));

    const snapshot = await graph.subgraph("a", 0);
    expect(snapshot.nodes.map((n) => n.id)).toEqual(["a"]);
    expect(snapshot.edges).toHaveLength(0);
  });

  it("walks edges up to the depth cap and stops", async () => {
    const graph = new LocalMemoryGraph();
    for (const id of ["a", "b", "c", "d"]) {
      await graph.addNode(makeNode(id));
    }
    await graph.addEdge(makeEdge("ab", "a", "b"));
    await graph.addEdge(makeEdge("bc", "b", "c"));
    await graph.addEdge(makeEdge("cd", "c", "d"));

    const depth1 = await graph.subgraph("a", 1);
    expect(depth1.nodes.map((n) => n.id).sort()).toEqual(["a", "b"]);
    expect(depth1.edges.map((e) => e.id)).toEqual(["ab"]);

    const depth2 = await graph.subgraph("a", 2);
    expect(depth2.nodes.map((n) => n.id).sort()).toEqual(["a", "b", "c"]);
    expect(depth2.edges.map((e) => e.id).sort()).toEqual(["ab", "bc"]);
  });

  it("does not revisit nodes when cycles exist", async () => {
    const graph = new LocalMemoryGraph();
    for (const id of ["a", "b", "c"]) {
      await graph.addNode(makeNode(id));
    }
    await graph.addEdge(makeEdge("ab", "a", "b"));
    await graph.addEdge(makeEdge("bc", "b", "c"));
    await graph.addEdge(makeEdge("ca", "c", "a"));

    const snapshot = await graph.subgraph("a", 10);
    expect(snapshot.nodes.map((n) => n.id).sort()).toEqual(["a", "b", "c"]);
    expect(snapshot.edges.map((e) => e.id).sort()).toEqual(["ab", "bc", "ca"]);
  });
});
