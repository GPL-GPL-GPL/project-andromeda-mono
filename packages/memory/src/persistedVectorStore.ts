import type { Database, SqlValue } from "sql.js";

import type { EmbeddingVector } from "@andromeda/shared/memory/types";

import {
  LocalDeterministicEmbeddingProvider,
  type EmbeddingProvider
} from "./embeddingProvider";
import {
  cosineSimilarity,
  type VectorStore,
  type VectorStoreQueryHit,
  type VectorStoreQueryOptions
} from "./vectorStore";

type BindValue = string | number | null;

const VECTOR_COLUMNS = "id, model, dimensions, source_node_id, values_json";

function asString(value: SqlValue | undefined, column: string): string {
  if (typeof value !== "string") {
    throw new Error(`SqlJsVectorStore: expected string column "${column}", got ${typeof value}`);
  }
  return value;
}

function asNumber(value: SqlValue | undefined, column: string): number {
  if (typeof value !== "number") {
    throw new Error(`SqlJsVectorStore: expected number column "${column}", got ${typeof value}`);
  }
  return value;
}

function rowToVector(row: Readonly<Record<string, SqlValue>>): EmbeddingVector {
  const id = asString(row["id"], "id");
  let values: readonly number[];
  try {
    const parsed = JSON.parse(asString(row["values_json"], "values_json")) as unknown;
    if (!Array.isArray(parsed)) {
      throw new Error("values_json did not parse to an array");
    }
    values = parsed as readonly number[];
  } catch (error) {
    console.error(
      `SqlJsVectorStore: failed to parse values_json for memory_vectors.id=${id}`,
      error instanceof Error ? error.stack ?? error.message : error
    );
    throw error;
  }
  return {
    id,
    model: asString(row["model"], "model"),
    dimensions: asNumber(row["dimensions"], "dimensions"),
    sourceNodeId: asString(row["source_node_id"], "source_node_id"),
    values
  };
}

function runWithBindings(db: Database, sql: string, params: readonly BindValue[]): void {
  const statement = db.prepare(sql);
  try {
    statement.run(params as SqlValue[]);
  } finally {
    statement.free();
  }
}

function selectRows(
  db: Database,
  sql: string,
  params: readonly BindValue[]
): ReadonlyArray<Readonly<Record<string, SqlValue>>> {
  const statement = db.prepare(sql);
  const rows: Array<Readonly<Record<string, SqlValue>>> = [];
  try {
    statement.bind(params as SqlValue[]);
    while (statement.step()) {
      rows.push(statement.getAsObject());
    }
  } finally {
    statement.free();
  }
  return rows;
}

export interface SqlJsVectorStoreOptions {
  readonly embeddingProvider?: EmbeddingProvider;
  readonly defaultModel?: string;
}

/**
 * sql.js-backed `VectorStore`.
 *
 * Persistence shape (see `memorySchema.ts`): `memory_vectors(id, model,
 * dimensions, source_node_id, values_json)`. `values_json` is a JSON-encoded
 * `number[]` — sql.js has no native array type, and at ~10k vectors x 384
 * dims the JSON parse cost stays under a single frame budget.
 *
 * Search is a model-filtered linear scan: the indexed `model` column lets the
 * SELECT skip cross-model rows at the SQLite level, then we compute cosine
 * similarity in TS over the materialized rows. This is the same algorithm as
 * `InMemoryVectorStore`. The linear-scan ceiling is ~10k vectors at 384 dims
 * before we'd need to swap in a real ANN library (hnswlib-node etc.).
 */
export class SqlJsVectorStore implements VectorStore {
  private readonly provider: EmbeddingProvider;
  private readonly defaultModel: string | null;

  public constructor(
    private readonly db: Database,
    options: SqlJsVectorStoreOptions = {}
  ) {
    this.provider = options.embeddingProvider ?? new LocalDeterministicEmbeddingProvider();
    this.defaultModel = options.defaultModel ?? null;
  }

  public async upsert(vector: EmbeddingVector): Promise<void> {
    if (vector.values.length !== vector.dimensions) {
      const err = new Error(
        `SqlJsVectorStore.upsert: vector dimensions ${vector.dimensions} does not match values length ${vector.values.length}`
      );
      console.error("SqlJsVectorStore.upsert dimension mismatch", err.stack ?? err.message);
      throw err;
    }

    // Validate against the existing first vector for this model. Same model
    // name MUST imply same dimensionality; mixing breaks cosine search.
    try {
      const existingRows = selectRows(
        this.db,
        "SELECT dimensions FROM memory_vectors WHERE model = ? LIMIT 1",
        [vector.model]
      );
      if (existingRows.length > 0) {
        const firstDimensions = asNumber(
          (existingRows[0] as Readonly<Record<string, SqlValue>>)["dimensions"],
          "dimensions"
        );
        if (firstDimensions !== vector.dimensions) {
          const err = new Error(
            `SqlJsVectorStore.upsert: model "${vector.model}" already has vectors of dimensions ${firstDimensions}; refusing to insert ${vector.dimensions}`
          );
          console.error(
            "SqlJsVectorStore.upsert per-model dimension mismatch",
            err.stack ?? err.message
          );
          throw err;
        }
      }
    } catch (error) {
      // Re-throw — both validation failures and SQL errors should propagate.
      if (error instanceof Error && error.message.startsWith("SqlJsVectorStore.upsert:")) {
        throw error;
      }
      console.error(
        `SqlJsVectorStore.upsert: dimension lookup failed for model=${vector.model}`,
        error instanceof Error ? error.stack ?? error.message : error
      );
      throw error;
    }

    try {
      runWithBindings(
        this.db,
        `INSERT OR REPLACE INTO memory_vectors (${VECTOR_COLUMNS})
           VALUES (?, ?, ?, ?, ?)`,
        [
          vector.id,
          vector.model,
          vector.dimensions,
          vector.sourceNodeId,
          JSON.stringify(vector.values)
        ]
      );
    } catch (error) {
      console.error(
        `SqlJsVectorStore.upsert failed for id=${vector.id}`,
        error instanceof Error ? error.stack ?? error.message : error
      );
      throw error;
    }
  }

  public async delete(id: string): Promise<void> {
    try {
      runWithBindings(this.db, "DELETE FROM memory_vectors WHERE id = ?", [id]);
    } catch (error) {
      console.error(
        `SqlJsVectorStore.delete failed for id=${id}`,
        error instanceof Error ? error.stack ?? error.message : error
      );
      throw error;
    }
  }

  public async query(
    text: string,
    topK: number,
    options: VectorStoreQueryOptions = {}
  ): Promise<readonly VectorStoreQueryHit[]> {
    if (topK <= 0) {
      return [];
    }
    let queryVector: EmbeddingVector;
    try {
      const [embedded] = await this.provider.embed([text]);
      if (!embedded) {
        return [];
      }
      queryVector = embedded;
    } catch (error) {
      console.error(
        "SqlJsVectorStore.query: embedding provider failed",
        error instanceof Error ? error.stack ?? error.message : error
      );
      return [];
    }

    return this.search(queryVector, options.model ?? this.defaultModel ?? queryVector.model, topK);
  }

  /**
   * Direct vector-input search exposed for callers that already have an
   * `EmbeddingVector` and want to avoid re-embedding. Mirrors the
   * `InMemoryVectorStore` algorithm: model-filtered SELECT, then in-memory
   * cosine over the materialized rows.
   */
  public async search(
    queryVector: EmbeddingVector,
    model: string,
    topK: number
  ): Promise<readonly VectorStoreQueryHit[]> {
    if (topK <= 0) {
      return [];
    }
    let rows: ReadonlyArray<Readonly<Record<string, SqlValue>>>;
    try {
      rows = selectRows(
        this.db,
        `SELECT ${VECTOR_COLUMNS} FROM memory_vectors WHERE model = ?`,
        [model]
      );
    } catch (error) {
      console.error(
        `SqlJsVectorStore.search failed for model=${model}`,
        error instanceof Error ? error.stack ?? error.message : error
      );
      return [];
    }

    const hits: VectorStoreQueryHit[] = [];
    for (const row of rows) {
      const stored = rowToVector(row);
      if (stored.dimensions !== queryVector.dimensions) {
        continue;
      }
      const score = cosineSimilarity(queryVector.values, stored.values);
      hits.push({ id: stored.id, score });
    }

    hits.sort((a, b) => b.score - a.score);
    return hits.slice(0, topK);
  }

  /** Test/inspection helper. Not part of the `VectorStore` interface. */
  public size(): number {
    const rows = selectRows(this.db, "SELECT COUNT(*) AS c FROM memory_vectors", []);
    if (rows.length === 0) {
      return 0;
    }
    const row = rows[0] as Readonly<Record<string, SqlValue>>;
    return asNumber(row["c"], "c");
  }
}
