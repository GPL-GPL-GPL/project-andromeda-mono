import {
  useEffect,
  useMemo,
  useRef,
  useState,
  type CSSProperties,
  type ReactElement
} from "react";

import {
  DefaultWorkflowAtlas3dScene,
  type WorkflowAtlas3dLayoutMode,
  type WorkflowAtlas3dNodePosition,
  type WorkflowAtlas3dScene,
  type WorkflowAtlas3dSceneInput,
  type WorkflowAtlas3dSelection
} from "@andromeda/renderer";
import { readDesignTokenValue } from "@andromeda/shared/design/tokens";
import type {
  AtlasAuditFinding,
  AtlasFindingSeverity,
  AtlasNodeLayer,
  WorkflowNodeMetadata
} from "@andromeda/workflow-atlas";

const LAYOUT_MODES: readonly {
  readonly mode: WorkflowAtlas3dLayoutMode;
  readonly label: string;
}[] = [
  { mode: "spine-ribs", label: "Pipeline" },
  { mode: "layered-wall", label: "Layer wall" },
  { mode: "free-cloud", label: "Orbit cloud" }
];

const DEFAULT_SCENE_FACTORY = (): WorkflowAtlas3dScene => new DefaultWorkflowAtlas3dScene();

export interface WorkflowAtlas3DViewportProps {
  readonly input: WorkflowAtlas3dSceneInput;
  readonly layoutMode: WorkflowAtlas3dLayoutMode;
  readonly positionOverrides: readonly WorkflowAtlas3dNodePosition[];
  readonly resetKey: number;
  readonly focusNodeId: string | null;
  readonly focusKey: number;
  readonly onSelectionChange: (selection: WorkflowAtlas3dSelection | null) => void;
  readonly onPositionsChanged: (positions: readonly WorkflowAtlas3dNodePosition[]) => void;
  readonly sceneFactory?: () => WorkflowAtlas3dScene;
}

export function WorkflowAtlas3DViewport(props: WorkflowAtlas3DViewportProps): ReactElement {
  const canvasRef = useRef<HTMLCanvasElement | null>(null);
  const overlayRef = useRef<HTMLDivElement | null>(null);
  const sceneRef = useRef<WorkflowAtlas3dScene | null>(null);
  const [errorMessage, setErrorMessage] = useState<string | null>(null);
  const sceneFactory = props.sceneFactory ?? DEFAULT_SCENE_FACTORY;

  useEffect(() => {
    const canvas = canvasRef.current;
    const overlayRoot = overlayRef.current;
    if (canvas === null || overlayRoot === null) {
      return;
    }

    let active = true;
    const scene = sceneFactory();
    sceneRef.current = scene;
    setErrorMessage(null);

    void scene
      .mount({
        canvas,
        overlayRoot,
        onSelect: props.onSelectionChange,
        onPositionsChanged: props.onPositionsChanged
      })
      .then(() => {
        if (!active) {
          return;
        }
        scene.setInput(props.input);
        scene.setLayoutMode(props.layoutMode);
        scene.setNodePositions(props.positionOverrides);
        scene.resetCamera();
      })
      .catch((error: unknown) => {
        const message = error instanceof Error ? error.message : String(error);
        if (active) {
          setErrorMessage(`Workflow Atlas 3D failed to mount: ${message}`);
        }
      });

    return () => {
      active = false;
      sceneRef.current = null;
      void scene.unmount().catch(() => {
        // Teardown errors are non-fatal; the next mount owns a clean scene.
      });
    };
  }, [sceneFactory]);

  useEffect(() => {
    sceneRef.current?.setInput(props.input);
  }, [props.input]);

  useEffect(() => {
    sceneRef.current?.setLayoutMode(props.layoutMode);
  }, [props.layoutMode]);

  useEffect(() => {
    sceneRef.current?.setNodePositions(props.positionOverrides);
  }, [props.positionOverrides]);

  useEffect(() => {
    sceneRef.current?.setNodePositions([]);
    sceneRef.current?.resetCamera();
  }, [props.resetKey]);

  useEffect(() => {
    if (props.focusNodeId !== null) {
      sceneRef.current?.focusNode(props.focusNodeId);
    }
  }, [props.focusKey, props.focusNodeId]);

  return (
    <div
      data-component="andromeda-workflow-atlas-3d-viewport"
      style={buildViewportShellStyle()}
    >
      <canvas
        ref={canvasRef}
        data-component="andromeda-workflow-atlas-3d-canvas"
        role="img"
        aria-label="3D Workflow Atlas"
        style={buildCanvasStyle()}
      />
      <div
        ref={overlayRef}
        data-component="andromeda-workflow-atlas-3d-labels"
        aria-hidden="true"
        style={buildOverlayStyle()}
      />
      <div data-component="andromeda-workflow-atlas-3d-caption" style={buildViewportCaptionStyle()}>
        <span>{props.input.workflowId}</span>
        <span>{props.input.versionId}</span>
        <span>{props.input.graph.nodes.length} cards</span>
      </div>
      {errorMessage !== null ? (
        <div role="alert" style={buildViewportErrorStyle()}>
          {errorMessage}
        </div>
      ) : null}
    </div>
  );
}

export interface WorkflowAtlas3DControlsProps {
  readonly input: WorkflowAtlas3dSceneInput;
  readonly layoutMode: WorkflowAtlas3dLayoutMode;
  readonly selection: WorkflowAtlas3dSelection | null;
  readonly positionCount: number;
  readonly onLayoutModeChange: (mode: WorkflowAtlas3dLayoutMode) => void;
  readonly onResetPositions: () => void;
  readonly onFocusSelection: () => void;
  readonly onClose: () => void;
}

export function WorkflowAtlas3DControls(props: WorkflowAtlas3DControlsProps): ReactElement {
  const selectedNode = useMemo(
    () =>
      props.selection === null
        ? null
        : props.input.graph.nodes.find((node) => node.id === props.selection?.id) ?? null,
    [props.input.graph.nodes, props.selection]
  );
  const selectedMetadata =
    selectedNode === null ? undefined : props.input.metadata.nodes[selectedNode.id];
  const selectedFindings = selectedNode === null
    ? []
    : props.input.findings.filter((finding) => finding.nodeId === selectedNode.id);
  const layerEntries = buildLayerEntries(props.input);

  return (
    <div data-component="andromeda-workflow-atlas-3d-controls" style={buildControlsShellStyle()}>
      <section style={buildControlSectionStyle()}>
        <div style={buildPanelHeaderStyle()}>
          <div>
            <h2 style={buildPanelTitleStyle()}>Workflow Atlas 3D</h2>
            <p style={buildPanelMetaStyle()}>
              {props.input.workflowId} / {props.input.versionId}
            </p>
          </div>
          <button
            type="button"
            data-action="workflow-atlas-return-runs"
            style={buildMiniButtonStyle(true)}
            onClick={props.onClose}
          >
            Runs
          </button>
        </div>
        <dl style={buildStatsGridStyle()}>
          <AtlasStat label="nodes" value={props.input.graph.nodes.length} />
          <AtlasStat label="edges" value={props.input.graph.edges.length} />
          <AtlasStat label="findings" value={props.input.findings.length} />
          <AtlasStat label="moved" value={props.positionCount} />
        </dl>
      </section>

      <section style={buildControlSectionStyle()}>
        <h3 style={buildSectionTitleStyle()}>Layout</h3>
        <div style={buildButtonGridStyle()}>
          {LAYOUT_MODES.map((option) => (
            <button
              key={option.mode}
              type="button"
              data-action="workflow-atlas-layout"
              data-layout-mode={option.mode}
              aria-pressed={props.layoutMode === option.mode}
              style={buildModeButtonStyle(props.layoutMode === option.mode)}
              onClick={() => {
                props.onLayoutModeChange(option.mode);
              }}
            >
              {option.label}
            </button>
          ))}
        </div>
        <div style={buildButtonGridStyle()}>
          <button
            type="button"
            data-action="workflow-atlas-reset-positions"
            style={buildMiniButtonStyle(true)}
            onClick={props.onResetPositions}
          >
            Reset
          </button>
          <button
            type="button"
            data-action="workflow-atlas-focus-selection"
            disabled={selectedNode === null}
            style={buildMiniButtonStyle(selectedNode !== null)}
            onClick={props.onFocusSelection}
          >
            Focus
          </button>
        </div>
      </section>

      <section style={buildControlSectionStyle()}>
        <h3 style={buildSectionTitleStyle()}>Layers</h3>
        <div style={buildLegendGridStyle()}>
          {layerEntries.map((entry) => (
            <span key={entry.layer} style={buildLegendItemStyle()}>
              <span style={buildLegendSwatchStyle(entry.layer)} />
              {entry.layer} ({entry.count})
            </span>
          ))}
        </div>
      </section>

      <section style={buildControlSectionStyle()}>
        <h3 style={buildSectionTitleStyle()}>Selected Card</h3>
        {selectedNode === null ? (
          <p style={buildEmptySelectionStyle()}>No card selected.</p>
        ) : (
          <SelectedCardDetails
            nodeId={selectedNode.id}
            label={selectedNode.label}
            line={selectedNode.line}
            metadata={selectedMetadata}
            findings={selectedFindings}
          />
        )}
      </section>
    </div>
  );
}

function SelectedCardDetails(props: {
  readonly nodeId: string;
  readonly label: string;
  readonly line: number;
  readonly metadata: WorkflowNodeMetadata | undefined;
  readonly findings: readonly AtlasAuditFinding[];
}): ReactElement {
  const metadata = props.metadata;
  return (
    <div data-component="andromeda-workflow-atlas-selected-card" style={buildDetailStackStyle()}>
      <div>
        <div style={buildSelectedIdStyle()}>{props.nodeId}</div>
        <div style={buildSelectedTitleStyle()}>{props.label}</div>
        <div style={buildPanelMetaStyle()}>Mermaid line {props.line}</div>
      </div>
      <DetailRow label="layer" value={metadata?.layer ?? "unknown"} />
      <DetailRow label="role" value={metadata?.atlasRole ?? "task"} />
      <DetailRow label="status" value={metadata?.notes ?? "not declared"} />
      <DetailRow label="live" value={metadata?.liveWired === true ? "yes" : "not declared"} />
      <DetailList label="sources" values={metadata?.sourceRefs ?? []} />
      <DetailList label="prompts" values={metadata?.promptRefs ?? []} />
      <DetailList label="side effects" values={metadata?.sideEffects ?? []} />
      {props.findings.length > 0 ? (
        <div style={buildFindingStackStyle()}>
          {props.findings.map((finding) => (
            <div key={finding.id} style={buildFindingStyle(finding.severity)}>
              <strong>{finding.severity}</strong>
              <span>{finding.message}</span>
            </div>
          ))}
        </div>
      ) : (
        <p style={buildEmptySelectionStyle()}>No findings for this card.</p>
      )}
    </div>
  );
}

function DetailRow(props: { readonly label: string; readonly value: string }): ReactElement {
  return (
    <div style={buildDetailRowStyle()}>
      <span>{props.label}</span>
      <strong>{props.value}</strong>
    </div>
  );
}

function AtlasStat(props: { readonly label: string; readonly value: number }): ReactElement {
  return (
    <div style={buildStatCellStyle()}>
      <dt style={buildStatLabelStyle()}>{props.label}</dt>
      <dd style={buildStatValueStyle()}>{props.value}</dd>
    </div>
  );
}

function DetailList(props: {
  readonly label: string;
  readonly values: readonly string[];
}): ReactElement {
  return (
    <div style={buildDetailListStyle()}>
      <span>{props.label}</span>
      {props.values.length === 0 ? (
        <em>none</em>
      ) : (
        props.values.map((value) => <code key={value}>{value}</code>)
      )}
    </div>
  );
}

function buildLayerEntries(input: WorkflowAtlas3dSceneInput): readonly {
  readonly layer: AtlasNodeLayer;
  readonly count: number;
}[] {
  const counts = new Map<AtlasNodeLayer, number>();
  for (const node of input.graph.nodes) {
    const layer = input.metadata.nodes[node.id]?.layer ?? "unknown";
    counts.set(layer, (counts.get(layer) ?? 0) + 1);
  }
  return [...counts.entries()]
    .sort(([left], [right]) => left.localeCompare(right))
    .map(([layer, count]) => ({ layer, count }));
}

function readLayerToken(layer: AtlasNodeLayer): string {
  const tokenPath = {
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
  } satisfies Record<AtlasNodeLayer, string>;
  return readDesignTokenValue(tokenPath[layer]);
}

function readSeverityToken(severity: AtlasFindingSeverity): string {
  const tokenPath = {
    error: "workflowAtlas.findingError",
    warning: "workflowAtlas.findingWarning",
    info: "workflowAtlas.findingInfo"
  } satisfies Record<AtlasFindingSeverity, string>;
  return readDesignTokenValue(tokenPath[severity]);
}

function buildViewportShellStyle(): CSSProperties {
  return {
    position: "absolute",
    inset: 0,
    overflow: "hidden",
    backgroundColor: readDesignTokenValue("appChrome.shellSurface")
  };
}

function buildCanvasStyle(): CSSProperties {
  return {
    position: "absolute",
    inset: 0,
    width: "100%",
    height: "100%",
    display: "block"
  };
}

function buildOverlayStyle(): CSSProperties {
  return {
    position: "absolute",
    inset: 0,
    pointerEvents: "none",
    overflow: "hidden"
  };
}

function buildViewportCaptionStyle(): CSSProperties {
  return {
    position: "absolute",
    left: "16px",
    bottom: "14px",
    display: "flex",
    gap: "8px",
    alignItems: "center",
    color: readDesignTokenValue("appChrome.textSecondary"),
    fontFamily: readDesignTokenValue("appTypography.monoFamily"),
    fontSize: "0.7rem",
    letterSpacing: "0.06em",
    textTransform: "uppercase",
    pointerEvents: "none"
  };
}

function buildViewportErrorStyle(): CSSProperties {
  return {
    position: "absolute",
    left: "16px",
    right: "16px",
    top: "16px",
    padding: "12px",
    border: `1px solid ${readDesignTokenValue("workflowAtlas.findingError")}`,
    borderRadius: "8px",
    backgroundColor: readDesignTokenValue("appChrome.panelSurface"),
    color: readDesignTokenValue("appChrome.textPrimary"),
    fontSize: "0.82rem"
  };
}

function buildControlsShellStyle(): CSSProperties {
  return {
    display: "grid",
    gap: "12px",
    minWidth: 0
  };
}

function buildControlSectionStyle(): CSSProperties {
  return {
    display: "grid",
    gap: "10px",
    padding: "12px",
    border: `1px solid ${readDesignTokenValue("appChrome.panelBorder")}`,
    borderRadius: "8px",
    backgroundColor: readDesignTokenValue("appChrome.panelSurface")
  };
}

function buildPanelHeaderStyle(): CSSProperties {
  return {
    display: "flex",
    alignItems: "flex-start",
    justifyContent: "space-between",
    gap: "10px"
  };
}

function buildPanelTitleStyle(): CSSProperties {
  return {
    margin: 0,
    color: readDesignTokenValue("appChrome.textPrimary"),
    fontSize: "0.95rem",
    fontWeight: 650,
    letterSpacing: "0.02em"
  };
}

function buildPanelMetaStyle(): CSSProperties {
  return {
    margin: 0,
    color: readDesignTokenValue("appChrome.textSecondary"),
    fontFamily: readDesignTokenValue("appTypography.monoFamily"),
    fontSize: "0.68rem",
    overflowWrap: "anywhere"
  };
}

function buildStatsGridStyle(): CSSProperties {
  return {
    display: "grid",
    gridTemplateColumns: "repeat(4, minmax(0, 1fr))",
    gap: "8px",
    margin: 0
  };
}

function buildStatCellStyle(): CSSProperties {
  return {
    display: "grid",
    gap: "2px",
    minWidth: 0
  };
}

function buildStatLabelStyle(): CSSProperties {
  return {
    color: readDesignTokenValue("appChrome.textSecondary"),
    fontFamily: readDesignTokenValue("appTypography.monoFamily"),
    fontSize: "0.62rem",
    textTransform: "uppercase"
  };
}

function buildStatValueStyle(): CSSProperties {
  return {
    margin: 0,
    color: readDesignTokenValue("appChrome.textPrimary"),
    fontSize: "0.86rem",
    fontWeight: 700
  };
}

function buildSectionTitleStyle(): CSSProperties {
  return {
    margin: 0,
    color: readDesignTokenValue("appChrome.textPrimary"),
    fontSize: "0.78rem",
    fontWeight: 650,
    letterSpacing: "0.06em",
    textTransform: "uppercase"
  };
}

function buildButtonGridStyle(): CSSProperties {
  return {
    display: "grid",
    gridTemplateColumns: "repeat(auto-fit, minmax(92px, 1fr))",
    gap: "8px"
  };
}

function buildModeButtonStyle(active: boolean): CSSProperties {
  return {
    minHeight: "34px",
    border: `1px solid ${
      active
        ? readDesignTokenValue("appChrome.focusRing")
        : readDesignTokenValue("appChrome.panelBorder")
    }`,
    borderRadius: "8px",
    backgroundColor: active
      ? readDesignTokenValue("appChrome.controlSurfaceHover")
      : readDesignTokenValue("appChrome.controlSurface"),
    color: readDesignTokenValue("appChrome.textPrimary"),
    fontSize: "0.72rem",
    fontWeight: active ? 700 : 600,
    cursor: "pointer"
  };
}

function buildMiniButtonStyle(enabled: boolean): CSSProperties {
  return {
    minHeight: "30px",
    paddingLeft: "10px",
    paddingRight: "10px",
    border: `1px solid ${readDesignTokenValue("appChrome.panelBorder")}`,
    borderRadius: "8px",
    backgroundColor: readDesignTokenValue("appChrome.controlSurface"),
    color: enabled
      ? readDesignTokenValue("appChrome.textPrimary")
      : readDesignTokenValue("appChrome.textSecondary"),
    fontSize: "0.72rem",
    fontWeight: 650,
    cursor: enabled ? "pointer" : "default"
  };
}

function buildLegendGridStyle(): CSSProperties {
  return {
    display: "flex",
    flexWrap: "wrap",
    gap: "8px"
  };
}

function buildLegendItemStyle(): CSSProperties {
  return {
    display: "inline-flex",
    alignItems: "center",
    gap: "6px",
    color: readDesignTokenValue("appChrome.textSecondary"),
    fontSize: "0.72rem"
  };
}

function buildLegendSwatchStyle(layer: AtlasNodeLayer): CSSProperties {
  return {
    width: "9px",
    height: "9px",
    borderRadius: "50%",
    backgroundColor: readLayerToken(layer),
    boxShadow: `0 0 8px ${readLayerToken(layer)}`
  };
}

function buildEmptySelectionStyle(): CSSProperties {
  return {
    margin: 0,
    color: readDesignTokenValue("appChrome.textSecondary"),
    fontSize: "0.76rem"
  };
}

function buildDetailStackStyle(): CSSProperties {
  return {
    display: "grid",
    gap: "9px",
    minWidth: 0
  };
}

function buildSelectedIdStyle(): CSSProperties {
  return {
    color: readDesignTokenValue("appChrome.textSecondary"),
    fontFamily: readDesignTokenValue("appTypography.monoFamily"),
    fontSize: "0.7rem"
  };
}

function buildSelectedTitleStyle(): CSSProperties {
  return {
    color: readDesignTokenValue("appChrome.textPrimary"),
    fontSize: "0.88rem",
    fontWeight: 650,
    overflowWrap: "anywhere"
  };
}

function buildDetailRowStyle(): CSSProperties {
  return {
    display: "flex",
    justifyContent: "space-between",
    gap: "10px",
    color: readDesignTokenValue("appChrome.textSecondary"),
    fontSize: "0.72rem"
  };
}

function buildDetailListStyle(): CSSProperties {
  return {
    display: "grid",
    gap: "5px",
    color: readDesignTokenValue("appChrome.textSecondary"),
    fontSize: "0.72rem",
    minWidth: 0
  };
}

function buildFindingStackStyle(): CSSProperties {
  return {
    display: "grid",
    gap: "7px"
  };
}

function buildFindingStyle(severity: AtlasFindingSeverity): CSSProperties {
  return {
    display: "grid",
    gap: "3px",
    padding: "8px",
    border: `1px solid ${readSeverityToken(severity)}`,
    borderRadius: "8px",
    color: readDesignTokenValue("appChrome.textPrimary"),
    backgroundColor: readDesignTokenValue("appChrome.controlSurface"),
    fontSize: "0.72rem"
  };
}
