import { createElement, type ReactElement } from "react";

import { readDesignTokenValue } from "@andromeda/shared/design/tokens";
import type { WorkerProvider } from "@andromeda/shared/domain/types";

export interface ModelMixSlice {
  readonly model: string;
  readonly provider: WorkerProvider;
  readonly tokens: number;
  readonly costUsd: number;
}

export interface ModelMixChartProps {
  readonly slices: readonly ModelMixSlice[];
  readonly width?: number;
  readonly height?: number;
}

const defaultWidth = 360;
const defaultHeight = 160;
const horizontalPadding = 12;
const verticalPadding = 18;
const rowGap = 4;

/**
 * Maps a `WorkerProvider` to the runtime-identity token used to color a model
 * row. `local` falls back to `apiWorker` because no `localWorker` token exists.
 */
const providerTokenPaths: Readonly<Record<WorkerProvider, string>> = {
  openai: "runtimeIdentity.codexWorker",
  anthropic: "runtimeIdentity.claudeWorker",
  local: "runtimeIdentity.apiWorker"
};

export interface ModelMixChart {
  render(props: ModelMixChartProps): ReactElement;
}

export class DefaultModelMixChart implements ModelMixChart {
  public render(props: ModelMixChartProps): ReactElement {
    return ModelMixChartComponent(props);
  }
}

/**
 * Returns the input slices ordered by token total (descending) so the chart
 * renders the heaviest model first. Stable for ties (preserves input order).
 */
export function orderSlicesByTokenTotal(
  slices: readonly ModelMixSlice[]
): readonly ModelMixSlice[] {
  const indexed: { readonly slice: ModelMixSlice; readonly originalIndex: number }[] = [];
  for (let index = 0; index < slices.length; index += 1) {
    const slice = slices[index];
    if (slice === undefined) {
      continue;
    }
    indexed.push({ slice, originalIndex: index });
  }
  indexed.sort((a, b) => {
    if (b.slice.tokens !== a.slice.tokens) {
      return b.slice.tokens - a.slice.tokens;
    }
    return a.originalIndex - b.originalIndex;
  });
  return indexed.map((entry) => entry.slice);
}

export function ModelMixChartComponent(props: ModelMixChartProps): ReactElement {
  const width = props.width ?? defaultWidth;
  const height = props.height ?? defaultHeight;
  const surfaceColor = readDesignTokenValue("appChrome.shellSurface");
  const borderColor = readDesignTokenValue("appChrome.panelBorder");
  const labelColor = readDesignTokenValue("appChrome.textSecondary");
  const valueColor = readDesignTokenValue("appChrome.textPrimary");

  const ordered = orderSlicesByTokenTotal(props.slices);
  const sliceCount = ordered.length;
  const innerWidth = Math.max(1, width - horizontalPadding * 2);
  const innerHeight = Math.max(1, height - verticalPadding * 2);

  let totalTokens = 0;
  for (const slice of ordered) {
    totalTokens += slice.tokens;
  }
  const tokenSpan = Math.max(totalTokens, 1);

  const rowHeight =
    sliceCount === 0
      ? 0
      : Math.max(8, (innerHeight - rowGap * Math.max(0, sliceCount - 1)) / sliceCount);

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

  for (let index = 0; index < sliceCount; index += 1) {
    const slice = ordered[index];
    if (slice === undefined) {
      continue;
    }
    const ratio = slice.tokens / tokenSpan;
    const barWidth = innerWidth * ratio;
    const x = horizontalPadding;
    const y = verticalPadding + index * (rowHeight + rowGap);
    const fillColor = readDesignTokenValue(providerTokenPaths[slice.provider]);

    children.push(
      createElement("rect", {
        key: `row-${slice.model}-${index}`,
        x,
        y,
        width: barWidth,
        height: rowHeight,
        fill: fillColor,
        "data-model": slice.model,
        "data-provider": slice.provider
      })
    );

    children.push(
      createElement(
        "text",
        {
          key: `label-${slice.model}-${index}`,
          x: x + 4,
          y: y + rowHeight / 2 + 3,
          fontSize: 9,
          fill: labelColor
        },
        slice.model
      )
    );

    children.push(
      createElement(
        "text",
        {
          key: `tokens-${slice.model}-${index}`,
          x: width - horizontalPadding - 4,
          y: y + rowHeight / 2 + 3,
          fontSize: 9,
          textAnchor: "end",
          fill: valueColor
        },
        `${slice.tokens.toLocaleString()} tok`
      )
    );
  }

  return createElement(
    "svg",
    {
      role: "img",
      "aria-label": "Token mix by model",
      width,
      height,
      viewBox: `0 0 ${width} ${height}`,
      style: { display: "block" }
    },
    children
  );
}
