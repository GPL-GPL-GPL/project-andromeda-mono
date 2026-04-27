import { createElement, type ReactElement } from "react";

import { readDesignTokenValue } from "@andromeda/shared/design/tokens";

import { heatTierTokenPaths, type HeatTier } from "./types";

export interface CostTracePoint {
  readonly occurredAt: string;
  readonly cumulativeCostUsd: number;
}

export interface CostTraceChartProps {
  readonly points: readonly CostTracePoint[];
  readonly tier: HeatTier;
  readonly width?: number;
  readonly height?: number;
}

const defaultWidth = 360;
const defaultHeight = 160;
const horizontalPadding = 12;
const verticalPadding = 12;

interface ProjectedPoint {
  readonly x: number;
  readonly y: number;
}

function projectPoints(
  points: readonly CostTracePoint[],
  width: number,
  height: number
): readonly ProjectedPoint[] {
  if (points.length === 0) {
    return [];
  }

  const innerWidth = Math.max(1, width - horizontalPadding * 2);
  const innerHeight = Math.max(1, height - verticalPadding * 2);

  const firstPoint = points[0];
  const lastPoint = points[points.length - 1];
  if (firstPoint === undefined || lastPoint === undefined) {
    return [];
  }

  const startMs = Date.parse(firstPoint.occurredAt);
  const endMs = Date.parse(lastPoint.occurredAt);
  const timeSpanMs = Math.max(1, endMs - startMs);

  let maxCost = 0;
  for (const point of points) {
    if (point.cumulativeCostUsd > maxCost) {
      maxCost = point.cumulativeCostUsd;
    }
  }
  const costSpan = Math.max(maxCost, 0.0001);

  const projected: ProjectedPoint[] = [];
  for (const point of points) {
    const ratioX = points.length === 1 ? 0 : (Date.parse(point.occurredAt) - startMs) / timeSpanMs;
    const ratioY = point.cumulativeCostUsd / costSpan;
    const x = horizontalPadding + innerWidth * Math.min(1, Math.max(0, ratioX));
    const y = verticalPadding + innerHeight * (1 - Math.min(1, Math.max(0, ratioY)));
    projected.push({ x, y });
  }
  return projected;
}

function buildPathDefinition(projected: readonly ProjectedPoint[]): string {
  if (projected.length === 0) {
    return "";
  }
  const segments: string[] = [];
  for (let index = 0; index < projected.length; index += 1) {
    const point = projected[index];
    if (point === undefined) {
      continue;
    }
    segments.push(`${index === 0 ? "M" : "L"}${point.x.toFixed(2)},${point.y.toFixed(2)}`);
  }
  return segments.join(" ");
}

/**
 * Renders cumulative-cost-over-time as a single trace whose stroke is read
 * from `usageHeat.<tier>Trace` so it inherits theme switches automatically.
 */
export interface CostTraceChart {
  render(props: CostTraceChartProps): ReactElement;
}

export class DefaultCostTraceChart implements CostTraceChart {
  public render(props: CostTraceChartProps): ReactElement {
    return CostTraceChartComponent(props);
  }
}

export function CostTraceChartComponent(props: CostTraceChartProps): ReactElement {
  const width = props.width ?? defaultWidth;
  const height = props.height ?? defaultHeight;
  const strokeColor = readDesignTokenValue(heatTierTokenPaths[props.tier]);
  const surfaceColor = readDesignTokenValue("appChrome.shellSurface");
  const borderColor = readDesignTokenValue("appChrome.panelBorder");

  const projected = projectPoints(props.points, width, height);
  const pathDefinition = buildPathDefinition(projected);

  const children: ReactElement[] = [
    createElement("rect", {
      key: "background",
      x: 0,
      y: 0,
      width,
      height,
      fill: surfaceColor,
      stroke: borderColor,
      strokeWidth: 1
    })
  ];

  if (pathDefinition.length > 0) {
    children.push(
      createElement("path", {
        key: "trace",
        d: pathDefinition,
        fill: "none",
        stroke: strokeColor,
        strokeWidth: 2,
        strokeLinecap: "round",
        strokeLinejoin: "round"
      })
    );

    for (let index = 0; index < projected.length; index += 1) {
      const point = projected[index];
      if (point === undefined) {
        continue;
      }
      children.push(
        createElement("circle", {
          key: `point-${index}`,
          cx: point.x,
          cy: point.y,
          r: 2.5,
          fill: strokeColor
        })
      );
    }
  }

  return createElement(
    "svg",
    {
      role: "img",
      "aria-label": "Cumulative cost over time",
      width,
      height,
      viewBox: `0 0 ${width} ${height}`,
      style: { display: "block" }
    },
    children
  );
}
