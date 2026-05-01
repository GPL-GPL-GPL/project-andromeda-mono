import {
  useEffect,
  useMemo,
  useRef,
  useState,
  type CSSProperties,
  type ReactElement
} from "react";

import {
  DefaultGalaxyScene,
  executionRunNodeMissionId,
  isActiveExecutionNodeStatus,
  isActiveExecutionRunStatus,
  type ActiveMissionDescriptor,
  type GalaxyScene
} from "@andromeda/renderer";
import { readDesignTokenValue } from "@andromeda/shared/design/tokens";
import type {
  ProjectActivitySummary,
  ProjectExecutionActivity,
  ProjectStar
} from "@andromeda/shared/domain/types";

export type ProjectViewLayoutMode = "full" | "embedded";

export interface ProjectViewHostProps {
  readonly projectId: string;
  readonly projectStars: readonly ProjectStar[];
  readonly layoutMode?: ProjectViewLayoutMode;
  readonly refreshIntervalMs?: number;
  readonly sceneFactory?: () => GalaxyScene;
  readonly onBack: () => void;
}

export interface ProjectPlanetViewportProps {
  readonly projectId: string;
  readonly projectStar: ProjectStar | null;
  readonly activity: ProjectExecutionActivity | null;
  readonly sceneFactory?: () => GalaxyScene;
}

const DEFAULT_REFRESH_INTERVAL_MS = 4_000;
const MONO_FONT_STACK = '"JetBrains Mono", ui-monospace, "SF Mono", Menlo, Consolas, monospace';

export function ProjectViewHost(props: ProjectViewHostProps): ReactElement {
  const layoutMode = props.layoutMode ?? "full";
  const projectStar = useMemo(
    () => props.projectStars.find((entry) => entry.catalogEntry.id === props.projectId) ?? null,
    [props.projectId, props.projectStars]
  );
  const project = projectStar?.catalogEntry ?? null;
  const [activity, setActivity] = useState<ProjectExecutionActivity | null>(null);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    let active = true;
    const refresh = async (): Promise<void> => {
      const response = await window.andromeda.executionActivity.getProjectActivity({
        projectId: props.projectId
      });
      if (!active) return;
      if (!response.ok) {
        setError(response.error);
        return;
      }
      setActivity(response.data.activity);
      setError(null);
    };
    void refresh();
    const handle = window.setInterval(
      () => {
        void refresh();
      },
      props.refreshIntervalMs ?? DEFAULT_REFRESH_INTERVAL_MS
    );
    return () => {
      active = false;
      window.clearInterval(handle);
    };
  }, [props.projectId, props.refreshIntervalMs]);

  const summary = activity?.summary ?? emptySummary(props.projectId);
  const projectName = project?.name ?? props.projectId;

  return (
    <section
      data-component="andromeda-project-view-host"
      data-layout-mode={layoutMode}
      aria-label={`Project observatory for ${projectName}`}
      style={buildHostStyle(layoutMode)}
    >
      <header style={HEADER_STYLE}>
        <div style={TITLE_GROUP_STYLE}>
          <button type="button" onClick={props.onBack} style={BACK_BUTTON_STYLE}>
            Back to galaxy
          </button>
          <h2 style={TITLE_STYLE}>{projectName}</h2>
          <span style={SUBTITLE_STYLE}>
            {project?.absolutePath ?? "project activity projection"}
          </span>
        </div>
        <div style={SUMMARY_STRIP_STYLE}>
          <Metric label="active nodes" value={summary.activeNodeCount} />
          <Metric label="runs" value={`${summary.activeRunCount}/${summary.totalRunCount}`} />
          <Metric label="signal" value={summary.signal} />
        </div>
      </header>

      {error !== null ? (
        <div role="alert" style={ERROR_STYLE}>
          {error}
        </div>
      ) : null}

      <div style={BODY_GRID_STYLE}>
        <ProjectPlanetViewport
          projectId={props.projectId}
          projectStar={projectStar}
          activity={activity}
          {...(props.sceneFactory !== undefined ? { sceneFactory: props.sceneFactory } : {})}
        />

        <div style={DETAIL_STACK_STYLE}>
          <section style={SECTION_STYLE}>
            <h3 style={SECTION_TITLE_STYLE}>Execution</h3>
            <div style={METRIC_GRID_STYLE}>
              <Metric label="blocked" value={summary.blockedNodeCount} />
              <Metric label="awaiting" value={summary.awaitingNodeCount} />
              <Metric label="reviewing" value={summary.reviewingNodeCount} />
              <Metric label="terminal" value={summary.terminalNodeCount} />
            </div>
          </section>

          <section style={SECTION_STYLE}>
            <h3 style={SECTION_TITLE_STYLE}>Models</h3>
            {summary.modelBreakdown.length === 0 ? (
              <p style={EMPTY_STYLE}>No model activity for this project yet.</p>
            ) : (
              <ul style={LIST_STYLE}>
                {summary.modelBreakdown.map((model) => (
                  <li key={`${model.provider}:${model.modelId}`} style={MODEL_ROW_STYLE}>
                    <span style={MODEL_NAME_STYLE}>{model.displayName}</span>
                    <span style={MODEL_META_STYLE}>
                      {model.provider} / {model.activeNodeCount} active / {model.totalNodeCount} total
                    </span>
                  </li>
                ))}
              </ul>
            )}
          </section>

          <section style={SECTION_STYLE}>
            <h3 style={SECTION_TITLE_STYLE}>Runs</h3>
            {activity === null || activity.runs.length === 0 ? (
              <p style={EMPTY_STYLE}>No execution runs are attached to this project.</p>
            ) : (
              <ul style={LIST_STYLE}>
                {activity.runs.slice(0, 8).map((entry) => (
                  <li key={entry.run.id} style={RUN_ROW_STYLE}>
                    <span style={RUN_TITLE_STYLE}>{entry.run.title}</span>
                    <span style={MODEL_META_STYLE}>
                      {entry.run.status} / {entry.nodes.length} node{entry.nodes.length === 1 ? "" : "s"}
                    </span>
                  </li>
                ))}
              </ul>
            )}
          </section>
        </div>
      </div>
    </section>
  );
}

export function ProjectPlanetViewport(props: ProjectPlanetViewportProps): ReactElement {
  const canvasRef = useRef<HTMLCanvasElement | null>(null);
  const sceneRef = useRef<GalaxyScene | null>(null);
  const sceneFactory = useMemo(
    () => props.sceneFactory ?? (() => new DefaultGalaxyScene()),
    [props.sceneFactory]
  );
  const [mounted, setMounted] = useState<boolean>(false);
  const [mountError, setMountError] = useState<string | null>(null);
  const canvasId = `andromeda-project-planet-${props.projectId}`;

  useEffect(() => {
    const canvas = canvasRef.current;
    if (canvas === null) {
      return;
    }
    let cancelled = false;
    const scene = sceneFactory();
    sceneRef.current = scene;
    setMounted(false);
    setMountError(null);
    void scene
      .mount({ canvas, canvasId })
      .then(() => {
        if (cancelled) {
          void scene.unmount();
          return;
        }
        setMounted(true);
      })
      .catch((error: unknown) => {
        if (!cancelled) {
          setMountError(error instanceof Error ? error.message : String(error));
        }
      });

    return () => {
      cancelled = true;
      setMounted(false);
      sceneRef.current = null;
      void scene.unmount();
    };
  }, [canvasId, sceneFactory]);

  useEffect(() => {
    const scene = sceneRef.current;
    if (scene === null || !mounted) {
      return;
    }
    const scopedStar =
      props.projectStar === null ? null : buildProjectViewportStar(props.projectStar);
    scene.setStars(scopedStar === null ? [] : [scopedStar]);
    scene.setSelectedStarId(scopedStar === null ? null : props.projectId);
    scene.setActiveMissions(
      buildProjectActiveMissionDescriptors(props.activity, props.projectId)
    );
    if (scopedStar !== null) {
      scene.focusOnStar(props.projectId);
    }
  }, [mounted, props.activity, props.projectId, props.projectStar]);

  return (
    <div
      style={PLANET_VIEWPORT_STYLE}
      data-component="andromeda-project-planet-viewport"
      aria-label="Project activity viewport"
    >
      {mountError !== null ? (
        <p role="alert" style={ERROR_STYLE}>
          {mountError}
        </p>
      ) : null}
      <canvas
        ref={canvasRef}
        id={canvasId}
        data-component="andromeda-project-planet-canvas"
        style={CANVAS_STYLE}
      />
    </div>
  );
}

export function buildProjectViewportStar(star: ProjectStar): ProjectStar {
  return {
    ...star,
    position: { x: 260, y: 0, z: 0 }
  };
}

export function buildProjectActiveMissionDescriptors(
  activity: ProjectExecutionActivity | null,
  projectId: string
): readonly ActiveMissionDescriptor[] {
  if (activity === null) {
    return [];
  }
  const liveSessionNodeIds = new Set(activity.liveSessionNodeIds);
  const descriptors: ActiveMissionDescriptor[] = [];
  for (const entry of activity.runs) {
    if (!isActiveExecutionRunStatus(entry.run.status)) {
      continue;
    }
    for (const node of entry.nodes) {
      if (
        node.targetStarId !== projectId ||
        !liveSessionNodeIds.has(node.id) ||
        !isActiveExecutionNodeStatus(node.status)
      ) {
        continue;
      }
      const fleetRunId =
        entry.run.legacyFleetRunId ?? (entry.run.kind === "fleet" ? entry.run.id : undefined);
      descriptors.push({
        missionId: executionRunNodeMissionId(entry.run.id, node.id),
        targetStarId: projectId,
        runtime: node.runtime,
        ...(fleetRunId !== undefined ? { fleetRunId } : {})
      });
    }
  }
  return descriptors;
}

function Metric(props: { readonly label: string; readonly value: string | number }): ReactElement {
  return (
    <div style={METRIC_STYLE}>
      <span style={METRIC_LABEL_STYLE}>{props.label}</span>
      <strong style={METRIC_VALUE_STYLE}>{props.value}</strong>
    </div>
  );
}

function emptySummary(projectId: string): ProjectActivitySummary {
  return {
    projectId,
    activeRunCount: 0,
    totalRunCount: 0,
    activeNodeCount: 0,
    totalNodeCount: 0,
    blockedNodeCount: 0,
    awaitingNodeCount: 0,
    reviewingNodeCount: 0,
    terminalNodeCount: 0,
    modelBreakdown: [],
    signal: "idle",
    updatedAt: new Date(0).toISOString()
  };
}

const TOKEN_TEXT_PRIMARY = readDesignTokenValue("appChrome.textPrimary");
const TOKEN_TEXT_SECONDARY = readDesignTokenValue("appChrome.textSecondary");
const TOKEN_SHELL_SURFACE = readDesignTokenValue("appChrome.shellSurface");
const TOKEN_PANEL_SURFACE = readDesignTokenValue("appChrome.panelSurface");
const TOKEN_CONTROL_SURFACE = readDesignTokenValue("appChrome.controlSurface");
const TOKEN_CONTROL_SURFACE_HOVER = readDesignTokenValue("appChrome.controlSurfaceHover");
const TOKEN_PANEL_BORDER = readDesignTokenValue("appChrome.panelBorder");
const TOKEN_HAIRLINE = readDesignTokenValue("appChrome.hairline");
const TOKEN_MODEL_REQUESTED = readDesignTokenValue("modelIdentity.requestedModel");
const TOKEN_DENIED = readDesignTokenValue("safetyStates.denied");

function buildHostStyle(layoutMode: ProjectViewLayoutMode): CSSProperties {
  return {
    flexGrow: 1,
    minHeight: 0,
    minWidth: 0,
    display: "flex",
    flexDirection: "column",
    gap: "14px",
    padding: layoutMode === "full" ? "18px" : "12px",
    overflow: "hidden",
    backgroundColor: TOKEN_SHELL_SURFACE,
    color: TOKEN_TEXT_PRIMARY
  };
}

const HEADER_STYLE: CSSProperties = {
  display: "grid",
  gridTemplateColumns: "minmax(0, 1fr) minmax(280px, 0.42fr)",
  gap: "14px",
  alignItems: "end"
};

const TITLE_GROUP_STYLE: CSSProperties = {
  display: "flex",
  flexDirection: "column",
  gap: "6px",
  minWidth: 0
};

const BACK_BUTTON_STYLE: CSSProperties = {
  alignSelf: "flex-start",
  minHeight: "30px",
  padding: "0 12px",
  border: `1px solid ${TOKEN_PANEL_BORDER}`,
  borderRadius: "4px",
  backgroundColor: TOKEN_CONTROL_SURFACE,
  color: TOKEN_TEXT_PRIMARY,
  cursor: "pointer",
  fontFamily: "inherit",
  fontSize: "0.78rem",
  fontWeight: 700
};

const TITLE_STYLE: CSSProperties = {
  margin: 0,
  color: TOKEN_TEXT_PRIMARY,
  fontSize: "1.35rem",
  fontWeight: 800,
  letterSpacing: 0,
  overflow: "hidden",
  textOverflow: "ellipsis",
  whiteSpace: "nowrap"
};

const SUBTITLE_STYLE: CSSProperties = {
  color: TOKEN_TEXT_SECONDARY,
  fontFamily: MONO_FONT_STACK,
  fontSize: "0.72rem",
  overflow: "hidden",
  textOverflow: "ellipsis",
  whiteSpace: "nowrap"
};

const SUMMARY_STRIP_STYLE: CSSProperties = {
  display: "grid",
  gridTemplateColumns: "repeat(3, minmax(0, 1fr))",
  gap: "8px"
};

const BODY_GRID_STYLE: CSSProperties = {
  flex: "1 1 auto",
  minHeight: 0,
  display: "grid",
  gridTemplateColumns: "minmax(340px, 0.58fr) minmax(320px, 0.42fr)",
  gap: "16px",
  overflow: "hidden"
};

const PLANET_VIEWPORT_STYLE: CSSProperties = {
  position: "relative",
  minHeight: 0,
  overflow: "hidden",
  border: `1px solid ${TOKEN_HAIRLINE}`,
  borderRadius: "8px",
  backgroundColor: TOKEN_PANEL_SURFACE
};

const CANVAS_STYLE: CSSProperties = {
  display: "block",
  width: "100%",
  height: "100%"
};

const DETAIL_STACK_STYLE: CSSProperties = {
  display: "flex",
  flexDirection: "column",
  gap: "10px",
  minHeight: 0,
  overflow: "auto"
};

const SECTION_STYLE: CSSProperties = {
  border: `1px solid ${TOKEN_PANEL_BORDER}`,
  borderRadius: "8px",
  backgroundColor: TOKEN_PANEL_SURFACE,
  padding: "12px",
  display: "flex",
  flexDirection: "column",
  gap: "10px"
};

const SECTION_TITLE_STYLE: CSSProperties = {
  margin: 0,
  color: TOKEN_TEXT_PRIMARY,
  fontSize: "0.78rem",
  fontWeight: 800,
  letterSpacing: "0.12em",
  textTransform: "uppercase"
};

const METRIC_GRID_STYLE: CSSProperties = {
  display: "grid",
  gridTemplateColumns: "repeat(4, minmax(0, 1fr))",
  gap: "8px"
};

const METRIC_STYLE: CSSProperties = {
  minWidth: 0,
  padding: "8px",
  border: `1px solid ${TOKEN_HAIRLINE}`,
  borderRadius: "4px",
  backgroundColor: TOKEN_CONTROL_SURFACE
};

const METRIC_LABEL_STYLE: CSSProperties = {
  display: "block",
  color: TOKEN_TEXT_SECONDARY,
  fontSize: "0.66rem",
  letterSpacing: "0.08em",
  textTransform: "uppercase"
};

const METRIC_VALUE_STYLE: CSSProperties = {
  display: "block",
  marginTop: "3px",
  color: TOKEN_TEXT_PRIMARY,
  fontSize: "0.92rem"
};

const LIST_STYLE: CSSProperties = {
  listStyle: "none",
  margin: 0,
  padding: 0,
  display: "flex",
  flexDirection: "column",
  gap: "6px"
};

const MODEL_ROW_STYLE: CSSProperties = {
  display: "flex",
  flexDirection: "column",
  gap: "3px",
  padding: "8px",
  border: `1px solid ${TOKEN_HAIRLINE}`,
  borderRadius: "4px",
  backgroundColor: TOKEN_CONTROL_SURFACE
};

const MODEL_NAME_STYLE: CSSProperties = {
  color: TOKEN_MODEL_REQUESTED,
  fontSize: "0.84rem",
  fontWeight: 800
};

const MODEL_META_STYLE: CSSProperties = {
  color: TOKEN_TEXT_SECONDARY,
  fontFamily: MONO_FONT_STACK,
  fontSize: "0.7rem"
};

const RUN_ROW_STYLE: CSSProperties = {
  ...MODEL_ROW_STYLE,
  backgroundColor: TOKEN_CONTROL_SURFACE_HOVER
};

const RUN_TITLE_STYLE: CSSProperties = {
  color: TOKEN_TEXT_PRIMARY,
  fontSize: "0.84rem",
  fontWeight: 800,
  overflow: "hidden",
  textOverflow: "ellipsis",
  whiteSpace: "nowrap"
};

const EMPTY_STYLE: CSSProperties = {
  margin: 0,
  color: TOKEN_TEXT_SECONDARY,
  fontSize: "0.78rem"
};

const ERROR_STYLE: CSSProperties = {
  padding: "8px 10px",
  border: `1px solid ${TOKEN_DENIED}`,
  borderRadius: "4px",
  color: TOKEN_DENIED,
  backgroundColor: TOKEN_CONTROL_SURFACE,
  fontSize: "0.78rem"
};
