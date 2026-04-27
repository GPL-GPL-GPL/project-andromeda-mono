import type { MemoryEdge, MemoryNode } from "@andromeda/shared/memory/types";

export interface MemoryGraphSnapshot {
  readonly capturedAt: string;
  readonly nodes: readonly MemoryNode[];
  readonly edges: readonly MemoryEdge[];
}

export interface MemoryGraph {
  addNode(node: MemoryNode): Promise<void>;
  addEdge(edge: MemoryEdge): Promise<void>;
  getNode(id: string): Promise<MemoryNode | null>;
  neighbors(id: string): Promise<readonly MemoryNode[]>;
  subgraph(rootId: string, depth: number): Promise<MemoryGraphSnapshot>;
}

/**
 * In-memory implementation of `MemoryGraph` backed by two `Map`s.
 *
 * Persistence to sql.js is intentionally deferred to Round 3 once Track A's
 * sql.js bootstrap lands. The public surface keeps a `Promise`-returning shape
 * so swapping in a SQLite-backed adjacency layer is mechanical and does not
 * leak through callers.
 */
export class LocalMemoryGraph implements MemoryGraph {
  private readonly nodes: Map<string, MemoryNode> = new Map();
  private readonly edges: Map<string, MemoryEdge> = new Map();
  // Adjacency caches outgoing edges per source node id for O(1) neighbor walks.
  private readonly outgoing: Map<string, Set<string>> = new Map();

  public addNode(node: MemoryNode): Promise<void> {
    this.nodes.set(node.id, node);
    if (!this.outgoing.has(node.id)) {
      this.outgoing.set(node.id, new Set());
    }
    return Promise.resolve();
  }

  public addEdge(edge: MemoryEdge): Promise<void> {
    this.edges.set(edge.id, edge);
    const fromAdj = this.outgoing.get(edge.from) ?? new Set<string>();
    fromAdj.add(edge.id);
    this.outgoing.set(edge.from, fromAdj);
    // Ensure the destination node has an entry so it shows up in `subgraph`
    // traversal even if it was added before the edge.
    if (!this.outgoing.has(edge.to)) {
      this.outgoing.set(edge.to, new Set());
    }
    return Promise.resolve();
  }

  public getNode(id: string): Promise<MemoryNode | null> {
    return Promise.resolve(this.nodes.get(id) ?? null);
  }

  public neighbors(id: string): Promise<readonly MemoryNode[]> {
    const adj = this.outgoing.get(id);
    if (!adj || adj.size === 0) {
      return Promise.resolve([]);
    }
    const result: MemoryNode[] = [];
    for (const edgeId of adj) {
      const edge = this.edges.get(edgeId);
      if (!edge) {
        continue;
      }
      const target = this.nodes.get(edge.to);
      if (target) {
        result.push(target);
      }
    }
    return Promise.resolve(result);
  }

  /**
   * BFS from `rootId` capped at `depth` hops. `depth = 0` returns only the
   * root node. Negative depths short-circuit to an empty snapshot rather than
   * silently looping. Visited bookkeeping prevents revisits in cycles.
   */
  public subgraph(rootId: string, depth: number): Promise<MemoryGraphSnapshot> {
    const capturedAt = new Date().toISOString();
    if (depth < 0) {
      return Promise.resolve({ capturedAt, nodes: [], edges: [] });
    }
    const root = this.nodes.get(rootId);
    if (!root) {
      return Promise.resolve({ capturedAt, nodes: [], edges: [] });
    }

    const visitedNodes: Map<string, MemoryNode> = new Map();
    const visitedEdges: Map<string, MemoryEdge> = new Map();
    visitedNodes.set(root.id, root);

    let frontier: string[] = [root.id];
    for (let hop = 0; hop < depth; hop += 1) {
      const nextFrontier: string[] = [];
      for (const nodeId of frontier) {
        const adj = this.outgoing.get(nodeId);
        if (!adj) {
          continue;
        }
        for (const edgeId of adj) {
          const edge = this.edges.get(edgeId);
          if (!edge || visitedEdges.has(edge.id)) {
            continue;
          }
          visitedEdges.set(edge.id, edge);
          const target = this.nodes.get(edge.to);
          if (target && !visitedNodes.has(target.id)) {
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

    return Promise.resolve({
      capturedAt,
      nodes: Array.from(visitedNodes.values()),
      edges: Array.from(visitedEdges.values())
    });
  }
}
