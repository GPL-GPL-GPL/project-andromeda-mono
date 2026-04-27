import path from "node:path";
import { createRequire } from "node:module";

import { afterAll, beforeAll, describe, expect, it } from "vitest";
import type { Database, SqlJsStatic } from "sql.js";

import type { MemoryEdge, MemoryNode } from "@andromeda/shared/memory/types";

import { applyMemoryMigrations } from "./memorySchema";
import { SqlJsMemoryGraph } from "./persistedMemoryGraph";

/**
 * sql.js requires loading a wasm bundle from `node_modules/sql.js/dist`. We
 * resolve the package via `createRequire` so the test works whether vitest
 * runs from the repo root or a sub-cwd. If wasm load fails (e.g. CI without
 * the dist dir), the suite skips itself rather than reporting a misleading
 * cross-platform failure.
 */
let sqlJs: SqlJsStatic | null = null;
let initError: unknown = null;

beforeAll(async () => {
  try {
    const localRequire = createRequire(import.meta.url);
    const initSqlJs = localRequire("sql.js") as (
      config?: { readonly locateFile?: (file: string) => string }
    ) => Promise<SqlJsStatic>;
    const packageJsonPath = localRequire.resolve("sql.js/package.json");
    const distDir = path.join(path.dirname(packageJsonPath), "dist");
    sqlJs = await initSqlJs({ locateFile: (file: string): string => path.join(distDir, file) });
  } catch (err) {
    initError = err;
  }
});

afterAll(() => {
  sqlJs = null;
});

function freshDb(): Database {
  if (sqlJs === null) {
    throw new Error(`sql.js failed to initialize: ${String(initError)}`);
  }
  const db = new sqlJs.Database();
  applyMemoryMigrations(db);
  return db;
}

function makeNode(id: string, payload: Readonly<Record<string, unknown>> = {}): MemoryNode {
  return {
    id,
    kind: "event",
    createdAt: "2026-01-01T00:00:00.000Z",
    freshness: "fresh",
    payload,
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

describe("SqlJsMemoryGraph", () => {
  it("addNode/getNode roundtrips payload + freshness + embeddingId", async () => {
    if (sqlJs === null) {
      console.warn("skipping SqlJsMemoryGraph addNode/getNode: sql.js not loaded");
      return;
    }
    const db = freshDb();
    try {
      const graph = new SqlJsMemoryGraph(db);
      const node: MemoryNode = {
        id: "node-roundtrip",
        kind: "mission",
        createdAt: "2026-04-01T12:34:56.000Z",
        freshness: "warm",
        payload: { goal: "wire LLM", tags: ["compaction", "round-4"] },
        embeddingId: "emb_abc"
      };
      await graph.addNode(node);

      const fetched = await graph.getNode("node-roundtrip");
      expect(fetched).not.toBeNull();
      expect(fetched?.id).toBe("node-roundtrip");
      expect(fetched?.kind).toBe("mission");
      expect(fetched?.createdAt).toBe("2026-04-01T12:34:56.000Z");
      expect(fetched?.freshness).toBe("warm");
      expect(fetched?.embeddingId).toBe("emb_abc");
      expect(fetched?.payload).toEqual({ goal: "wire LLM", tags: ["compaction", "round-4"] });

      const missing = await graph.getNode("does-not-exist");
      expect(missing).toBeNull();
    } finally {
      db.close();
    }
  });

  it("addEdge persists adjacency and re-insert overwrites by id", async () => {
    if (sqlJs === null) {
      console.warn("skipping SqlJsMemoryGraph addEdge: sql.js not loaded");
      return;
    }
    const db = freshDb();
    try {
      const graph = new SqlJsMemoryGraph(db);
      await graph.addNode(makeNode("a"));
      await graph.addNode(makeNode("b"));
      await graph.addEdge(makeEdge("ab", "a", "b"));

      // Re-insert with the same id but a different weight; INSERT OR REPLACE
      // should update in place rather than insert a duplicate.
      await graph.addEdge({
        id: "ab",
        kind: "references",
        from: "a",
        to: "b",
        weight: 7.5
      });

      const neighbors = await graph.neighbors("a");
      expect(neighbors).toHaveLength(1);
      expect(neighbors[0]?.id).toBe("b");
    } finally {
      db.close();
    }
  });

  it("neighbors returns the joined target nodes", async () => {
    if (sqlJs === null) {
      console.warn("skipping SqlJsMemoryGraph neighbors: sql.js not loaded");
      return;
    }
    const db = freshDb();
    try {
      const graph = new SqlJsMemoryGraph(db);
      for (const id of ["root", "n1", "n2", "n3"]) {
        await graph.addNode(makeNode(id));
      }
      await graph.addEdge(makeEdge("e1", "root", "n1"));
      await graph.addEdge(makeEdge("e2", "root", "n2"));
      await graph.addEdge(makeEdge("e3", "n1", "n3"));

      const rootNeighbors = await graph.neighbors("root");
      expect(rootNeighbors.map((n) => n.id).sort()).toEqual(["n1", "n2"]);

      const leafNeighbors = await graph.neighbors("n3");
      expect(leafNeighbors).toHaveLength(0);
    } finally {
      db.close();
    }
  });

  it("subgraph BFS respects the depth cap and is cycle-safe", async () => {
    if (sqlJs === null) {
      console.warn("skipping SqlJsMemoryGraph subgraph: sql.js not loaded");
      return;
    }
    const db = freshDb();
    try {
      const graph = new SqlJsMemoryGraph(db);
      for (const id of ["a", "b", "c", "d"]) {
        await graph.addNode(makeNode(id));
      }
      await graph.addEdge(makeEdge("ab", "a", "b"));
      await graph.addEdge(makeEdge("bc", "b", "c"));
      await graph.addEdge(makeEdge("cd", "c", "d"));
      await graph.addEdge(makeEdge("ca", "c", "a"));

      const depth0 = await graph.subgraph("a", 0);
      expect(depth0.nodes.map((n) => n.id)).toEqual(["a"]);
      expect(depth0.edges).toHaveLength(0);

      const depth1 = await graph.subgraph("a", 1);
      expect(depth1.nodes.map((n) => n.id).sort()).toEqual(["a", "b"]);
      expect(depth1.edges.map((e) => e.id)).toEqual(["ab"]);

      const depth2 = await graph.subgraph("a", 2);
      expect(depth2.nodes.map((n) => n.id).sort()).toEqual(["a", "b", "c"]);
      expect(depth2.edges.map((e) => e.id).sort()).toEqual(["ab", "bc"]);

      // Deep BFS terminates despite the c->a cycle.
      const deep = await graph.subgraph("a", 50);
      expect(deep.nodes.map((n) => n.id).sort()).toEqual(["a", "b", "c", "d"]);
      expect(deep.edges.map((e) => e.id).sort()).toEqual(["ab", "bc", "ca", "cd"]);
    } finally {
      db.close();
    }
  });
});
