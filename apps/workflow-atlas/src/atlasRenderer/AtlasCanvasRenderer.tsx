import {
  useCallback,
  useEffect,
  useRef,
  useState,
  type PointerEvent,
  type ReactElement,
  type WheelEvent
} from "react";

import { readDesignTokenValue } from "@andromeda/shared/design/tokens";
import type {
  AtlasBlockKind,
  AtlasBounds,
  AtlasFindingSeverity,
  AtlasLayoutEdge,
  AtlasLayoutGroup,
  AtlasLayoutNode,
  AtlasNodeLayer,
  AtlasPoint,
  AtlasWorkflowVersionArtifact
} from "@andromeda/workflow-atlas";

import {
  panAtlasView,
  zoomAtlasViewAt,
  type AtlasViewState
} from "../atlasViewState";
import { hitTestAtlasLayout, screenToWorld, type AtlasBlockRef } from "./hitTest";

export interface AtlasCanvasRendererProps {
  readonly artifact: AtlasWorkflowVersionArtifact;
  readonly selectedBlock: AtlasBlockRef | null;
  readonly view: AtlasViewState;
  readonly onViewChange: (view: AtlasViewState | ((current: AtlasViewState) => AtlasViewState)) => void;
  readonly onSelectBlock: (block: AtlasBlockRef | null) => void;
  readonly onViewportSizeChange?: (size: CanvasSize) => void;
}

interface CanvasSize {
  readonly width: number;
  readonly height: number;
}

interface DragState {
  readonly pointerId: number;
  readonly pointerX: number;
  readonly pointerY: number;
  readonly origin: AtlasViewState;
  readonly moved: boolean;
}

const LAYER_TOKEN_PATHS: Record<AtlasNodeLayer, string> = {
  boundary: "workflowAtlas.layerBoundary",
  renderer: "workflowAtlas.layerRenderer",
  preload: "workflowAtlas.layerPreload",
  ipc: "workflowAtlas.layerIpc",
  domain: "workflowAtlas.layerDomain",
  storage: "workflowAtlas.layerDomain",
  worktree: "workflowAtlas.layerWorktree",
  runtime: "workflowAtlas.layerRuntime",
  event: "workflowAtlas.layerEvent",
  prompt: "workflowAtlas.layerPrompt",
  legacy: "workflowAtlas.layerLegacy",
  external: "workflowAtlas.layerRuntime",
  unknown: "appChrome.textSecondary"
};

export function AtlasCanvasRenderer({
  artifact,
  selectedBlock,
  view,
  onViewChange,
  onSelectBlock,
  onViewportSizeChange
}: AtlasCanvasRendererProps): ReactElement {
  const canvasRef = useRef<HTMLCanvasElement | null>(null);
  const stageRef = useRef<HTMLDivElement | null>(null);
  const drag = useRef<DragState | null>(null);
  const [size, setSize] = useState<CanvasSize>({ width: 0, height: 0 });

  useEffect(() => {
    const stage = stageRef.current;
    if (stage === null) {
      return;
    }

    const updateSize = (): void => {
      const nextSize = { width: stage.clientWidth, height: stage.clientHeight };
      setSize(nextSize);
      onViewportSizeChange?.(nextSize);
    };

    updateSize();
    const observer = new ResizeObserver(updateSize);
    observer.observe(stage);
    return () => observer.disconnect();
  }, [onViewportSizeChange]);

  useEffect(() => {
    const canvas = canvasRef.current;
    if (canvas === null || size.width <= 0 || size.height <= 0) {
      return;
    }

    const pixelRatio = window.devicePixelRatio || 1;
    canvas.width = Math.floor(size.width * pixelRatio);
    canvas.height = Math.floor(size.height * pixelRatio);
    canvas.style.width = `${size.width}px`;
    canvas.style.height = `${size.height}px`;

    const context = canvas.getContext("2d");
    if (context === null) {
      return;
    }

    drawAtlas(context, {
      artifact,
      selectedBlock,
      view,
      size,
      pixelRatio
    });
  }, [artifact, selectedBlock, size, view]);

  const onPointerDown = useCallback(
    (event: PointerEvent<HTMLCanvasElement>) => {
      event.currentTarget.setPointerCapture(event.pointerId);
      drag.current = {
        pointerId: event.pointerId,
        pointerX: event.clientX,
        pointerY: event.clientY,
        origin: view,
        moved: false
      };
    },
    [view]
  );

  const onPointerMove = useCallback(
    (event: PointerEvent<HTMLCanvasElement>) => {
      const activeDrag = drag.current;
      if (activeDrag === null || activeDrag.pointerId !== event.pointerId) {
        return;
      }

      const delta = {
        x: event.clientX - activeDrag.pointerX,
        y: event.clientY - activeDrag.pointerY
      };
      drag.current = {
        ...activeDrag,
        moved: activeDrag.moved || Math.hypot(delta.x, delta.y) > 3
      };
      onViewChange(panAtlasView(activeDrag.origin, delta));
    },
    [onViewChange]
  );

  const onPointerEnd = useCallback(
    (event: PointerEvent<HTMLCanvasElement>) => {
      const activeDrag = drag.current;
      if (activeDrag === null || activeDrag.pointerId !== event.pointerId) {
        return;
      }

      drag.current = null;
      if (activeDrag.moved) {
        return;
      }

      const rect = event.currentTarget.getBoundingClientRect();
      const worldPoint = screenToWorld(
        { x: event.clientX - rect.left, y: event.clientY - rect.top },
        view
      );
      onSelectBlock(hitTestAtlasLayout(artifact.layout, worldPoint, 12 / view.scale));
    },
    [artifact.layout, onSelectBlock, view]
  );

  const onWheel = useCallback(
    (event: WheelEvent<HTMLCanvasElement>) => {
      event.preventDefault();
      const rect = event.currentTarget.getBoundingClientRect();
      const focalPoint = { x: event.clientX - rect.left, y: event.clientY - rect.top };
      onViewChange((current) => zoomAtlasViewAt(current, event.deltaY < 0 ? 1.1 : 1 / 1.1, focalPoint));
    },
    [onViewChange]
  );

  return (
    <div ref={stageRef} className="atlasCanvasStage">
      <canvas
        ref={canvasRef}
        aria-label="Workflow atlas canvas"
        className="atlasCanvas"
        onPointerDown={onPointerDown}
        onPointerMove={onPointerMove}
        onPointerUp={onPointerEnd}
        onPointerCancel={onPointerEnd}
        onWheel={onWheel}
      />
    </div>
  );
}

function drawAtlas(
  context: CanvasRenderingContext2D,
  input: {
    readonly artifact: AtlasWorkflowVersionArtifact;
    readonly selectedBlock: AtlasBlockRef | null;
    readonly view: AtlasViewState;
    readonly size: CanvasSize;
    readonly pixelRatio: number;
  }
): void {
  context.setTransform(input.pixelRatio, 0, 0, input.pixelRatio, 0, 0);
  context.clearRect(0, 0, input.size.width, input.size.height);
  drawGrid(context, input.size, input.view);
  context.save();
  context.translate(input.view.x, input.view.y);
  context.scale(input.view.scale, input.view.scale);

  for (const group of input.artifact.layout.groups) {
    drawGroup(context, group, input.selectedBlock);
  }

  for (const edge of input.artifact.layout.edges) {
    drawEdge(context, edge, input.selectedBlock);
  }

  for (const node of input.artifact.layout.nodes) {
    drawNode(context, node, input.selectedBlock);
  }

  context.restore();
}

function drawGrid(
  context: CanvasRenderingContext2D,
  size: CanvasSize,
  view: AtlasViewState
): void {
  const spacing = 32 * view.scale;
  if (spacing < 10) {
    return;
  }

  context.save();
  context.strokeStyle = readDesignTokenValue("appChrome.hairline");
  context.lineWidth = 1;
  context.globalAlpha = 0.7;
  const offsetX = view.x % spacing;
  const offsetY = view.y % spacing;

  for (let x = offsetX; x < size.width; x += spacing) {
    context.beginPath();
    context.moveTo(x, 0);
    context.lineTo(x, size.height);
    context.stroke();
  }

  for (let y = offsetY; y < size.height; y += spacing) {
    context.beginPath();
    context.moveTo(0, y);
    context.lineTo(size.width, y);
    context.stroke();
  }

  context.restore();
}

function drawGroup(
  context: CanvasRenderingContext2D,
  group: AtlasLayoutGroup,
  selectedBlock: AtlasBlockRef | null
): void {
  const selected = selectedBlock?.kind === "subgraph" && selectedBlock.id === group.id;
  context.save();
  context.strokeStyle = readDesignTokenValue(selected ? "appChrome.focusRing" : "appChrome.panelBorder");
  context.fillStyle = readDesignTokenValue("appChrome.panelSurface");
  context.globalAlpha = selected ? 0.5 : 0.28;
  roundedRectPath(context, group.bounds, 8);
  context.fill();
  context.globalAlpha = 1;
  context.lineWidth = selected ? 3 : 1;
  context.stroke();
  context.fillStyle = readDesignTokenValue("appChrome.textSecondary");
  context.font = `${readDesignTokenValue("appTypography.labelSize")} ${readDesignTokenValue("appTypography.monoFamily")}`;
  context.fillText(group.label, group.bounds.x + 12, group.bounds.y + 20);
  context.restore();
}

function drawEdge(
  context: CanvasRenderingContext2D,
  edge: AtlasLayoutEdge,
  selectedBlock: AtlasBlockRef | null
): void {
  if (edge.points.length < 2) {
    return;
  }

  const selected = selectedBlock?.kind === "edge" && selectedBlock.id === edge.id;
  context.save();
  context.strokeStyle = resolveSeverityToken(edge.findingSeverity, selected);
  context.lineWidth = selected ? 4 : 2;
  context.beginPath();
  context.moveTo(edge.points[0]!.x, edge.points[0]!.y);
  for (const point of edge.points.slice(1)) {
    context.lineTo(point.x, point.y);
  }
  context.stroke();
  drawArrowHead(context, edge.points[edge.points.length - 2]!, edge.points[edge.points.length - 1]!);

  if (edge.label.length > 0) {
    const midpoint = edge.points[Math.floor(edge.points.length / 2)]!;
    context.fillStyle = readDesignTokenValue("appChrome.textSecondary");
    context.font = `${readDesignTokenValue("appTypography.labelSize")} ${readDesignTokenValue("appTypography.bodyFamily")}`;
    context.fillText(edge.label, midpoint.x + 8, midpoint.y - 8);
  }

  context.restore();
}

function drawNode(
  context: CanvasRenderingContext2D,
  node: AtlasLayoutNode,
  selectedBlock: AtlasBlockRef | null
): void {
  const selected = selectedBlock?.kind === "node" && selectedBlock.id === node.id;
  context.save();
  context.fillStyle = readDesignTokenValue("appChrome.controlSurface");
  context.strokeStyle = resolveSeverityToken(node.findingSeverity, selected);
  context.lineWidth = selected ? 3 : 1.5;
  roundedRectPath(context, node.bounds, 8);
  context.fill();
  context.stroke();

  context.fillStyle = readDesignTokenValue(LAYER_TOKEN_PATHS[node.layer]);
  context.fillRect(node.bounds.x, node.bounds.y, 6, node.bounds.height);
  context.fillStyle = readDesignTokenValue("appChrome.textSecondary");
  context.font = `${readDesignTokenValue("appTypography.labelSize")} ${readDesignTokenValue("appTypography.monoFamily")}`;
  context.fillText(`${node.id} / ${node.layer}`, node.bounds.x + 16, node.bounds.y + 22);
  context.fillStyle = readDesignTokenValue("appChrome.textPrimary");
  context.font = `${readDesignTokenValue("appTypography.bodySize")} ${readDesignTokenValue("appTypography.bodyFamily")}`;
  drawWrappedLabel(context, node.label, node.bounds);
  context.restore();
}

function drawWrappedLabel(
  context: CanvasRenderingContext2D,
  label: string,
  bounds: AtlasBounds
): void {
  const words = label.split(/\s+/);
  const lines: string[] = [];
  let currentLine = "";
  const maxWidth = bounds.width - 32;

  for (const word of words) {
    const candidate = currentLine.length === 0 ? word : `${currentLine} ${word}`;
    if (context.measureText(candidate).width <= maxWidth) {
      currentLine = candidate;
      continue;
    }
    if (currentLine.length > 0) {
      lines.push(currentLine);
    }
    currentLine = word;
  }

  if (currentLine.length > 0) {
    lines.push(currentLine);
  }

  for (const [index, line] of lines.slice(0, 2).entries()) {
    context.fillText(line, bounds.x + 16, bounds.y + 46 + index * 18);
  }
}

function drawArrowHead(
  context: CanvasRenderingContext2D,
  start: AtlasPoint,
  end: AtlasPoint
): void {
  const angle = Math.atan2(end.y - start.y, end.x - start.x);
  const size = 9;
  context.beginPath();
  context.moveTo(end.x, end.y);
  context.lineTo(end.x - size * Math.cos(angle - Math.PI / 6), end.y - size * Math.sin(angle - Math.PI / 6));
  context.lineTo(end.x - size * Math.cos(angle + Math.PI / 6), end.y - size * Math.sin(angle + Math.PI / 6));
  context.closePath();
  context.fillStyle = context.strokeStyle;
  context.fill();
}

function roundedRectPath(
  context: CanvasRenderingContext2D,
  bounds: AtlasBounds,
  radius: number
): void {
  const right = bounds.x + bounds.width;
  const bottom = bounds.y + bounds.height;
  context.beginPath();
  context.moveTo(bounds.x + radius, bounds.y);
  context.lineTo(right - radius, bounds.y);
  context.quadraticCurveTo(right, bounds.y, right, bounds.y + radius);
  context.lineTo(right, bottom - radius);
  context.quadraticCurveTo(right, bottom, right - radius, bottom);
  context.lineTo(bounds.x + radius, bottom);
  context.quadraticCurveTo(bounds.x, bottom, bounds.x, bottom - radius);
  context.lineTo(bounds.x, bounds.y + radius);
  context.quadraticCurveTo(bounds.x, bounds.y, bounds.x + radius, bounds.y);
}

function resolveSeverityToken(
  severity: AtlasFindingSeverity | undefined,
  selected: boolean
): string {
  if (selected) {
    return readDesignTokenValue("appChrome.focusRing");
  }
  if (severity === "error") {
    return readDesignTokenValue("workflowAtlas.findingError");
  }
  if (severity === "warning") {
    return readDesignTokenValue("workflowAtlas.findingWarning");
  }
  if (severity === "info") {
    return readDesignTokenValue("workflowAtlas.findingInfo");
  }
  return readDesignTokenValue("appChrome.panelBorder");
}
