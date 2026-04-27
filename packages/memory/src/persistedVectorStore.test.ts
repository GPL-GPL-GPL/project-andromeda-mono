import path from "node:path";
import { createRequire } from "node:module";

import { afterAll, beforeAll, describe, expect, it } from "vitest";
import type { Database, SqlJsStatic } from "sql.js";

import type { EmbeddingVector } from "@andromeda/shared/memory/types";

import { LocalDeterministicEmbeddingProvider } from "./embeddingProvider";
import { applyMemoryMigrations } from "./memorySchema";
import { SqlJsVectorStore } from "./persistedVectorStore";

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

describe("SqlJsVectorStore", () => {
  it("upsert + query returns hits sorted by descending cosine score", async () => {
    if (sqlJs === null) {
      console.warn("skipping SqlJsVectorStore search: sql.js not loaded");
      return;
    }
    const db = freshDb();
    try {
      const provider = new LocalDeterministicEmbeddingProvider(64);
      const store = new SqlJsVectorStore(db, { embeddingProvider: provider });

      await store.upsert(await provider.embedForNode("alpha bravo charlie", "node-a"));
      await store.upsert(await provider.embedForNode("delta echo foxtrot", "node-b"));
      await store.upsert(await provider.embedForNode("golf hotel india", "node-c"));

      const hits = await store.query("alpha bravo charlie", 3);
      expect(hits).toHaveLength(3);
      expect(hits[0]?.score).toBeGreaterThan(0.999);
      const expected = await provider.embedForNode("alpha bravo charlie", "node-a");
      expect(hits[0]?.id).toBe(expected.id);
      for (let i = 1; i < hits.length; i += 1) {
        const prev = hits[i - 1]?.score ?? Number.POSITIVE_INFINITY;
        const curr = hits[i]?.score ?? Number.NEGATIVE_INFINITY;
        expect(curr).toBeLessThanOrEqual(prev);
      }
    } finally {
      db.close();
    }
  });

  it("rejects upserts whose values length disagrees with declared dimensions", async () => {
    if (sqlJs === null) {
      console.warn("skipping SqlJsVectorStore dimension mismatch: sql.js not loaded");
      return;
    }
    const db = freshDb();
    try {
      const store = new SqlJsVectorStore(db);
      const bogus: EmbeddingVector = {
        id: "v-bogus",
        model: "local-deterministic-sha256-v1",
        dimensions: 8,
        values: [1, 0, 0],
        sourceNodeId: "node-x"
      };
      await expect(store.upsert(bogus)).rejects.toThrow(/dimensions/);

      // Also: per-model dimension contract.
      const provider = new LocalDeterministicEmbeddingProvider(8);
      const ok = await provider.embedForNode("hello", "node-ok");
      const store2 = new SqlJsVectorStore(db);
      await store2.upsert(ok);

      const wrongDim: EmbeddingVector = {
        id: "v-wrong-dim",
        model: ok.model,
        dimensions: 16,
        values: new Array(16).fill(0),
        sourceNodeId: "node-other"
      };
      await expect(store2.upsert(wrongDim)).rejects.toThrow(/already has vectors of dimensions/);
    } finally {
      db.close();
    }
  });

  it("model filter excludes vectors stored under other models", async () => {
    if (sqlJs === null) {
      console.warn("skipping SqlJsVectorStore model filter: sql.js not loaded");
      return;
    }
    const db = freshDb();
    try {
      const provider = new LocalDeterministicEmbeddingProvider(32);
      const store = new SqlJsVectorStore(db, { embeddingProvider: provider });

      const baseline = await provider.embedForNode("alpha", "node-a");
      await store.upsert(baseline);

      const otherModel: EmbeddingVector = {
        id: "v-other-model",
        model: "some-other-model",
        dimensions: baseline.dimensions,
        values: baseline.values,
        sourceNodeId: "node-a-other"
      };
      await store.upsert(otherModel);

      const hits = await store.query("alpha", 5);
      expect(hits).toHaveLength(1);
      expect(hits[0]?.id).toBe(baseline.id);
      expect(hits[0]?.score).toBeGreaterThan(0.999);
    } finally {
      db.close();
    }
  });
});
