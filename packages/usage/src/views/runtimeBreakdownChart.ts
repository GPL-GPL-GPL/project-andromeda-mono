import { createElement, type ReactElement } from "react";

import { readDesignTokenValue } from "@andromeda/shared/design/tokens";
import type { WorkerRuntime } from "@andromeda/shared/domain/types";

export interface RuntimeBreakdownSlice {
  readonly runtime: WorkerRuntime;
  readonly costUsd: number;
  readonly tokens: number;
}

export interface RuntimeBreakdownChartProps {
  readonly slices: readonly RuntimeBreakdownSlice[];
  readonly width?: number;
  readonly height?: number;
}

const defaultWidth = 360;
const defaultHeight = 160;
const barGap = 6;
const horizontalPadding = 12;
const verticalPadding = 18;

/**
 * Maps a `WorkerRuntime` to the corresponding `runtimeIdentity.*` design-token
 * path. The two API runtimes share the `apiWorker` token because the existing
 * token tree groups them under a single API identity color; this is the
 * intended visual mapping.
 */
export const runtimeIdentityTokenPaths: Readonly<Record<WorkerRuntime, string>> = {
  "andromeda-agent": "runtimeIdentity.claudeWorker",
  "claude-code-cli": "runtimeIdentity.claudeWorker",
  "codex-cli": "runtimeIdentity.codexWorker",
  "openai-api": "runtimeIdentity.apiWorker",
  "anthropic-api": "runtimeIdentity.apiWorker"
};

export interface RuntimeBreakdownChart {
  render(props: RuntimeBreakdownChartProps): ReactElement;
}

export class DefaultRuntimeBreakdownChart implements RuntimeBreakdownChart {
  public render(props: RuntimeBreakdownChartProps): ReactElement {
    return RuntimeBreakdownChartComponent(props);
  }
}

export function RuntimeBreakdownChartComponent(
  props: RuntimeBreakdownChartProps
): ReactElement {
  const width = props.width ?? defaultWidth;
  const height = props.height ?? defaultHeight;
  const surfaceColor = readDesignTokenValue("appChrome.shellSurface");
  const borderColor = readDesignTokenValue("appChrome.panelBorder");
  const labelColor = readDesignTokenValue("appChrome.textSecondary");

  const slices = props.slices;
  const innerWidth = Math.max(1, width - horizontalPadding * 2);
  const innerHeight = Math.max(1, height - verticalPadding * 2);

  let maxCost = 0;
  for (const slice of slices) {
    if (slice.costUsd > maxCost) {
      maxCost = slice.costUsd;
    }
  }
  const costSpan = Math.max(maxCost, 0.0001);
  const sliceCount = slices.length;
  const barWidth =
    sliceCount === 0
      ? 0
      : Math.max(1, (innerWidth - barGap * Math.max(0, sliceCount - 1)) / sliceCount);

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
    const slice = slices[index];
    if (slice === undefined) {
      continue;
    }
    const ratio = Math.min(1, slice.costUsd / costSpan);
    const barHeight = innerHeight * ratio;
    const x = horizontalPadding + index * (barWidth + barGap);
    const y = verticalPadding + (innerHeight - barHeight);
    const fillColor = readDesignTokenValue(runtimeIdentityTokenPaths[slice.runtime]);

    children.push(
      createElement("rect", {
        key: `bar-${slice.runtime}-${index}`,
        x,
        y,
        width: barWidth,
        height: barHeight,
        fill: fillColor,
        "data-runtime": slice.runtime
      })
    );

    children.push(
      createElement(
        "text",
        {
          key: `label-${slice.runtime}-${index}`,
          x: x + barWidth / 2,
          y: height - 4,
          textAnchor: "middle",
          fontSize: 9,
          fill: labelColor
        },
        slice.runtime
      )
    );
  }

  return createElement(
    "svg",
    {
      role: "img",
      "aria-label": "Cost by runtime",
      width,
      height,
      viewBox: `0 0 ${width} ${height}`,
      style: { display: "block" }
    },
    children
  );
}
