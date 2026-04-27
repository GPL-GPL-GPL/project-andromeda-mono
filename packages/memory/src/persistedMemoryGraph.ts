import type { Database, SqlValue } from "sql.js";

import type {
  MemoryEdge,
  MemoryEdgeKind,
  MemoryFreshness,
  MemoryNode,
  MemoryNodeKind
} from "@andromeda/shared/memory/types";

import type { MemoryGraph, MemoryGraphSnapshot } from "./memoryGraph";

type BindValue = string | number | null;

const NODE_COLUMNS = "id, kind, created_at, freshness, payload_json, embedding_id";
const EDGE_COLUMNS = "id, kind, from_node, to_node, weight";

function asString(value: SqlValue | undefined, column: string): string {
  if (typeof value !== "string") {
    throw new Error(`SqlJsMemoryGraph: expected string column "${column}", got ${typeof value}`);
  }
  return value;
}

function asNullableString(value: SqlValue | undefined): string | null {
  if (value === null || value === undefined) {
    return null;
  }
  if (typeof value !== "string") {
    throw new Error(`SqlJsMemoryGraph: expected nullable string, got ${typeof value}`);
  }
  return value;
}

function asNumber(value: SqlValue | undefined, column: string): number {
  if (typeof value !== "number") {
    throw new Error(`SqlJsMemoryGraph: expected number column "${column}", got ${typeof value}`);
  }
  return value;
}

function rowToNode(row: Readonly<Record<string, SqlValue>>): MemoryNode {
  const id = asString(row["id"], "id");
  let payload: Readonly<Record<string, unknown>>;
  try {
    payload = JSON.parse(asString(row["payload_json"], "payload_json")) as Readonly<
      Record<string, unknown>
    >;
  } catch (error) {
    console.error(
      `SqlJsMemoryGraph: failed to parse payload_json for memory_nodes.id=${id}`,
      error instanceof Error ? error.stack ?? error.message : error
    );
    throw error;
  }
  return {
    id,
    kind: asString(row["kind"], "kind") as MemoryNodeKind,
    createdAt: asString(row["created_at"], "created_at"),
    freshness: asString(row["freshness"], "freshness") as MemoryFreshness,
    payload,
    embeddingId: asNullableString(row["embedding_id"])
  };
}

function rowToEdge(row: Readonly<Record<string, SqlValue>>): MemoryEdge {
  return {
    id: asString(row["id"], "id"),
    kind: asString(row["kind"], "kind") as MemoryEdgeKind,
    from: asString(row["from_node"], "from_node"),
    to: asString(row["to_node"], "to_node"),
    weight: asNumber(row["weight"], "weight")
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

/**
 * sql.js-backed `MemoryGraph` implementation.
 *
 * Mirrors `LocalMemoryGraph`'s public surface but stores nodes/edges in the
 * `memory_nodes` / `memory_edges` tables (see `memorySchema.ts`). Adjacency
 * walks pull neighbors via SQL on the indexed `from_node` column; the BFS
 * itself stays in JS so each hop is one SELECT per visited node — small data
 * volumes per session make this acceptable, and it avoids recursive CTEs that
 * sql.js's bundled SQLite supports inconsistently across versions.
 *
 * The caller owns the `Database` lifecycle (open/close/persist). This class
 * does NOT serialize the in-memory db to disk; that's the bootstrap helper's
 * job after a write batch.
 */
export class SqlJsMemoryGraph implements MemoryGraph {
  public constructor(private readonly db: Database) {}

  public async addNode(node: MemoryNode): Promise<void> {
    try {
      runWithBindings(
        this.db,
        `INSERT OR REPLACE INTO memory_nodes (${NODE_COLUMNS})
           VALUES (?, ?, ?, ?, ?, ?)`,
        [
          node.id,
          node.kind,
          node.createdAt,
          node.freshness,
          JSON.stringify(node.payload),
          node.embeddingId
        ]
      );
    } catch (error) {
      console.error(
        `SqlJsMemoryGraph.addNode failed for id=${node.id}`,
        error instanceof Error ? error.stack ?? error.message : error
      );
      throw error;
    }
  }

  public async addEdge(edge: MemoryEdge): Promise<void> {
    try {
      runWithBindings(
        this.db,
        `INSERT OR REPLACE INTO memory_edges (${EDGE_COLUMNS})
           VALUES (?, ?, ?, ?, ?)`,
        [edge.id, edge.kind, edge.from, edge.to, edge.weight]
      );
    } catch (error) {
      console.error(
        `SqlJsMemoryGraph.addEdge failed for id=${edge.id}`,
        error instanceof Error ? error.stack ?? error.message : error
      );
      throw error;
    }
  }

  public async getNode(id: string): Promise<MemoryNode | null> {
    try {
      const rows = selectRows(
        this.db,
        `SELECT ${NODE_COLUMNS} FROM memory_nodes WHERE id = ?`,
        [id]
      );
      if (rows.length === 0) {
        return null;
      }
      return rowToNode(rows[0] as Readonly<Record<string, SqlValue>>);
    } catch (error) {
      console.error(
        `SqlJsMemoryGraph.getNode failed for id=${id}`,
        error instanceof Error ? error.stack ?? error.message : error
      );
      throw error;
    }
  }

  public async neighbors(id: string): Promise<readonly MemoryNode[]> {
    try {
      const rows = selectRows(
        this.db,
        `SELECT n.id, n.kind, n.created_at, n.freshness, n.payload_json, n.embedding_id
           FROM memory_edges e
           JOIN memory_nodes n ON n.id = e.to_node
          WHERE e.from_node = ?`,
        [id]
      );
      return rows.map((row) => rowToNode(row));
    } catch (error) {
      console.error(
        `SqlJsMemoryGraph.neighbors failed for id=${id}`,
        error instanceof Error ? error.stack ?? error.message : error
      );
      throw error;
    }
  }

  /**
   * BFS from `rootId` capped at `depth` hops. Each hop pulls outgoing edges +
   * their target nodes via a single indexed SELECT on `from_node`. Visited
   * bookkeeping prevents revisits in cycles; `depth = 0` returns just the
   * root node.
   */
  public async subgraph(rootId: string, depth: number): Promise<MemoryGraphSnapshot> {
    const capturedAt = new Date().toISOString();
    if (depth < 0) {
      return { capturedAt, nodes: [], edges: [] };
    }
    const root = await this.getNode(rootId);
    if (root === null) {
      return { capturedAt, nodes: [], edges: [] };
    }

    const visitedNodes: Map<string, MemoryNode> = new Map();
    const visitedEdges: Map<string, MemoryEdge> = new Map();
    visitedNodes.set(root.id, root);

    let frontier: string[] = [root.id];
    for (let hop = 0; hop < depth; hop += 1) {
      const nextFrontier: string[] = [];
      for (const nodeId of frontier) {
        const edgeRows = selectRows(
          this.db,
          `SELECT ${EDGE_COLUMNS} FROM memory_edges WHERE from_node = ?`,
          [nodeId]
        );
        for (const edgeRow of edgeRows) {
          const edge = rowToEdge(edgeRow);
          if (visitedEdges.has(edge.id)) {
            continue;
          }
          visitedEdges.set(edge.id, edge);
          if (visitedNodes.has(edge.to)) {
            continue;
          }
          const target = await this.getNode(edge.to);
          if (target !== null) {
            visitedNodes.set(target.id, target);
            nextFrontier.push(target.id);
          }
        }
      }
      if (nextFrontier.length === 0) {
        break;
      }
      frontier = nextFrontier;
    }

    return {
      capturedAt,
      nodes: Array.from(visitedNodes.values()),
      edges: Array.from(visitedEdges.values())
    };
  }
}
