export type MemoryNodeKind =
  | "mission"
  | "event"
  | "file-touch"
  | "review"
  | "summary"
  | "embedding"
  | "compaction-snapshot";

export type MemoryFreshness = "fresh" | "warm" | "cool" | "stale";

export interface MemoryNode {
  readonly id: string;
  readonly kind: MemoryNodeKind;
  readonly createdAt: string;
  readonly freshness: MemoryFreshness;
  readonly payload: Readonly<Record<string, unknown>>;
  readonly embeddingId: string | null;
}

export type MemoryEdgeKind =
  | "derived-from"
  | "references"
  | "reviewed-by"
  | "compacted-into"
  | "cites";

export interface MemoryEdge {
  readonly id: string;
  readonly kind: MemoryEdgeKind;
  readonly from: string;
  readonly to: string;
  readonly weight: number;
}

export interface EmbeddingVector {
  readonly id: string;
  readonly model: string;
  readonly dimensions: number;
  readonly values: readonly number[];
  readonly sourceNodeId: string;
}

export interface RetrievalQueryFilter {
  readonly kinds: readonly MemoryNodeKind[];
  readonly freshness: readonly MemoryFreshness[];
  readonly missionIds: readonly string[];
  readonly projectIds: readonly string[];
}

export interface RetrievalQuery {
  readonly text: string;
  readonly filter: RetrievalQueryFilter;
  readonly topK: number;
}

export interface RetrievalResult {
  readonly nodes: readonly MemoryNode[];
  readonly scores: readonly number[];
  readonly evaluatedAt: string;
}

export interface CompactionSnapshot {
  readonly id: string;
  readonly policyId: string;
  readonly inputNodeIds: readonly string[];
  readonly outputSummary: string;
  readonly tokensBefore: number;
  readonly tokensAfter: number;
  readonly createdAt: string;
}
