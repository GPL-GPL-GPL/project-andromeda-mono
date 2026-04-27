import type { MemoryFreshness, MemoryNode } from "@andromeda/shared/memory/types";

export const freshnessThresholds: Readonly<
  Record<MemoryFreshness, { readonly minAgeHours: number }>
> = {
  fresh: { minAgeHours: 0 },        // < 24h
  warm: { minAgeHours: 24 },        // 1d - 7d
  cool: { minAgeHours: 24 * 7 },    // 7d - 30d
  stale: { minAgeHours: 24 * 30 }   // 30d+
};

// Visualization of freshness (e.g. memoryGraphMist semantic token) is the
// renderer's concern. This module only tags nodes; renderer overlays consume
// `MemoryFreshness` through @andromeda/shared/memory/types.
export interface FreshnessTracker {
  tag(node: MemoryNode, lastAccessedAt: string): MemoryNode["freshness"];
}

const MS_PER_HOUR = 1000 * 60 * 60;

// Order buckets descending by minAgeHours so we can short-circuit on the first
// match. Frozen so the order is stable across calls.
const orderedBuckets: ReadonlyArray<{
  readonly bucket: MemoryFreshness;
  readonly minAgeHours: number;
}> = Object.freeze(
  (Object.keys(freshnessThresholds) as MemoryFreshness[])
    .map((bucket) => ({
      bucket,
      minAgeHours: freshnessThresholds[bucket].minAgeHours
    }))
    .sort((a, b) => b.minAgeHours - a.minAgeHours)
);

export class DefaultFreshnessTracker implements FreshnessTracker {
  public tag(
    node: MemoryNode,
    lastAccessedAt: string
  ): MemoryNode["freshness"] {
    const reference = Date.parse(lastAccessedAt);
    const created = Date.parse(node.createdAt);
    if (!Number.isFinite(reference) || !Number.isFinite(created)) {
      console.error("DefaultFreshnessTracker.tag: invalid timestamp", {
        nodeId: node.id,
        createdAt: node.createdAt,
        lastAccessedAt
      });
      return node.freshness;
    }
    // Negative ages (clock skew, future-dated nodes) collapse to 0 hours so we
    // always classify as `fresh` rather than throwing.
    const ageHours = Math.max(0, (reference - created) / MS_PER_HOUR);
    for (const { bucket, minAgeHours } of orderedBuckets) {
      if (ageHours >= minAgeHours) {
        return bucket;
      }
    }
    return "fresh";
  }
}
