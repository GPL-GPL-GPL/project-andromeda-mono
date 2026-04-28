import { describe, expect, it } from "vitest";
import type { ReactElement } from "react";

import {
  ModelMixChartComponent,
  orderSlicesByTokenTotal,
  type ModelMixSlice
} from "./modelMixChart";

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

function findRectsWithModel(node: ReactElement): readonly ReactElement[] {
  const matches: ReactElement[] = [];
  for (const child of flattenChildren(node)) {
    if ((child as { readonly type?: unknown }).type !== "rect") {
      continue;
    }
    const props = (child as { readonly props: Record<string, unknown> }).props;
    if (typeof props["data-model"] === "string") {
      matches.push(child);
    }
  }
  return matches;
}

describe("ModelMixChartComponent", () => {
  it("renders one row per model and covers every input model", () => {
    const slices: readonly ModelMixSlice[] = [
      { model: "claude-sonnet-4.7", provider: "anthropic", tokens: 800, costUsd: 0.5 },
      { model: "claude-opus-4.7", provider: "anthropic", tokens: 1200, costUsd: 0.7 },
      { model: "claude-haiku-4.5", provider: "anthropic", tokens: 200, costUsd: 0.05 }
    ];
    const element = ModelMixChartComponent({ slices });
    const rects = findRectsWithModel(element);
    expect(rects).toHaveLength(slices.length);
    const modelsRendered = rects
      .map((rect) => (rect as { readonly props: Record<string, unknown> }).props["data-model"])
      .filter((value): value is string => typeof value === "string");
    expect(new Set(modelsRendered)).toEqual(new Set(slices.map((slice) => slice.model)));
  });

  it("orders slices by token total descending", () => {
    const slices: readonly ModelMixSlice[] = [
      { model: "small", provider: "anthropic", tokens: 100, costUsd: 0.01 },
      { model: "large", provider: "anthropic", tokens: 5000, costUsd: 0.5 },
      { model: "medium", provider: "anthropic", tokens: 1000, costUsd: 0.1 }
    ];
    const ordered = orderSlicesByTokenTotal(slices);
    expect(ordered.map((slice) => slice.model)).toEqual(["large", "medium", "small"]);

    const element = ModelMixChartComponent({ slices });
    const rects = findRectsWithModel(element);
    const renderedOrder = rects.map(
      (rect) => (rect as { readonly props: Record<string, unknown> }).props["data-model"]
    );
    expect(renderedOrder).toEqual(["large", "medium", "small"]);
  });
});
