import type { Database } from "sql.js";

/**
 * Phase 5 memory schema (sql.js-compatible). One DDL statement per array entry
 * so the migration runner can execute them sequentially without parsing
 * compound statements.
 *
 * Tables:
 *   - memory_nodes: graph vertices for missions/events/file-touches/reviews/
 *     summaries/embeddings/compaction-snapshots. `payload_json` carries the
 *     opaque per-kind payload; the column name mirrors `events.payload_json`
 *     in the catalog schema for cross-table consistency.
 *   - memory_edges: directed adjacency. Indexed on both `from_node` and
 *     `to_node` so neighbor lookups in either direction are O(log n) on the
 *     btree rather than a table scan.
 *   - memory_vectors: embedding rows keyed by id, with a model index so the
 *     model-filtered linear scan in `SqlJsVectorStore.search` only reads
 *     same-model rows.
 */
export const MEMORY_DB_SCHEMA_VERSION = 1 as const;

export const MEMORY_DB_MIGRATIONS: readonly string[] = [
  `CREATE TABLE IF NOT EXISTS memory_nodes (
    id TEXT PRIMARY KEY NOT NULL,
    kind TEXT NOT NULL,
    created_at TEXT NOT NULL,
    freshness TEXT NOT NULL,
    payload_json TEXT NOT NULL,
    embedding_id TEXT
  )`,
  `CREATE TABLE IF NOT EXISTS memory_edges (
    id TEXT PRIMARY KEY NOT NULL,
    kind TEXT NOT NULL,
    from_node TEXT NOT NULL,
    to_node TEXT NOT NULL,
    weight REAL NOT NULL
  )`,
  `CREATE INDEX IF NOT EXISTS idx_memory_edges_from_node ON memory_edges (from_node)`,
  `CREATE INDEX IF NOT EXISTS idx_memory_edges_to_node ON memory_edges (to_node)`,
  `CREATE TABLE IF NOT EXISTS memory_vectors (
    id TEXT PRIMARY KEY NOT NULL,
    model TEXT NOT NULL,
    dimensions INTEGER NOT NULL,
    source_node_id TEXT NOT NULL,
    values_json TEXT NOT NULL
  )`,
  `CREATE INDEX IF NOT EXISTS idx_memory_vectors_model ON memory_vectors (model)`,
  `CREATE TABLE IF NOT EXISTS _memory_schema_meta (
    id INTEGER PRIMARY KEY CHECK (id = 1),
    version INTEGER NOT NULL,
    updated_at TEXT NOT NULL
  )`
];

/**
 * SQL upsert recording the memory schema version into `_memory_schema_meta`
 * on every successful migration apply. Idempotent via `INSERT OR REPLACE` on
 * the constant id=1 row. Bind the integer version first, the ISO timestamp
 * second.
 */
export const MEMORY_DB_SCHEMA_META_UPSERT =
  `INSERT OR REPLACE INTO _memory_schema_meta (id, version, updated_at) VALUES (1, ?, ?)` as const;

/**
 * SQL statement reading the recorded memory schema version. Returns zero
 * rows on a brand-new DB or one created before the meta table existed; the
 * bootstrap interprets that as `version === null`.
 */
export const MEMORY_DB_SCHEMA_META_SELECT =
  `SELECT version FROM _memory_schema_meta WHERE id = 1` as const;

/**
 * Apply the memory schema migrations against an existing sql.js Database.
 * Idempotent: every statement uses `IF NOT EXISTS`, so re-running it on a DB
 * that already has the tables is a no-op and cheap.
 *
 * Wraps the migrations in a single transaction so a partial failure leaves the
 * DB unchanged. On rollback failure we still throw the original error after
 * logging the rollback attempt.
 */
export function applyMemoryMigrations(db: Database): void {
  try {
    db.run("BEGIN");
    for (const migration of MEMORY_DB_MIGRATIONS) {
      db.run(migration);
    }
    db.run(MEMORY_DB_SCHEMA_META_UPSERT, [
      MEMORY_DB_SCHEMA_VERSION,
      new Date().toISOString()
    ]);
    db.run("COMMIT");
  } catch (error) {
    try {
      db.run("ROLLBACK");
    } catch (rollbackError) {
      console.error(
        "applyMemoryMigrations: rollback after migration failure also failed",
        rollbackError instanceof Error
          ? rollbackError.stack ?? rollbackError.message
          : rollbackError
      );
    }
    console.error(
      "applyMemoryMigrations: migration failure",
      error instanceof Error ? error.stack ?? error.message : error
    );
    throw error;
  }
}
