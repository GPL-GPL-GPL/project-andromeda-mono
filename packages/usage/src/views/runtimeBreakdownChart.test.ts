import { describe, expect, it } from "vitest";
import type { ReactElement } from "react";

import { readDesignTokenValue } from "@andromeda/shared/design/tokens";

import {
  RuntimeBreakdownChartComponent,
  runtimeIdentityTokenPaths,
  type RuntimeBreakdownSlice
} from "./runtimeBreakdownChart";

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

function findRectsWithDataRuntime(node: ReactElement): readonly ReactElement[] {
  const matches: ReactElement[] = [];
  for (const child of flattenChildren(node)) {
    if ((child as { readonly type?: unknown }).type !== "rect") {
      continue;
    }
    const props = (child as { readonly props: Record<string, unknown> }).props;
    if (typeof props["data-runtime"] === "string") {
      matches.push(child);
    }
  }
  return matches;
}

describe("RuntimeBreakdownChartComponent", () => {
  it("colors each runtime bar with its runtime-identity design token", () => {
    const slices: readonly RuntimeBreakdownSlice[] = [
      { runtime: "andromeda-agent", costUsd: 0.8, tokens: 1500 }
    ];
    const element = RuntimeBreakdownChartComponent({ slices });
    const rects = findRectsWithDataRuntime(element);

    expect(rects).toHaveLength(slices.length);
    for (let index = 0; index < rects.length; index += 1) {
      const slice = slices[index];
      const rect = rects[index];
      if (slice === undefined || rect === undefined) {
        continue;
      }
      const props = (rect as { readonly props: Record<string, unknown> }).props;
      expect(props["data-runtime"]).toBe(slice.runtime);
      expect(props["fill"]).toBe(readDesignTokenValue(runtimeIdentityTokenPaths[slice.runtime]));
    }
  });

  it("renders one bar segment per input slice", () => {
    const slices: readonly RuntimeBreakdownSlice[] = [
      { runtime: "andromeda-agent", costUsd: 2, tokens: 200 }
    ];
    const element = RuntimeBreakdownChartComponent({ slices });
    expect(findRectsWithDataRuntime(element)).toHaveLength(1);
  });
});
