import { createElement, type ReactElement } from "react";

import { readDesignTokenValue } from "@andromeda/shared/design/tokens";

import { CostTraceChartComponent, type CostTracePoint } from "./costTraceChart";
import { ModelMixChartComponent, type ModelMixSlice } from "./modelMixChart";
import {
  RuntimeBreakdownChartComponent,
  type RuntimeBreakdownSlice
} from "./runtimeBreakdownChart";
import { DefaultStarHeatOverlay } from "./starHeatOverlay";
import {
  heatTierTokenPaths,
  type HeatTier,
  type ObservatoryFilter,
  type ObservatoryView
} from "./types";

/**
 * Minimal data shape consumed by the observatory shell. Each rollup row carries
 * the totals the four charts project. The IPC bridge (Round 4 Track F) hands
 * down a value of this shape; the charts themselves accept narrower props.
 */
export interface ObservatoryDataset {
  readonly costTracePoints: readonly CostTracePoint[];
  readonly runtimeSlices: readonly RuntimeBreakdownSlice[];
  readonly modelSlices: readonly ModelMixSlice[];
  readonly aggregateCostUsd: number;
  readonly lastUpdatedAt: string;
}

/**
 * Top-level shell input. Each chart's data shape is optional; if `dataset`
 * is provided it supplies all four; otherwise the legacy per-chart props are
 * read directly. Either route is valid.
 */
export interface ObservatoryViewProps {
  readonly view: ObservatoryView;
  readonly filter: ObservatoryFilter;
  readonly heatTier?: HeatTier;
  readonly costTracePoints?: readonly CostTracePoint[];
  readonly runtimeSlices?: readonly RuntimeBreakdownSlice[];
  readonly modelSlices?: readonly ModelMixSlice[];
  readonly dataset?: ObservatoryDataset;
  readonly lastUpdatedAt?: string;
}

function pickHeatTier(props: ObservatoryViewProps): HeatTier {
  if (props.heatTier !== undefined) {
    return props.heatTier;
  }
  if (props.dataset !== undefined) {
    const overlay = new DefaultStarHeatOverlay();
    return overlay.classify(props.dataset.aggregateCostUsd);
  }
  return "cool";
}

/**
 * Composes the four observatory charts plus the heat overlay status badge.
 * Renders header (title + last-updated timestamp) over a CSS grid of charts.
 */
export function ObservatoryShell(props: ObservatoryViewProps): ReactElement {
  const surfaceColor = readDesignTokenValue("appChrome.shellSurface");
  const panelSurfaceColor = readDesignTokenValue("appChrome.panelSurface");
  const borderColor = readDesignTokenValue("appChrome.panelBorder");
  const primaryTextColor = readDesignTokenValue("appChrome.textPrimary");
  const secondaryTextColor = readDesignTokenValue("appChrome.textSecondary");

  const heatTier = pickHeatTier(props);
  const heatColor = readDesignTokenValue(heatTierTokenPaths[heatTier]);

  const costTracePoints = props.dataset?.costTracePoints ?? props.costTracePoints ?? [];
  const runtimeSlices = props.dataset?.runtimeSlices ?? props.runtimeSlices ?? [];
  const modelSlices = props.dataset?.modelSlices ?? props.modelSlices ?? [];
  const lastUpdatedAt =
    props.dataset?.lastUpdatedAt ?? props.lastUpdatedAt ?? null;

  const headerNode = createElement(
    "header",
    {
      key: "header",
      style: {
        display: "flex",
        alignItems: "baseline",
        justifyContent: "space-between",
        gap: "12px",
        padding: "12px 16px",
        borderBottomColor: borderColor,
        borderBottomStyle: "solid",
        borderBottomWidth: "1px"
      }
    },
    createElement(
      "h2",
      {
        key: "title",
        style: {
          margin: 0,
          color: primaryTextColor,
          fontSize: "1.05rem",
          fontFamily: "Inter, ui-sans-serif, system-ui, sans-serif"
        }
      },
      "Observatory"
    ),
    createElement(
      "div",
      {
        key: "meta",
        style: {
          display: "flex",
          alignItems: "center",
          gap: "12px",
          fontSize: "0.78rem",
          color: secondaryTextColor,
          fontFamily: "Inter, ui-sans-serif, system-ui, sans-serif"
        }
      },
      createElement(
        "span",
        {
          key: "view",
          "data-active-view": props.view
        },
        `view: ${props.view}`
      ),
      createElement(
        "span",
        {
          key: "heat",
          "data-heat-tier": heatTier,
          style: { color: heatColor }
        },
        `heat: ${heatTier}`
      ),
      createElement(
        "time",
        {
          key: "timestamp",
          dateTime: lastUpdatedAt ?? "",
          "data-last-updated-at": lastUpdatedAt ?? ""
        },
        lastUpdatedAt !== null ? `updated ${lastUpdatedAt}` : "updated never"
      )
    )
  );

  const gridNode = createElement(
    "div",
    {
      key: "grid",
      style: {
        display: "grid",
        gridTemplateColumns: "repeat(2, minmax(0, 1fr))",
        gap: "12px",
        padding: "12px 16px"
      }
    },
    createElement(
      "section",
      {
        key: "cost-trace",
        "data-chart": "cost-trace",
        style: {
          backgroundColor: panelSurfaceColor,
          borderColor: borderColor,
          borderStyle: "solid",
          borderWidth: "1px",
          borderRadius: "8px",
          padding: "10px",
          minWidth: 0,
          overflow: "hidden"
        }
      },
      CostTraceChartComponent({ points: costTracePoints, tier: heatTier })
    ),
    createElement(
      "section",
      {
        key: "runtime-breakdown",
        "data-chart": "runtime-breakdown",
        style: {
          backgroundColor: panelSurfaceColor,
          borderColor: borderColor,
          borderStyle: "solid",
          borderWidth: "1px",
          borderRadius: "8px",
          padding: "10px",
          minWidth: 0,
          overflow: "hidden"
        }
      },
      RuntimeBreakdownChartComponent({ slices: runtimeSlices })
    ),
    createElement(
      "section",
      {
        key: "model-mix",
        "data-chart": "model-mix",
        style: {
          backgroundColor: panelSurfaceColor,
          borderColor: borderColor,
          borderStyle: "solid",
          borderWidth: "1px",
          borderRadius: "8px",
          padding: "10px",
          minWidth: 0,
          overflow: "hidden"
        }
      },
      ModelMixChartComponent({ slices: modelSlices })
    ),
    createElement(
      "section",
      {
        key: "heat-status",
        "data-chart": "star-heat",
        style: {
          backgroundColor: panelSurfaceColor,
          borderColor: borderColor,
          borderStyle: "solid",
          borderWidth: "1px",
          borderRadius: "8px",
          padding: "10px",
          minWidth: 0,
          overflow: "hidden",
          color: primaryTextColor,
          display: "flex",
          flexDirection: "column",
          gap: "8px"
        }
      },
      createElement(
        "div",
        {
          key: "heat-label",
          style: { color: secondaryTextColor, fontSize: "0.78rem" }
        },
        "star heat overlay"
      ),
      createElement("div", {
        key: "heat-swatch",
        "data-heat-swatch": heatTier,
        style: {
          width: "100%",
          height: "8px",
          backgroundColor: heatColor,
          borderRadius: "4px"
        }
      }),
      createElement(
        "div",
        {
          key: "heat-amount",
          style: {
            fontSize: "0.92rem",
            color: primaryTextColor,
            fontFamily: "Inter, ui-sans-serif, system-ui, sans-serif"
          }
        },
        props.dataset !== undefined
          ? `aggregate spend: $${props.dataset.aggregateCostUsd.toFixed(2)}`
          : "aggregate spend pending"
      )
    )
  );

  return createElement(
    "section",
    {
      "data-component": "observatory-shell",
      "data-view": props.view,
      style: {
        backgroundColor: surfaceColor,
        color: primaryTextColor,
        borderColor: borderColor,
        borderStyle: "solid",
        borderWidth: "1px",
        borderRadius: "8px",
        display: "flex",
        flexDirection: "column",
        minWidth: 0,
        overflow: "hidden"
      }
    },
    headerNode,
    gridNode
  );
}
