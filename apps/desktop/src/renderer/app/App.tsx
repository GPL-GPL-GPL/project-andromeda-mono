import {
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
  type CSSProperties,
  type ReactElement
} from "react";

import {
  DefaultGalaxyScene,
  type GalaxyScene,
  type StarLabelPosition,
  type WorkflowAtlas3dLayoutMode,
  type WorkflowAtlas3dNodePosition,
  type WorkflowAtlas3dSceneInput,
  type WorkflowAtlas3dSelection
} from "@andromeda/renderer";
import {
  DefaultWebgl2SupportProbe,
  Webgl2DiagnosticScreen,
  type Webgl2SupportProbe,
  type Webgl2SupportReport
} from "@andromeda/renderer";
import { ObservatoryShell, type ObservatoryDataset } from "@andromeda/usage/views";
import { readDesignTokenValue } from "@andromeda/shared/design/tokens";
import type {
  ProjectActivitySummary,
  ProjectCatalogEntry,
  ProjectLifecycleState,
  ProjectStar
} from "@andromeda/shared/domain/types";

import {
  ERROR_BANNER_ARIA_LIVE,
  GALAXY_CANVAS_ARIA_ROLE_DESCRIPTION,
  verifyAppChromeContrastAtBoot
} from "./a11y";
import { useFirstRunState, type FirstRunCatalogPort } from "./firstRunState";
import { LayoutAdjusterPanel } from "./LayoutAdjusterPanel";
import {
  loadLayoutSettings,
  saveLayoutSettings,
  type LayoutSettings
} from "./layoutSettings";
import { Onboarding, type OnboardingProps } from "./Onboarding";
import { OperationsWorkspace } from "./OperationsWorkspace";
import { ProjectViewHost } from "./ProjectViewHost";
import { TermTooltip } from "./TermTooltip";
import { toProjectStar } from "./toProjectStar";
import { WorkflowAtlas3DControls, WorkflowAtlas3DViewport } from "./WorkflowAtlas3DView";
import { executionRunWorkflowAtlas3dInput } from "./workflowAtlasExecutionRunData";

const PROBE_PHASE_LOADING = "loading" as const;
const PROBE_PHASE_FAILURE = "failure" as const;
const PROBE_PHASE_SUCCESS = "success" as const;

type ProbePhase =
  | typeof PROBE_PHASE_LOADING
  | typeof PROBE_PHASE_FAILURE
  | typeof PROBE_PHASE_SUCCESS;

export interface ProbeState {
  readonly phase: ProbePhase;
  readonly report: Webgl2SupportReport | null;
}

const USAGE_REFRESH_INTERVAL_MS = 30_000;
const DEFAULT_CATALOG_ROOT = "c:/Users/gabeb/projects";
const GALAXY_CANVAS_ID = "andromeda-galaxy-canvas";

const initialDataset: ObservatoryDataset = {
  costTracePoints: [],
  runtimeSlices: [],
  modelSlices: [],
  aggregateCostUsd: 0,
  lastUpdatedAt: new Date(0).toISOString()
};

export interface AppProps {
  readonly probe?: Webgl2SupportProbe;
  readonly sceneFactory?: () => GalaxyScene;
  readonly catalogRoot?: string;
  readonly usageIntervalMs?: number;
}

const APP_FONT_STACK = '"Inter", "Segoe UI", -apple-system, BlinkMacSystemFont, ui-sans-serif, system-ui, sans-serif';
const MONO_FONT_STACK = '"JetBrains Mono", ui-monospace, "SF Mono", Menlo, Consolas, monospace';

function buildLoadingStyle(): CSSProperties {
  return {
    backgroundColor: readDesignTokenValue("appChrome.shellSurface"),
    color: readDesignTokenValue("appChrome.textPrimary"),
    minHeight: "100vh",
    display: "flex",
    alignItems: "center",
    justifyContent: "center",
    fontFamily: APP_FONT_STACK,
    fontSize: "0.95rem",
    letterSpacing: "0.04em",
    padding: "24px"
  };
}

function buildShellStyle(): CSSProperties {
  return {
    position: "relative",
    backgroundColor: readDesignTokenValue("appChrome.shellSurface"),
    color: readDesignTokenValue("appChrome.textPrimary"),
    // height (not minHeight) + overflow: hidden locks the shell to the
    // viewport so child overflow can't push the body taller than the
    // window. Internal overflow stays scoped to the panels that opt in
    // (side panel uses overflow: auto for its own scroll).
    height: "100vh",
    overflow: "hidden",
    display: "flex",
    flexDirection: "column",
    fontFamily: APP_FONT_STACK
  };
}

function buildTopBarStyle(): CSSProperties {
  return {
    height: "56px",
    minHeight: "56px",
    display: "flex",
    alignItems: "center",
    justifyContent: "space-between",
    paddingLeft: "20px",
    paddingRight: "20px",
    borderBottomColor: readDesignTokenValue("appChrome.panelBorder"),
    borderBottomStyle: "solid",
    borderBottomWidth: "1px",
    color: readDesignTokenValue("appChrome.textPrimary"),
    background: `linear-gradient(180deg, ${readDesignTokenValue("appChrome.panelSurface")} 0%, ${readDesignTokenValue("appChrome.shellSurface")} 100%)`,
    fontFamily: APP_FONT_STACK
  };
}

function buildBrandStyle(): CSSProperties {
  return {
    display: "flex",
    flexDirection: "column",
    gap: "2px",
    minWidth: 0
  };
}

function buildBrandTitleStyle(): CSSProperties {
  return {
    margin: 0,
    fontSize: "0.95rem",
    fontWeight: 600,
    letterSpacing: "0.18em",
    textTransform: "uppercase",
    color: readDesignTokenValue("appChrome.textPrimary")
  };
}

function buildBrandSubtitleStyle(): CSSProperties {
  return {
    margin: 0,
    fontSize: "0.7rem",
    fontWeight: 400,
    letterSpacing: "0.1em",
    color: readDesignTokenValue("appChrome.textSecondary"),
    fontFamily: MONO_FONT_STACK
  };
}

function buildBadgeRowStyle(): CSSProperties {
  return {
    display: "flex",
    alignItems: "center",
    gap: "8px"
  };
}

function buildBadgeStyle(intent: "neutral" | "ready" | "warning"): CSSProperties {
  const surface = intent === "ready"
    ? readDesignTokenValue("appChrome.statusReadySurface")
    : intent === "warning"
      ? readDesignTokenValue("appChrome.panelSurface")
      : readDesignTokenValue("appChrome.controlSurface");
  const color = intent === "ready"
    ? readDesignTokenValue("appChrome.statusReadyText")
    : intent === "warning"
      ? readDesignTokenValue("safetyStates.approvalRequired")
      : readDesignTokenValue("appChrome.textSecondary");
  return {
    display: "inline-flex",
    alignItems: "center",
    gap: "6px",
    paddingLeft: "10px",
    paddingRight: "10px",
    height: "26px",
    borderRadius: "13px",
    backgroundColor: surface,
    color,
    fontSize: "0.7rem",
    fontFamily: MONO_FONT_STACK,
    letterSpacing: "0.08em",
    textTransform: "uppercase",
    border: `1px solid ${readDesignTokenValue("appChrome.panelBorder")}`
  };
}

function buildBadgeDotStyle(color: string): CSSProperties {
  return {
    width: "6px",
    height: "6px",
    borderRadius: "50%",
    backgroundColor: color,
    boxShadow: `0 0 6px ${color}`
  };
}

function buildMainGridStyle(): CSSProperties {
  return {
    display: "grid",
    gridTemplateColumns: "minmax(0, 7fr) minmax(0, 3fr)",
    // gridTemplateRows + minHeight: 0 contains the single implicit row
    // to the flex parent's allocated space. Without this, side-panel
    // content (catalog list, missions tab) would auto-size the row past
    // viewport height, pushing the body into a scrollbar.
    gridTemplateRows: "minmax(0, 1fr)",
    flexGrow: 1,
    minHeight: 0,
    minWidth: 0,
    overflow: "hidden"
  };
}

function buildCanvasContainerStyle(): CSSProperties {
  return {
    position: "relative",
    width: "100%",
    height: "100%",
    minWidth: 0,
    overflow: "hidden",
    backgroundColor: readDesignTokenValue("appChrome.shellSurface")
  };
}

function buildCanvasTransitionStyle(active: boolean): CSSProperties {
  if (!active) {
    return {};
  }
  return {
    filter: "blur(6px)",
    transform: "scale(1.015)",
    transition: "filter 260ms ease, transform 260ms ease"
  };
}

function buildSidePanelStyle(): CSSProperties {
  return {
    minWidth: 0,
    overflow: "auto",
    borderLeftColor: readDesignTokenValue("appChrome.panelBorder"),
    borderLeftStyle: "solid",
    borderLeftWidth: "1px",
    backgroundColor: readDesignTokenValue("appChrome.panelSurface"),
    display: "flex",
    flexDirection: "column"
  };
}

function buildTabRowStyle(): CSSProperties {
  return {
    display: "grid",
    gridTemplateColumns: `repeat(${SIDEBAR_TABS.length}, minmax(0, 1fr))`,
    gap: "4px",
    paddingLeft: "12px",
    paddingRight: "12px",
    paddingTop: "12px",
    paddingBottom: "8px",
    borderBottomColor: readDesignTokenValue("appChrome.hairline"),
    borderBottomStyle: "solid",
    borderBottomWidth: "1px"
  };
}

function buildTabButtonStyle(active: boolean): CSSProperties {
  return {
    width: "100%",
    height: "30px",
    paddingLeft: "10px",
    paddingRight: "10px",
    backgroundColor: active
      ? readDesignTokenValue("appChrome.statusReadySurface")
      : readDesignTokenValue("appChrome.controlSurface"),
    color: active
      ? readDesignTokenValue("appChrome.statusReadyText")
      : readDesignTokenValue("appChrome.textSecondary"),
    borderColor: active
      ? readDesignTokenValue("appChrome.focusRing")
      : readDesignTokenValue("appChrome.panelBorder"),
    borderStyle: "solid",
    borderWidth: "1px",
    borderRadius: "4px",
    fontFamily: '"Inter", "Segoe UI", -apple-system, BlinkMacSystemFont, ui-sans-serif, system-ui, sans-serif',
    fontSize: "0.7rem",
    letterSpacing: "0.12em",
    textTransform: "uppercase",
    cursor: "pointer"
  };
}

function buildSectionBodyStyle(): CSSProperties {
  return {
    paddingLeft: "12px",
    paddingRight: "12px",
    paddingBottom: "12px"
  };
}

function buildButtonStyle(): CSSProperties {
  return {
    height: "32px",
    paddingLeft: "14px",
    paddingRight: "14px",
    backgroundColor: readDesignTokenValue("appChrome.controlSurface"),
    color: readDesignTokenValue("appChrome.textPrimary"),
    borderColor: readDesignTokenValue("appChrome.panelBorder"),
    borderStyle: "solid",
    borderWidth: "1px",
    borderRadius: "6px",
    fontFamily: APP_FONT_STACK,
    fontSize: "0.78rem",
    fontWeight: 500,
    letterSpacing: "0.04em",
    cursor: "pointer"
  };
}

function buildPrimaryButtonStyle(): CSSProperties {
  return {
    ...buildButtonStyle(),
    backgroundColor: readDesignTokenValue("appChrome.statusReadySurface"),
    color: readDesignTokenValue("appChrome.statusReadyText"),
    borderColor: readDesignTokenValue("appChrome.focusRing")
  };
}

function buildProjectListStyle(): CSSProperties {
  return {
    display: "flex",
    flexDirection: "column",
    gap: "4px"
  };
}

function buildProjectItemStyle(selected: boolean): CSSProperties {
  return {
    display: "flex",
    alignItems: "flex-start",
    gap: "8px",
    padding: "8px 10px",
    borderRadius: "4px",
    backgroundColor: selected
      ? readDesignTokenValue("appChrome.statusReadySurface")
      : readDesignTokenValue("appChrome.controlSurface"),
    border: `1px solid ${selected
      ? readDesignTokenValue("appChrome.focusRing")
      : readDesignTokenValue("appChrome.panelBorder")}`,
    opacity: selected ? 1 : 0.74
  };
}

function buildProjectSelectButtonStyle(selected: boolean): CSSProperties {
  return {
    appearance: "none",
    flexGrow: 1,
    minWidth: 0,
    padding: 0,
    borderStyle: "none",
    backgroundColor: selected
      ? readDesignTokenValue("appChrome.statusReadySurface")
      : readDesignTokenValue("appChrome.controlSurface"),
    color: readDesignTokenValue("appChrome.textPrimary"),
    cursor: "pointer",
    display: "flex",
    flexDirection: "column",
    gap: "2px",
    textAlign: "left",
    fontFamily: APP_FONT_STACK
  };
}

function buildProjectLifecycleButtonStyle(): CSSProperties {
  return {
    flexShrink: 0,
    height: "24px",
    minWidth: "72px",
    paddingLeft: "8px",
    paddingRight: "8px",
    borderRadius: "4px",
    borderColor: readDesignTokenValue("appChrome.panelBorder"),
    borderStyle: "solid",
    borderWidth: "1px",
    backgroundColor: readDesignTokenValue("appChrome.panelSurface"),
    color: readDesignTokenValue("appChrome.textSecondary"),
    cursor: "pointer",
    fontFamily: MONO_FONT_STACK,
    fontSize: "0.62rem",
    letterSpacing: "0.08em",
    lineHeight: 1,
    textTransform: "uppercase"
  };
}

function buildCatalogControlRowStyle(): CSSProperties {
  return {
    display: "flex",
    justifyContent: "flex-end",
    paddingBottom: "8px"
  };
}

function buildCatalogToggleButtonStyle(active: boolean): CSSProperties {
  return {
    ...buildButtonStyle(),
    height: "28px",
    paddingLeft: "10px",
    paddingRight: "10px",
    backgroundColor: active
      ? readDesignTokenValue("appChrome.statusReadySurface")
      : readDesignTokenValue("appChrome.controlSurface"),
    color: active
      ? readDesignTokenValue("appChrome.statusReadyText")
      : readDesignTokenValue("appChrome.textSecondary"),
    borderColor: active
      ? readDesignTokenValue("appChrome.focusRing")
      : readDesignTokenValue("appChrome.panelBorder"),
    fontFamily: MONO_FONT_STACK,
    fontSize: "0.66rem",
    letterSpacing: "0.08em",
    textTransform: "uppercase"
  };
}

function buildProjectTextColumnStyle(): CSSProperties {
  return {
    display: "flex",
    flexDirection: "column",
    gap: "2px",
    minWidth: 0,
    width: "100%"
  };
}

function applyProjectLifecycleToStars(
  stars: readonly ProjectStar[],
  projectId: string,
  lifecycle: ProjectLifecycleState,
  settings?: LayoutSettings
): readonly ProjectStar[] {
  return stars.map((star) => {
    if (star.catalogEntry.id !== projectId) {
      return star;
    }
    const entry: ProjectCatalogEntry = { ...star.catalogEntry, lifecycle };
    return settings === undefined ? toProjectStar(entry) : toProjectStar(entry, settings);
  });
}

export function removeProjectFromViewInStars(
  stars: readonly ProjectStar[],
  projectId: string,
  settings?: LayoutSettings
): readonly ProjectStar[] {
  return applyProjectLifecycleToStars(stars, projectId, "dormant", settings);
}

export function restoreProjectToViewInStars(
  stars: readonly ProjectStar[],
  projectId: string,
  settings?: LayoutSettings
): readonly ProjectStar[] {
  return applyProjectLifecycleToStars(stars, projectId, "selected", settings);
}

function projectIsActive(entry: ProjectCatalogEntry): boolean {
  return entry.lifecycle === "selected" || entry.lifecycle === "pinned";
}

export interface CatalogProjectSections {
  readonly activeStars: readonly ProjectStar[];
  readonly dormantStars: readonly ProjectStar[];
  readonly visibleStars: readonly ProjectStar[];
}

export function buildCatalogProjectSections(
  stars: readonly ProjectStar[],
  showDormant: boolean
): CatalogProjectSections {
  const activeStars: ProjectStar[] = [];
  const dormantStars: ProjectStar[] = [];

  for (const star of stars) {
    if (projectIsActive(star.catalogEntry)) {
      activeStars.push(star);
    } else if (star.catalogEntry.lifecycle === "dormant") {
      dormantStars.push(star);
    }
  }

  return {
    activeStars,
    dormantStars,
    visibleStars: showDormant ? [...activeStars, ...dormantStars] : activeStars
  };
}

function buildProjectNameStyle(): CSSProperties {
  return {
    fontSize: "0.82rem",
    fontWeight: 500,
    color: readDesignTokenValue("appChrome.textPrimary"),
    overflow: "hidden",
    textOverflow: "ellipsis",
    whiteSpace: "nowrap",
    width: "100%"
  };
}

function buildProjectMetaStyle(): CSSProperties {
  return {
    fontSize: "0.68rem",
    fontFamily: MONO_FONT_STACK,
    color: readDesignTokenValue("appChrome.textSecondary"),
    letterSpacing: "0.04em"
  };
}

function buildFooterStyle(): CSSProperties {
  return {
    height: "26px",
    minHeight: "26px",
    paddingLeft: "16px",
    paddingRight: "16px",
    display: "flex",
    alignItems: "center",
    justifyContent: "space-between",
    borderTopColor: readDesignTokenValue("appChrome.panelBorder"),
    borderTopStyle: "solid",
    borderTopWidth: "1px",
    backgroundColor: readDesignTokenValue("appChrome.panelSurface"),
    color: readDesignTokenValue("appChrome.textSecondary"),
    fontSize: "0.65rem",
    fontFamily: MONO_FONT_STACK,
    letterSpacing: "0.08em"
  };
}

function buildBannerStyle(): CSSProperties {
  return {
    color: readDesignTokenValue("appChrome.textPrimary"),
    backgroundColor: readDesignTokenValue("appChrome.panelSurface"),
    borderBottomColor: readDesignTokenValue("safetyStates.approvalRequired"),
    borderBottomStyle: "solid",
    borderBottomWidth: "2px",
    padding: "8px 16px",
    fontSize: "0.85rem",
    fontFamily: "Inter, ui-sans-serif, system-ui, sans-serif"
  };
}

function buildCanvasElementStyle(): CSSProperties {
  return {
    width: "100%",
    height: "100%",
    display: "block"
  };
}

function buildPlaceholderStyle(): CSSProperties {
  return {
    color: readDesignTokenValue("appChrome.textSecondary"),
    fontSize: "0.78rem",
    padding: "12px 4px",
    fontFamily: MONO_FONT_STACK,
    letterSpacing: "0.04em"
  };
}

function buildGalaxyLabelStyle(label: StarLabelPosition): CSSProperties {
  return {
    position: "absolute",
    left: 0,
    top: 0,
    transform: `translate3d(${label.screenX}px, ${label.screenY}px, 0) translate(-50%, -100%)`,
    fontFamily: MONO_FONT_STACK,
    fontSize: "0.72rem",
    fontWeight: 500,
    letterSpacing: "0.18em",
    textTransform: "uppercase",
    color: readDesignTokenValue("appChrome.focusRing"),
    textShadow: `0 0 6px ${readDesignTokenValue("appChrome.shellSurface")}`,
    whiteSpace: "nowrap",
    paddingBottom: "6px",
    willChange: "transform",
    display: "flex",
    flexDirection: "column",
    alignItems: "center",
    gap: "3px"
  };
}

function buildGalaxyActivityChipStyle(summary: ProjectActivitySummary): CSSProperties {
  const color = summary.signal === "blocked"
    ? readDesignTokenValue("safetyStates.denied")
    : summary.signal === "attention"
      ? readDesignTokenValue("safetyStates.approvalRequired")
      : readDesignTokenValue("activitySignals.fairyParticle");
  return {
    minHeight: "18px",
    paddingLeft: "6px",
    paddingRight: "6px",
    borderRadius: "4px",
    border: `1px solid ${color}`,
    backgroundColor: readDesignTokenValue("appChrome.controlSurface"),
    color,
    fontSize: "0.58rem",
    letterSpacing: "0.08em",
    textTransform: "uppercase",
    boxShadow: `0 0 10px ${readDesignTokenValue("activitySignals.projectCloud")}`
  };
}

function buildTransitionOverlayStyle(): CSSProperties {
  return {
    position: "absolute",
    inset: 0,
    zIndex: 20,
    display: "flex",
    alignItems: "center",
    justifyContent: "center",
    overflow: "hidden",
    pointerEvents: "none",
    backgroundColor: readDesignTokenValue("appChrome.shellSurface"),
    opacity: 0.88,
    backdropFilter: "blur(10px)",
    animation: "andromedaProjectWarpFade 260ms ease-out both"
  };
}

function buildWarpStreakStyle(index: number): CSSProperties {
  const width = 18 + index * 12;
  const rotate = -34 + index * 14;
  return {
    position: "absolute",
    left: `${12 + index * 11}%`,
    top: `${18 + (index % 5) * 13}%`,
    width: `${width}%`,
    height: "2px",
    borderRadius: "999px",
    backgroundColor: readDesignTokenValue("activitySignals.transitionWarp"),
    boxShadow: `0 0 18px ${readDesignTokenValue("activitySignals.fairyParticle")}`,
    opacity: 0.34 + (index % 4) * 0.1,
    transform: `rotate(${rotate}deg)`,
    animation: "andromedaProjectWarpStreak 260ms ease-out both"
  };
}

function buildWarpCoreStyle(): CSSProperties {
  return {
    width: "116px",
    aspectRatio: "1",
    borderRadius: "50%",
    border: `1px solid ${readDesignTokenValue("activitySignals.transitionWarp")}`,
    backgroundColor: readDesignTokenValue("appChrome.controlSurface"),
    boxShadow: `0 0 46px ${readDesignTokenValue("activitySignals.projectCloud")}`,
    animation: "andromedaProjectWarpCore 260ms ease-out both"
  };
}

function ProjectTransitionOverlay(): ReactElement {
  return (
    <div
      data-component="andromeda-project-transition-overlay"
      aria-hidden="true"
      style={buildTransitionOverlayStyle()}
    >
      <style>
        {`
          @keyframes andromedaProjectWarpFade {
            0% { opacity: 0; }
            45% { opacity: 0.92; }
            100% { opacity: 0; }
          }
          @keyframes andromedaProjectWarpStreak {
            0% { translate: -18% 0; scale: 0.2 1; }
            100% { translate: 18% 0; scale: 1.2 1; }
          }
          @keyframes andromedaProjectWarpCore {
            0% { transform: scale(0.62); opacity: 0; }
            50% { opacity: 1; }
            100% { transform: scale(1.42); opacity: 0; }
          }
        `}
      </style>
      {Array.from({ length: 9 }).map((_, index) => (
        <span key={index} style={buildWarpStreakStyle(index)} />
      ))}
      <span style={buildWarpCoreStyle()} />
    </div>
  );
}

interface MainShellProps {
  readonly catalogRoot: string;
  readonly usageIntervalMs: number;
  readonly sceneFactory: () => GalaxyScene;
}

/**
 * Phase 7 sub-task 110: gates the main shell behind first-run onboarding.
 * On first run, mounts the `<Onboarding>` overlay; once complete or skipped,
 * mounts the main shell. The catalog port (used for both first-run detection
 * and onboarding completion) is sourced from `window.andromeda.catalog`.
 */
function MainShellWithOnboarding(props: MainShellProps): ReactElement {
  const { catalogRoot, usageIntervalMs, sceneFactory } = props;
  const catalogPort = useMemo<FirstRunCatalogPort>(
    () => ({
      list: () => window.andromeda.catalog.list(),
      setLifecycle: (payload) => window.andromeda.catalog.setLifecycle(payload)
    }),
    []
  );
  const firstRun = useFirstRunState(catalogPort);

  return renderFirstRunPhase({
    phase: firstRun.phase,
    catalogRoot,
    usageIntervalMs,
    sceneFactory,
    catalogPort,
    catalogRefresh: (payload) => window.andromeda.catalog.refresh(payload),
    onComplete: firstRun.acknowledgeComplete,
    onSkip: firstRun.skip
  });
}

/**
 * Pure router from first-run phase to a renderable element. Mirrors the
 * shape of `renderProbePhase` so unit tests can inspect each branch (loading
 * / onboarding / main shell) without invoking hooks.
 */
export interface FirstRunPhaseInput {
  readonly phase: "loading" | "incomplete" | "complete";
  readonly catalogRoot: string;
  readonly usageIntervalMs: number;
  readonly sceneFactory: () => GalaxyScene;
  readonly catalogPort: FirstRunCatalogPort;
  readonly catalogRefresh: OnboardingProps["catalogRefresh"];
  readonly onComplete: () => void;
  readonly onSkip: () => void;
}

export function renderFirstRunPhase(input: FirstRunPhaseInput): ReactElement {
  const {
    phase,
    catalogRoot,
    usageIntervalMs,
    sceneFactory,
    catalogPort,
    catalogRefresh,
    onComplete,
    onSkip
  } = input;

  if (phase === "loading") {
    return (
      <div
        data-component="andromeda-first-run-loading"
        role="status"
        style={buildLoadingStyle()}
      >
        Preparing Andromeda Mono...
      </div>
    );
  }

  if (phase === "incomplete") {
    return (
      <Onboarding
        catalogRoot={catalogRoot}
        catalogRefresh={catalogRefresh}
        catalogPort={catalogPort}
        onComplete={onComplete}
        onSkip={onSkip}
      />
    );
  }

  // catalogPort is held by the parent; not consumed by MainShell directly.
  void catalogPort;

  return (
    <MainShell
      catalogRoot={catalogRoot}
      usageIntervalMs={usageIntervalMs}
      sceneFactory={sceneFactory}
    />
  );
}

export const SIDEBAR_TABS = ["catalog", "operations", "atlas", "observatory"] as const;
export type SidebarTab = typeof SIDEBAR_TABS[number];
export type ShellViewMode = "galaxy" | "project" | "workflowAtlas";

export interface RendererModeState {
  readonly mode: ShellViewMode;
  readonly selectedProjectId: string | null;
  readonly transitionProjectId: string | null;
}

export interface ShellNavigationState {
  readonly activeTab: SidebarTab;
  readonly renderer: RendererModeState;
}

export function beginProjectModeTransition(projectId: string): RendererModeState {
  return {
    mode: "galaxy",
    selectedProjectId: projectId,
    transitionProjectId: projectId
  };
}

export function completeProjectModeTransition(
  state: RendererModeState
): RendererModeState {
  if (state.selectedProjectId === null) {
    return {
      mode: "galaxy",
      selectedProjectId: null,
      transitionProjectId: null
    };
  }
  return {
    mode: "project",
    selectedProjectId: state.selectedProjectId,
    transitionProjectId: null
  };
}

export function returnToGalaxyMode(state: RendererModeState): RendererModeState {
  return {
    mode: "galaxy",
    selectedProjectId: state.selectedProjectId,
    transitionProjectId: null
  };
}

export function openWorkflowAtlasView(state: ShellNavigationState): ShellNavigationState {
  return {
    activeTab: "atlas",
    renderer: {
      mode: "workflowAtlas",
      selectedProjectId: state.renderer.selectedProjectId,
      transitionProjectId: null
    }
  };
}

export function closeWorkflowAtlasView(state: ShellNavigationState): ShellNavigationState {
  return {
    activeTab: "operations",
    renderer: returnToGalaxyMode(state.renderer)
  };
}

export function selectSidebarTab(
  state: ShellNavigationState,
  tab: SidebarTab
): ShellNavigationState {
  if (tab === "atlas") {
    return openWorkflowAtlasView(state);
  }
  if (state.renderer.mode === "workflowAtlas") {
    return {
      activeTab: tab,
      renderer: returnToGalaxyMode(state.renderer)
    };
  }
  return {
    activeTab: tab,
    renderer: state.renderer
  };
}

function buildWorkflowAtlasTopologySignature(input: WorkflowAtlas3dSceneInput): string {
  const nodes = input.graph.nodes.map((node) => node.id).sort();
  const edges = input.graph.edges
    .map((edge) => `${edge.from}:${edge.operator}:${edge.to}:${edge.label}`)
    .sort();
  return JSON.stringify({ nodes, edges });
}

function MainShell(props: MainShellProps): ReactElement {
  const { catalogRoot, usageIntervalMs, sceneFactory } = props;

  const canvasRef = useRef<HTMLCanvasElement | null>(null);
  const sceneRef = useRef<GalaxyScene | null>(null);
  const isMountedRef = useRef<boolean>(false);

  const [stars, setStars] = useState<readonly ProjectStar[]>([]);
  const [dataset, setDataset] = useState<ObservatoryDataset>(initialDataset);
  const [errorMessage, setErrorMessage] = useState<string | null>(null);
  const [activeTab, setActiveTab] = useState<SidebarTab>("catalog");
  const [viewMode, setViewMode] = useState<ShellViewMode>("galaxy");
  const [showDormantProjects, setShowDormantProjects] = useState<boolean>(false);
  const [composerStarId, setComposerStarId] = useState<string | null>(null);
  const [selectedProjectId, setSelectedProjectId] = useState<string | null>(null);
  const [transitionProjectId, setTransitionProjectId] = useState<string | null>(null);
  const transitionTimeoutRef = useRef<number | null>(null);
  const [projectActivitySummaries, setProjectActivitySummaries] =
    useState<readonly ProjectActivitySummary[]>([]);
  const [starLabels, setStarLabels] = useState<readonly StarLabelPosition[]>([]);
  const [layoutSettings, setLayoutSettings] = useState<LayoutSettings>(() => loadLayoutSettings());
  const [workflowAtlasLayoutMode, setWorkflowAtlasLayoutMode] =
    useState<WorkflowAtlas3dLayoutMode>("spine-ribs");
  const [workflowAtlasInput, setWorkflowAtlasInput] =
    useState<WorkflowAtlas3dSceneInput>(executionRunWorkflowAtlas3dInput);
  const [workflowAtlasSelection, setWorkflowAtlasSelection] =
    useState<WorkflowAtlas3dSelection | null>(null);
  const [workflowAtlasPositions, setWorkflowAtlasPositions] =
    useState<readonly WorkflowAtlas3dNodePosition[]>([]);
  const [workflowAtlasResetKey, setWorkflowAtlasResetKey] = useState<number>(0);
  const [workflowAtlasFocusKey, setWorkflowAtlasFocusKey] = useState<number>(0);
  const workflowAtlasTopologySignatureRef = useRef<string>(
    buildWorkflowAtlasTopologySignature(executionRunWorkflowAtlas3dInput)
  );
  const labelsRafRef = useRef<number | null>(null);
  const pendingLabelsRef = useRef<readonly StarLabelPosition[] | null>(null);
  const layoutSettingsRef = useRef<LayoutSettings>(layoutSettings);
  layoutSettingsRef.current = layoutSettings;

  useEffect(() => {
    return () => {
      if (transitionTimeoutRef.current !== null) {
        window.clearTimeout(transitionTimeoutRef.current);
        transitionTimeoutRef.current = null;
      }
    };
  }, []);

  const beginProjectTransition = useCallback((projectId: string): void => {
    const pendingMode = beginProjectModeTransition(projectId);
    setComposerStarId(projectId);
    setViewMode(pendingMode.mode);
    setSelectedProjectId(pendingMode.selectedProjectId);
    setTransitionProjectId(pendingMode.transitionProjectId);
    if (transitionTimeoutRef.current !== null) {
      window.clearTimeout(transitionTimeoutRef.current);
    }
    transitionTimeoutRef.current = window.setTimeout(() => {
      const projectMode = completeProjectModeTransition(pendingMode);
      setViewMode(projectMode.mode);
      setSelectedProjectId(projectMode.selectedProjectId);
      setTransitionProjectId(projectMode.transitionProjectId);
      transitionTimeoutRef.current = null;
    }, 260);
  }, []);

  // Mount the galaxy scene while the global view is active.
  useEffect(() => {
    if (viewMode !== "galaxy") {
      return;
    }
    const canvas = canvasRef.current;
    if (canvas === null) {
      return;
    }
    const scene = sceneFactory();
    sceneRef.current = scene;
    isMountedRef.current = true;

    void scene
      .mount({
        canvas,
        canvasId: GALAXY_CANVAS_ID,
        onStarClick: (starId: string) => {
          if (isMountedRef.current) {
            beginProjectTransition(starId);
          }
        },
        onHomeClick: () => {
          // Home anchor opens Mission Control. Composer star id is cleared
          // because the run workspace governs both single-agent missions and
          // fleet waves.
          if (isMountedRef.current) {
            setComposerStarId(null);
            setActiveTab("operations");
          }
        },
        onStarLabelsUpdated: (labels) => {
          // The scene fires this every animation frame (~60Hz). We coalesce
          // to one React state update per rAF tick so we don't drown the
          // reconciler with redundant renders.
          if (!isMountedRef.current) return;
          pendingLabelsRef.current = labels;
          if (labelsRafRef.current !== null) return;
          labelsRafRef.current = window.requestAnimationFrame(() => {
            labelsRafRef.current = null;
            const next = pendingLabelsRef.current;
            pendingLabelsRef.current = null;
            if (next !== null && isMountedRef.current) {
              setStarLabels(next);
            }
          });
        }
      })
      .then(() => {
        // Push the persisted decoration settings into the scene as soon as
        // it's mounted so existing halos/ships/labels match the user's last
        // adjuster state on reload.
        if (isMountedRef.current) {
          scene.setDecorationSettings(layoutSettingsRef.current.decorations);
          scene.setBackdropSettings(layoutSettingsRef.current.backdrop);
        }
      })
      .catch((mountError: unknown) => {
        const message = mountError instanceof Error ? mountError.message : String(mountError);
        if (isMountedRef.current) {
          setErrorMessage(`Galaxy scene failed to mount: ${message}`);
        }
      });

    return () => {
      isMountedRef.current = false;
      if (labelsRafRef.current !== null) {
        window.cancelAnimationFrame(labelsRafRef.current);
        labelsRafRef.current = null;
      }
      void scene.unmount().catch(() => {
        // Teardown error is non-fatal; surfaced via state.lastError on the scene.
      });
      sceneRef.current = null;
    };
  }, [beginProjectTransition, sceneFactory, viewMode]);

  // Layout settings change → persist + push decoration settings to scene +
  // recompute every star's position/radius using the new size + ring-distance
  // curves, so the slider feedback is live without waiting for the next
  // catalog refresh.
  useEffect(() => {
    saveLayoutSettings(layoutSettings);
    sceneRef.current?.setDecorationSettings(layoutSettings.decorations);
    sceneRef.current?.setBackdropSettings(layoutSettings.backdrop);
    setStars((current) =>
      current.map((star) => toProjectStar(star.catalogEntry, layoutSettings))
    );
  }, [layoutSettings]);

  // Initial catalog load on first mount.
  useEffect(() => {
    let active = true;
    const loadCatalog = async (): Promise<void> => {
      const response = await window.andromeda.catalog.list();
      if (!active) {
        return;
      }
      if (!response.ok) {
        setErrorMessage(`Catalog list failed: ${response.error}`);
        return;
      }
      const entries: readonly ProjectCatalogEntry[] = response.data.entries;
      setStars(entries.map((entry) => toProjectStar(entry, layoutSettingsRef.current)));
    };
    void loadCatalog();
    return () => {
      active = false;
    };
  }, []);

  // Push stars into the scene whenever they change. Selected/pinned promote
  // to full mechanical worlds via the project star realm; dormant projects
  // render as faint markers via a future `setCatalogEntries` hook (TODO).
  useEffect(() => {
    const scene = sceneRef.current;
    if (scene === null) {
      return;
    }
    const galaxyStars = stars.filter(
      (star) => star.catalogEntry.lifecycle === "selected" || star.catalogEntry.lifecycle === "pinned"
    );
    scene.setStars(galaxyStars);
    // TODO(phase 7): scene.setCatalogEntries(...) for dormant outer-ring
    // markers once the GalaxyScene contract exposes that hook.
  }, [stars, viewMode]);

  // Selection halo follows composerStarId — the same source-of-truth the
  // mission composer uses. Click a star or pick a catalog row, the halo
  // shifts. The scene needs the star to be materialized first, so this
  // effect re-runs when stars change to handle dormant->selected promotions.
  useEffect(() => {
    sceneRef.current?.setSelectedStarId(composerStarId);
  }, [composerStarId, stars, viewMode]);

  // Periodically refresh the catalog so dormant -> selected lifecycle changes
  // (e.g. mission auto-promotion) flow back into the galaxy view without a
  // manual refresh click. 5s is a compromise between freshness and IPC cost.
  useEffect(() => {
    let active = true;
    const refreshCatalog = async (): Promise<void> => {
      const response = await window.andromeda.catalog.list();
      if (!active) return;
      if (!response.ok) return;
      setStars(response.data.entries.map((entry) => toProjectStar(entry, layoutSettingsRef.current)));
    };
    const handle = setInterval(() => {
      void refreshCatalog();
    }, 5000);
    return () => {
      active = false;
      clearInterval(handle);
    };
  }, []);

  // Periodically refresh the lightweight project activity projection used by
  // the galaxy. The detailed agent models stay in the project observatory.
  useEffect(() => {
    let active = true;
    const ACTIVITY_POLL_MS = 3000;
    const refreshProjectActivity = async (): Promise<void> => {
      const response = await window.andromeda.executionActivity.listProjectSummaries({});
      if (!active) return;
      if (!response.ok) return;
      setProjectActivitySummaries(response.data.summaries);
      sceneRef.current?.setActiveMissions([]);
    };
    void refreshProjectActivity();
    const handle = window.setInterval(() => {
      void refreshProjectActivity();
    }, ACTIVITY_POLL_MS);
    return () => {
      active = false;
      window.clearInterval(handle);
    };
  }, []);

  // Periodically refresh observatory rollups.
  useEffect(() => {
    let active = true;
    const refreshUsage = async (): Promise<void> => {
      const response = await window.andromeda.usage.rollup({ groupBy: "model" });
      if (!active) {
        return;
      }
      if (!response.ok) {
        setErrorMessage(`Usage rollup failed: ${response.error}`);
        return;
      }
      const rollups = response.data.rollups;
      const aggregateCostUsd = rollups.reduce((acc, row) => acc + row.costUsd, 0);
      setDataset({
        costTracePoints: [],
        runtimeSlices: [],
        modelSlices: rollups.map((row) => ({
          model: row.dimension,
          provider: "anthropic",
          costUsd: row.costUsd,
          tokens: row.inputTokens + row.outputTokens
        })),
        aggregateCostUsd,
        lastUpdatedAt: new Date().toISOString()
      });
    };

    void refreshUsage();
    const handle = setInterval(() => {
      void refreshUsage();
    }, usageIntervalMs);

    return () => {
      active = false;
      clearInterval(handle);
    };
  }, [usageIntervalMs]);

  const handleRefresh = useCallback(async (): Promise<void> => {
    const response = await window.andromeda.catalog.refresh({ root: catalogRoot });
    if (!response.ok) {
      setErrorMessage(`Catalog refresh failed: ${response.error}`);
      return;
    }
    setStars(response.data.entries.map((entry) => toProjectStar(entry, layoutSettingsRef.current)));
    setErrorMessage(null);
  }, [catalogRoot]);

  const handleRemoveProjectFromView = useCallback(async (projectId: string): Promise<void> => {
    const response = await window.andromeda.catalog.setLifecycle({
      projectId,
      lifecycle: "dormant"
    });
    if (!response.ok) {
      setErrorMessage(`Catalog lifecycle update failed: ${response.error}`);
      return;
    }
    setStars((current) =>
      removeProjectFromViewInStars(
        current,
        response.data.projectId,
        layoutSettingsRef.current
      )
    );
    setComposerStarId((current) => (current === response.data.projectId ? null : current));
    setErrorMessage(null);
  }, []);

  const handleRestoreProjectToView = useCallback(async (projectId: string): Promise<void> => {
    const response = await window.andromeda.catalog.setLifecycle({
      projectId,
      lifecycle: "selected"
    });
    if (!response.ok) {
      setErrorMessage(`Catalog lifecycle update failed: ${response.error}`);
      return;
    }
    setStars((current) =>
      restoreProjectToViewInStars(
        current,
        response.data.projectId,
        layoutSettingsRef.current
      )
    );
    setComposerStarId(response.data.projectId);
    setErrorMessage(null);
  }, []);

  const handleBackToGalaxy = useCallback((): void => {
    if (transitionTimeoutRef.current !== null) {
      window.clearTimeout(transitionTimeoutRef.current);
      transitionTimeoutRef.current = null;
    }
    const galaxyMode = returnToGalaxyMode({
      mode: viewMode,
      selectedProjectId,
      transitionProjectId
    });
    setViewMode(galaxyMode.mode);
    setSelectedProjectId(galaxyMode.selectedProjectId);
    setTransitionProjectId(galaxyMode.transitionProjectId);
  }, [selectedProjectId, transitionProjectId, viewMode]);

  const handleOpenWorkflowAtlas = useCallback((): void => {
    if (transitionTimeoutRef.current !== null) {
      window.clearTimeout(transitionTimeoutRef.current);
      transitionTimeoutRef.current = null;
    }
    const next = openWorkflowAtlasView({
      activeTab,
      renderer: { mode: viewMode, selectedProjectId, transitionProjectId }
    });
    setActiveTab(next.activeTab);
    setViewMode(next.renderer.mode);
    setSelectedProjectId(next.renderer.selectedProjectId);
    setTransitionProjectId(next.renderer.transitionProjectId);
  }, [activeTab, selectedProjectId, transitionProjectId, viewMode]);

  const handleCloseWorkflowAtlas = useCallback((): void => {
    const next = closeWorkflowAtlasView({
      activeTab,
      renderer: { mode: viewMode, selectedProjectId, transitionProjectId }
    });
    setActiveTab(next.activeTab);
    setViewMode(next.renderer.mode);
    setSelectedProjectId(next.renderer.selectedProjectId);
    setTransitionProjectId(next.renderer.transitionProjectId);
    setWorkflowAtlasSelection(null);
  }, [activeTab, selectedProjectId, transitionProjectId, viewMode]);

  const handleWorkflowAtlasLayoutModeChange = useCallback((mode: WorkflowAtlas3dLayoutMode): void => {
    setWorkflowAtlasLayoutMode(mode);
    setWorkflowAtlasPositions([]);
  }, []);

  const handleWorkflowAtlasInputChange = useCallback(
    (input: WorkflowAtlas3dSceneInput | null): void => {
      if (input === null) {
        return;
      }
      const nextSignature = buildWorkflowAtlasTopologySignature(input);
      if (nextSignature !== workflowAtlasTopologySignatureRef.current) {
        workflowAtlasTopologySignatureRef.current = nextSignature;
        setWorkflowAtlasSelection(null);
        setWorkflowAtlasPositions([]);
        setWorkflowAtlasResetKey((current) => current + 1);
      }
      setWorkflowAtlasInput(input);
    },
    []
  );

  const handleResetWorkflowAtlasPositions = useCallback((): void => {
    setWorkflowAtlasPositions([]);
    setWorkflowAtlasResetKey((current) => current + 1);
  }, []);

  const handleFocusWorkflowAtlasSelection = useCallback((): void => {
    if (workflowAtlasSelection !== null) {
      setWorkflowAtlasFocusKey((current) => current + 1);
    }
  }, [workflowAtlasSelection]);

  const handleSelectSidebarTab = useCallback((tab: SidebarTab): void => {
    if (tab === "atlas") {
      handleOpenWorkflowAtlas();
      return;
    }
    const next = selectSidebarTab(
      { activeTab, renderer: { mode: viewMode, selectedProjectId, transitionProjectId } },
      tab
    );
    setActiveTab(next.activeTab);
    setViewMode(next.renderer.mode);
    setSelectedProjectId(next.renderer.selectedProjectId);
    setTransitionProjectId(next.renderer.transitionProjectId);
    if (viewMode === "workflowAtlas") {
      setWorkflowAtlasSelection(null);
    }
  }, [
    activeTab,
    handleOpenWorkflowAtlas,
    selectedProjectId,
    transitionProjectId,
    viewMode
  ]);

  const banner = errorMessage !== null
    ? (
      <div
        role="alert"
        aria-live={ERROR_BANNER_ARIA_LIVE}
        data-component="andromeda-error-banner"
        style={buildBannerStyle()}
      >
        {errorMessage}
      </div>
    )
    : null;

  const catalogSections = buildCatalogProjectSections(stars, showDormantProjects);
  const activityByProjectId = useMemo(
    () => new Map(projectActivitySummaries.map((summary) => [summary.projectId, summary])),
    [projectActivitySummaries]
  );
  const transitionActive = transitionProjectId !== null;
  const selectedCount = catalogSections.activeStars.length;
  const dormantCount = catalogSections.dormantStars.length;
  const projectCount = stars.length;
  const workflowAtlasActive = viewMode === "workflowAtlas";
  const aggregateCostFormatted = dataset.aggregateCostUsd > 0
    ? `$${dataset.aggregateCostUsd.toFixed(2)}`
    : "$0.00";

  return (
    <div data-component="andromeda-main-shell" style={buildShellStyle()}>
      <header data-component="andromeda-top-bar" style={buildTopBarStyle()}>
        <div style={buildBrandStyle()}>
          <h1 style={buildBrandTitleStyle()}>Andromeda Mono</h1>
          <span style={buildBrandSubtitleStyle()}>local-first agent observatory</span>
        </div>
        <div style={buildBadgeRowStyle()}>
          {import.meta.env.DEV ? (
            <span
              style={buildBadgeStyle("warning")}
              data-component="andromeda-badge-dev"
              title="Development mode — hot reload, devtools, and dev menu items are enabled"
            >
              <span style={buildBadgeDotStyle(readDesignTokenValue("safetyStates.approvalRequired"))} />
              DEV
            </span>
          ) : null}
          <span style={buildBadgeStyle("neutral")} data-component="andromeda-badge-projects">
            <span style={buildBadgeDotStyle(readDesignTokenValue("appChrome.textSecondary"))} />
            {projectCount} project{projectCount === 1 ? "" : "s"}
          </span>
          <span style={buildBadgeStyle("ready")} data-component="andromeda-badge-selected">
            <span style={buildBadgeDotStyle(readDesignTokenValue("appChrome.statusReadyText"))} />
            {selectedCount} active
          </span>
          <span style={buildBadgeStyle("neutral")} data-component="andromeda-badge-cost">
            <span style={buildBadgeDotStyle(readDesignTokenValue("usageHeat.warmTrace"))} />
            {aggregateCostFormatted} 30d
          </span>
          <button
            type="button"
            data-action="refresh-catalog"
            aria-label="Refresh project metadata"
            tabIndex={0}
            style={buildPrimaryButtonStyle()}
            onClick={() => {
              void handleRefresh();
            }}
          >
            Refresh metadata
          </button>
        </div>
      </header>
      {banner}
      {viewMode === "project" && selectedProjectId !== null ? (
        <ProjectViewHost
          projectId={selectedProjectId}
          projectStars={stars}
          layoutMode="full"
          onBack={handleBackToGalaxy}
        />
      ) : (
      <div data-component="andromeda-main-grid" style={buildMainGridStyle()}>
        <div
          data-component="andromeda-galaxy-container"
          style={{
            ...buildCanvasContainerStyle(),
            ...buildCanvasTransitionStyle(transitionActive)
          }}
        >
          {workflowAtlasActive ? (
            <WorkflowAtlas3DViewport
              input={workflowAtlasInput}
              layoutMode={workflowAtlasLayoutMode}
              positionOverrides={workflowAtlasPositions}
              resetKey={workflowAtlasResetKey}
              focusNodeId={workflowAtlasSelection?.id ?? null}
              focusKey={workflowAtlasFocusKey}
              onSelectionChange={setWorkflowAtlasSelection}
              onPositionsChanged={setWorkflowAtlasPositions}
            />
          ) : (
            <>
              <LayoutAdjusterPanel
                settings={layoutSettings}
                onChange={setLayoutSettings}
              />
              <canvas
                ref={canvasRef}
                id={GALAXY_CANVAS_ID}
                data-component="andromeda-galaxy-canvas"
                role="img"
                aria-roledescription={GALAXY_CANVAS_ARIA_ROLE_DESCRIPTION}
                aria-label="Project galaxy"
                style={buildCanvasElementStyle()}
              />
              <div
                data-component="andromeda-galaxy-labels"
                aria-hidden="true"
                style={{
                  position: "absolute",
                  inset: 0,
                  pointerEvents: "none",
                  overflow: "hidden"
                }}
              >
                {starLabels.map((label) => {
                  if (!label.visible) {
                    return null;
                  }
                  const activity = activityByProjectId.get(label.starId);
                  return (
                    <div
                      key={label.starId}
                      data-star-label-id={label.starId}
                      style={buildGalaxyLabelStyle(label)}
                    >
                      <span>{label.name}</span>
                      {activity !== undefined && activity.activeNodeCount > 0 ? (
                        <span style={buildGalaxyActivityChipStyle(activity)}>
                          {activity.activeNodeCount} active
                        </span>
                      ) : null}
                    </div>
                  );
                })}
              </div>
            </>
          )}
        </div>
        <aside
          data-component="andromeda-side-panel"
          aria-label="Catalog and observatory side panel"
          tabIndex={0}
          style={buildSidePanelStyle()}
        >
          <div data-component="andromeda-tab-row" style={buildTabRowStyle()}>
            {SIDEBAR_TABS.map((tab) => {
              const isActive = tab === activeTab;
              return (
                <TermTooltip key={tab} term={`tab:${tab}` as const}>
                  <button
                    type="button"
                    data-tab={tab}
                    data-active={isActive}
                    onClick={() => {
                      handleSelectSidebarTab(tab);
                    }}
                    style={buildTabButtonStyle(isActive)}
                  >
                    {tab}
                  </button>
                </TermTooltip>
              );
            })}
          </div>
          {activeTab === "catalog" ? (
            <div style={buildSectionBodyStyle()}>
              {dormantCount > 0 ? (
                <div data-component="andromeda-catalog-controls" style={buildCatalogControlRowStyle()}>
                  <button
                    type="button"
                    data-action="toggle-dormant-projects"
                    aria-pressed={showDormantProjects}
                    style={buildCatalogToggleButtonStyle(showDormantProjects)}
                    onClick={() => {
                      setShowDormantProjects((current) => !current);
                    }}
                  >
                    {showDormantProjects ? "Hide dormant" : `Show dormant (${dormantCount})`}
                  </button>
                </div>
              ) : null}
              {stars.length === 0 ? (
                <p style={{ ...buildProjectMetaStyle(), padding: "8px 4px" }}>
                  No projects scanned yet. Click &quot;Refresh metadata&quot; to populate.
                </p>
              ) : catalogSections.visibleStars.length === 0 ? (
                <p style={{ ...buildProjectMetaStyle(), padding: "8px 4px" }}>
                  No active projects. Show dormant projects to restore or activate scanned projects.
                </p>
              ) : (
                <ul
                  data-component="andromeda-project-list"
                  style={{ ...buildProjectListStyle(), listStyle: "none", margin: 0, padding: 0 }}
                >
                  {catalogSections.visibleStars.map((star) => {
                    const entry = star.catalogEntry;
                    const isActive = projectIsActive(entry);
                    const stackTokens = entry.stack.languages.slice(0, 3).join(" / ");
                    const locFormatted = entry.metrics.linesOfCode.toLocaleString();
                    const projectMeta = (
                      <>
                        {stackTokens || "unknown stack"} / {locFormatted} LOC /{" "}
                        <TermTooltip
                          term={`lifecycle:${entry.lifecycle}` as const}
                          placement="top"
                        >
                          <span
                            style={{ textDecoration: "underline dotted", cursor: "help" }}
                          >
                            {entry.lifecycle}
                          </span>
                        </TermTooltip>
                      </>
                    );
                    return (
                      <li
                        key={entry.id}
                        style={buildProjectItemStyle(isActive)}
                        data-project-id={entry.id}
                        data-lifecycle={entry.lifecycle}
                      >
                        {isActive ? (
                          <button
                            type="button"
                            data-action="select-catalog-project"
                            aria-label={`Select ${entry.name} in the galaxy`}
                            style={buildProjectSelectButtonStyle(true)}
                            onClick={() => {
                              setComposerStarId(entry.id);
                            }}
                          >
                            <span style={buildProjectTextColumnStyle()}>
                              <span style={buildProjectNameStyle()}>{entry.name}</span>
                              <span style={buildProjectMetaStyle()}>{projectMeta}</span>
                            </span>
                          </button>
                        ) : (
                          <span style={{ ...buildProjectTextColumnStyle(), flexGrow: 1 }}>
                            <span style={buildProjectNameStyle()}>{entry.name}</span>
                            <span style={buildProjectMetaStyle()}>{projectMeta}</span>
                          </span>
                        )}
                        <button
                          type="button"
                          data-action={isActive ? "remove-project-from-view" : "restore-project-to-view"}
                          data-project-id={entry.id}
                          aria-label={
                            isActive
                              ? `Remove ${entry.name} from the galaxy view`
                              : `Restore ${entry.name} to the galaxy view`
                          }
                          title={isActive ? "Remove from galaxy view" : "Restore to galaxy view"}
                          style={buildProjectLifecycleButtonStyle()}
                          onClick={() => {
                            if (isActive) {
                              void handleRemoveProjectFromView(entry.id);
                              return;
                            }
                            void handleRestoreProjectToView(entry.id);
                          }}
                        >
                          {isActive ? "Remove" : "Restore"}
                        </button>
                      </li>
                    );
                  })}
                </ul>
              )}
            </div>
          ) : null}
          {activeTab === "operations" ? (
            <div style={buildSectionBodyStyle()}>
              <OperationsWorkspace
                composerStarId={composerStarId}
                stars={stars}
                catalogRoot={catalogRoot}
                onOpenProjectObservatory={beginProjectTransition}
                onWorkflowAtlasInputChange={handleWorkflowAtlasInputChange}
                workflowAtlas={{
                  active: workflowAtlasActive,
                  input: workflowAtlasInput,
                  layoutMode: workflowAtlasLayoutMode,
                  selection: workflowAtlasSelection,
                  positionCount: workflowAtlasPositions.length,
                  onOpen: handleOpenWorkflowAtlas,
                  onClose: handleCloseWorkflowAtlas,
                  onLayoutModeChange: handleWorkflowAtlasLayoutModeChange,
                  onResetPositions: handleResetWorkflowAtlasPositions,
                  onFocusSelection: handleFocusWorkflowAtlasSelection
                }}
              />
            </div>
          ) : null}
          {activeTab === "atlas" ? (
            <div style={buildSectionBodyStyle()}>
              <WorkflowAtlas3DControls
                input={workflowAtlasInput}
                layoutMode={workflowAtlasLayoutMode}
                selection={workflowAtlasSelection}
                positionCount={workflowAtlasPositions.length}
                onLayoutModeChange={handleWorkflowAtlasLayoutModeChange}
                onResetPositions={handleResetWorkflowAtlasPositions}
                onFocusSelection={handleFocusWorkflowAtlasSelection}
                onClose={handleCloseWorkflowAtlas}
              />
            </div>
          ) : null}
          {activeTab === "observatory" ? (
            <div style={buildSectionBodyStyle()}>
              <ObservatoryShell view="model-mix" filter={{}} dataset={dataset} />
            </div>
          ) : null}
        </aside>
      </div>
      )}
      {transitionActive ? <ProjectTransitionOverlay /> : null}
      <footer data-component="andromeda-footer" style={buildFooterStyle()}>
        <span data-component="andromeda-footer-status">
          {projectCount > 0 ? "scene · live" : "scene · idle"}
        </span>
        <span data-component="andromeda-footer-clock">
          {new Date(dataset.lastUpdatedAt).getTime() === 0
            ? "observatory · awaiting first sample"
            : `observatory · refreshed ${new Date(dataset.lastUpdatedAt).toLocaleTimeString()}`}
        </span>
      </footer>
    </div>
  );
}

export function App(props: AppProps = {}): ReactElement {
  const probe = useMemo<Webgl2SupportProbe>(
    () => props.probe ?? new DefaultWebgl2SupportProbe(),
    [props.probe]
  );
  const sceneFactory = useMemo<() => GalaxyScene>(
    () => props.sceneFactory ?? (() => new DefaultGalaxyScene()),
    [props.sceneFactory]
  );
  const catalogRoot = props.catalogRoot ?? DEFAULT_CATALOG_ROOT;
  const usageIntervalMs = props.usageIntervalMs ?? USAGE_REFRESH_INTERVAL_MS;

  const [probeState, setProbeState] = useState<ProbeState>({
    phase: PROBE_PHASE_LOADING,
    report: null
  });

  // Boot-time accessibility self-check: warn (don't fail) if the primary
  // text/surface contrast pair drops below WCAG AA. Tokens stay frozen.
  useEffect(() => {
    verifyAppChromeContrastAtBoot();
  }, []);

  // WebGL2 probe is synchronous (returns a Webgl2SupportReport directly).
  // No async/await needed — read the report once on mount and route.
  useEffect(() => {
    try {
      const report = probe.probe();
      if (report.status === "supported") {
        setProbeState({ phase: PROBE_PHASE_SUCCESS, report });
      } else {
        setProbeState({ phase: PROBE_PHASE_FAILURE, report });
      }
    } catch (probeError: unknown) {
      const message = probeError instanceof Error ? probeError.message : String(probeError);
      setProbeState({
        phase: PROBE_PHASE_FAILURE,
        report: {
          status: "init-failure",
          reason: `Probe threw before completing: ${message}`,
          extensions: [],
          maxTextureSize: 0,
          maxRenderbufferSize: 0,
          probedAt: new Date().toISOString()
        }
      });
    }
  }, [probe]);

  return renderProbePhase({
    probeState,
    catalogRoot,
    usageIntervalMs,
    sceneFactory
  });
}

/**
 * Pure router from a `ProbeState` to the top-level renderable element. Split
 * out of `App` so unit tests can invoke each branch directly without driving
 * the asynchronous probe pipeline through hooks.
 */
export function renderProbePhase(input: {
  readonly probeState: ProbeState;
  readonly catalogRoot: string;
  readonly usageIntervalMs: number;
  readonly sceneFactory: () => GalaxyScene;
}): ReactElement {
  const { probeState, catalogRoot, usageIntervalMs, sceneFactory } = input;

  if (probeState.phase === PROBE_PHASE_LOADING) {
    return (
      <div data-component="andromeda-probe-loading" role="status" style={buildLoadingStyle()}>
        Probing WebGL2 support...
      </div>
    );
  }

  if (probeState.phase === PROBE_PHASE_FAILURE) {
    if (probeState.report === null) {
      // Defensive — phase=failure must always carry a report.
      return (
        <div data-component="andromeda-probe-loading" role="status" style={buildLoadingStyle()}>
          WebGL2 probe failed without a report.
        </div>
      );
    }
    return <Webgl2DiagnosticScreen report={probeState.report} />;
  }

  return (
    <MainShellWithOnboarding
      catalogRoot={catalogRoot}
      usageIntervalMs={usageIntervalMs}
      sceneFactory={sceneFactory}
    />
  );
}
