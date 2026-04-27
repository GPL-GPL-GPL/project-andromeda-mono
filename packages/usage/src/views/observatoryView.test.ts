import { describe, expect, it } from "vitest";
import type { ReactElement } from "react";

import { ObservatoryShell, type ObservatoryDataset } from "./observatoryView";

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

function walk(node: ReactElement): readonly ReactElement[] {
  const collected: ReactElement[] = [node];
  for (const child of flattenChildren(node)) {
    collected.push(...walk(child));
  }
  return collected;
}

describe("ObservatoryShell", () => {
  it("composes all four charts and surfaces the data timestamp in the header", () => {
    const dataset: ObservatoryDataset = {
      costTracePoints: [
        { occurredAt: "2026-04-25T00:00:00.000Z", cumulativeCostUsd: 0.1 },
        { occurredAt: "2026-04-25T01:00:00.000Z", cumulativeCostUsd: 0.4 }
      ],
      runtimeSlices: [
        { runtime: "codex-cli", costUsd: 0.2, tokens: 500 },
        { runtime: "claude-code-cli", costUsd: 0.3, tokens: 700 }
      ],
      modelSlices: [
        { model: "gpt-5", provider: "openai", tokens: 800, costUsd: 0.2 },
        { model: "claude-sonnet-4.7", provider: "anthropic", tokens: 600, costUsd: 0.1 }
      ],
      aggregateCostUsd: 5.4,
      lastUpdatedAt: "2026-04-26T12:34:56.000Z"
    };

    const element = ObservatoryShell({
      view: "heat-map",
      filter: {},
      dataset
    });

    const allNodes = walk(element);
    const chartTags = new Set<string>();
    for (const node of allNodes) {
      const props = (node as { readonly props?: Record<string, unknown> }).props;
      if (props === undefined) {
        continue;
      }
      const chart = props["data-chart"];
      if (typeof chart === "string") {
        chartTags.add(chart);
      }
    }
    expect(chartTags).toEqual(
      new Set(["cost-trace", "runtime-breakdown", "model-mix", "star-heat"])
    );

    const timestampNodes = allNodes.filter((node) => {
      const props = (node as { readonly props?: Record<string, unknown> }).props;
      return props !== undefined && props["data-last-updated-at"] === dataset.lastUpdatedAt;
    });
    expect(timestampNodes.length).toBeGreaterThan(0);
  });
});
