import { describe, expect, it } from "vitest";
import type { ReactElement } from "react";

import { readDesignTokenValue } from "@andromeda/shared/design/tokens";

import {
  CostTraceChartComponent,
  type CostTracePoint
} from "./costTraceChart";
import { heatTierTokenPaths } from "./types";

interface SvgElement extends ReactElement {
  readonly props: {
    readonly children: ReactElement | readonly ReactElement[];
  };
}

function flattenChildren(node: ReactElement): readonly ReactElement[] {
  const props = (node as { readonly props?: { readonly children?: unknown } }).props ?? {};
  const children = (props as { readonly children?: unknown }).children;
  if (children === undefined || children === null) {
    return [];
  }
  if (Array.isArray(children)) {
    return children.filter((child): child is ReactElement => child !== null && typeof child === "object");
  }
  if (typeof children === "object") {
    return [children as ReactElement];
  }
  return [];
}

function findByType(node: ReactElement, type: string): readonly ReactElement[] {
  const matches: ReactElement[] = [];
  for (const child of flattenChildren(node)) {
    if ((child as { readonly type?: unknown }).type === type) {
      matches.push(child);
    }
  }
  return matches;
}

describe("CostTraceChartComponent", () => {
  it("renders no path when given empty data", () => {
    const element = CostTraceChartComponent({ points: [], tier: "cool" }) as SvgElement;
    expect((element as { readonly type?: unknown }).type).toBe("svg");
    const paths = findByType(element, "path");
    expect(paths).toHaveLength(0);
    const circles = findByType(element, "circle");
    expect(circles).toHaveLength(0);
  });

  it("renders a path plus one circle per populated point and uses the tier-token stroke", () => {
    const points: readonly CostTracePoint[] = [
      { occurredAt: "2026-04-25T00:00:00.000Z", cumulativeCostUsd: 0.1 },
      { occurredAt: "2026-04-25T01:00:00.000Z", cumulativeCostUsd: 0.5 },
      { occurredAt: "2026-04-25T02:00:00.000Z", cumulativeCostUsd: 1.2 }
    ];
    const element = CostTraceChartComponent({ points, tier: "warm" }) as SvgElement;
    const paths = findByType(element, "path");
    const circles = findByType(element, "circle");
    expect(paths).toHaveLength(1);
    expect(circles).toHaveLength(points.length);

    const pathProps = (paths[0] as { readonly props: { readonly stroke: string; readonly d: string } }).props;
    expect(pathProps.stroke).toBe(readDesignTokenValue(heatTierTokenPaths.warm));
    expect(pathProps.d.length).toBeGreaterThan(0);
  });
});
