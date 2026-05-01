import type {
  AtlasBlockKind,
  AtlasBounds,
  AtlasLayoutArtifact,
  AtlasPoint
} from "@andromeda/workflow-atlas";

import type { AtlasViewState } from "../atlasViewState";

export interface AtlasBlockRef {
  readonly kind: AtlasBlockKind;
  readonly id: string;
}

export function screenToWorld(
  point: AtlasPoint,
  view: AtlasViewState
): AtlasPoint {
  return {
    x: (point.x - view.x) / view.scale,
    y: (point.y - view.y) / view.scale
  };
}

export function hitTestAtlasLayout(
  layout: AtlasLayoutArtifact,
  worldPoint: AtlasPoint,
  threshold = 10
): AtlasBlockRef | null {
  for (const node of [...layout.nodes].reverse()) {
    if (isPointInBounds(worldPoint, node.bounds)) {
      return { kind: "node", id: node.id };
    }
  }

  for (const edge of layout.edges) {
    if (isPointNearPolyline(worldPoint, edge.points, threshold)) {
      return { kind: "edge", id: edge.id };
    }
  }

  for (const group of [...layout.groups].reverse()) {
    if (isPointInBounds(worldPoint, group.bounds)) {
      return { kind: "subgraph", id: group.id };
    }
  }

  return null;
}

export function isPointInBounds(point: AtlasPoint, bounds: AtlasBounds): boolean {
  return (
    point.x >= bounds.x &&
    point.x <= bounds.x + bounds.width &&
    point.y >= bounds.y &&
    point.y <= bounds.y + bounds.height
  );
}

export function isPointNearPolyline(
  point: AtlasPoint,
  points: readonly AtlasPoint[],
  threshold: number
): boolean {
  if (points.length < 2) {
    return false;
  }

  for (let index = 1; index < points.length; index += 1) {
    if (distanceToSegment(point, points[index - 1]!, points[index]!) <= threshold) {
      return true;
    }
  }

  return false;
}

function distanceToSegment(point: AtlasPoint, start: AtlasPoint, end: AtlasPoint): number {
  const dx = end.x - start.x;
  const dy = end.y - start.y;
  const lengthSquared = dx * dx + dy * dy;

  if (lengthSquared === 0) {
    return Math.hypot(point.x - start.x, point.y - start.y);
  }

  const t = Math.max(
    0,
    Math.min(1, ((point.x - start.x) * dx + (point.y - start.y) * dy) / lengthSquared)
  );
  const projectedX = start.x + t * dx;
  const projectedY = start.y + t * dy;
  return Math.hypot(point.x - projectedX, point.y - projectedY);
}
