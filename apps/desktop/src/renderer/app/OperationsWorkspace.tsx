import { type CSSProperties, type ReactElement } from "react";

import { readDesignTokenValue } from "@andromeda/shared/design/tokens";
import type { Mission, ProjectStar } from "@andromeda/shared/domain/types";

import { ExecutionRunsWorkspace } from "./ExecutionRunsWorkspace";
import { FleetsTab } from "./FleetsTab";
import { MissionsTab } from "./MissionsTab";
import { TermTooltip } from "./TermTooltip";
import type { AndromedaTermKey } from "./terminology";

const OPERATIONS_WORKSPACE_VIEWS = ["runs", "missions", "fleets"] as const;

export type OperationsWorkspaceView = (typeof OPERATIONS_WORKSPACE_VIEWS)[number];

export const DEFAULT_OPERATIONS_WORKSPACE_VIEW: OperationsWorkspaceView = "runs";

const OPERATIONS_WORKSPACE_VIEW_TERMS = {
  missions: "tab:missions",
  fleets: "tab:fleets",
  runs: "tab:runs"
} as const satisfies Readonly<Record<OperationsWorkspaceView, AndromedaTermKey>>;

const OPERATIONS_WORKSPACE_VIEW_LABELS = {
  missions: "Missions",
  fleets: "Fleets",
  runs: "Runs"
} as const satisfies Readonly<Record<OperationsWorkspaceView, string>>;

const OPERATIONS_WORKSPACE_VIEW_ARIA_LABELS = {
  missions: "Missions compatibility view",
  fleets: "Fleets compatibility view",
  runs: "Runs view, default operations view"
} as const satisfies Readonly<Record<OperationsWorkspaceView, string>>;

const OPERATIONS_WORKSPACE_VIEW_TITLES = {
  missions: "Missions compatibility view",
  fleets: "Fleets compatibility view",
  runs: "Default operations view"
} as const satisfies Readonly<Record<OperationsWorkspaceView, string>>;

function isCompatibilityView(view: OperationsWorkspaceView): boolean {
  return view === "missions" || view === "fleets";
}

export interface OperationsWorkspaceProps {
  readonly composerStarId: string | null;
  readonly stars: readonly ProjectStar[];
  readonly view: OperationsWorkspaceView;
  readonly onViewChange: (view: OperationsWorkspaceView) => void;
  readonly onMissionsChanged: (missions: readonly Mission[]) => void;
}

export function OperationsWorkspace(props: OperationsWorkspaceProps): ReactElement {
  return (
    <div data-component="andromeda-operations-workspace" style={ROOT_STYLE}>
      <div role="tablist" aria-label="Operations view" style={VIEW_SWITCHER_STYLE}>
        {OPERATIONS_WORKSPACE_VIEWS.map((view) => {
          const active = props.view === view;
          const compatibility = isCompatibilityView(view);
          return (
            <TermTooltip key={view} term={OPERATIONS_WORKSPACE_VIEW_TERMS[view]}>
              <button
                type="button"
                role="tab"
                aria-selected={active}
                aria-label={OPERATIONS_WORKSPACE_VIEW_ARIA_LABELS[view]}
                data-view={view}
                data-active={active}
                data-default-view={view === DEFAULT_OPERATIONS_WORKSPACE_VIEW}
                data-compatibility-view={compatibility}
                title={OPERATIONS_WORKSPACE_VIEW_TITLES[view]}
                style={buildViewButtonStyle(active, compatibility)}
                onClick={() => {
                  props.onViewChange(view);
                }}
              >
                <span style={VIEW_BUTTON_CONTENT_STYLE}>
                  <span>{OPERATIONS_WORKSPACE_VIEW_LABELS[view]}</span>
                  {compatibility ? (
                    <span
                      data-component="andromeda-operations-compatibility-badge"
                      style={buildCompatibilityBadgeStyle(active)}
                    >
                      compat
                    </span>
                  ) : null}
                </span>
              </button>
            </TermTooltip>
          );
        })}
      </div>
      {props.view === "missions" ? (
        <MissionsTab
          composerStarId={props.composerStarId}
          stars={props.stars}
          onMissionsChanged={props.onMissionsChanged}
        />
      ) : null}
      {props.view === "fleets" ? (
        <FleetsTab
          catalog={props.stars.map((star) => star.catalogEntry)}
          composerStarId={props.composerStarId}
        />
      ) : null}
      {props.view === "runs" ? <ExecutionRunsWorkspace /> : null}
    </div>
  );
}

const ROOT_STYLE: CSSProperties = {
  display: "flex",
  flexDirection: "column",
  gap: "12px"
};

const VIEW_SWITCHER_STYLE: CSSProperties = {
  display: "grid",
  gridTemplateColumns: "repeat(3, minmax(0, 1fr))",
  gap: "4px",
  padding: "4px",
  borderColor: readDesignTokenValue("appChrome.panelBorder"),
  borderStyle: "solid",
  borderWidth: "1px",
  borderRadius: "8px",
  backgroundColor: readDesignTokenValue("appChrome.controlSurface")
};

const VIEW_BUTTON_CONTENT_STYLE: CSSProperties = {
  display: "flex",
  alignItems: "center",
  justifyContent: "center",
  gap: "6px",
  minWidth: 0
};

function buildViewButtonStyle(active: boolean, compatibility: boolean): CSSProperties {
  return {
    width: "100%",
    minHeight: "32px",
    borderRadius: "6px",
    borderStyle: compatibility && !active ? "dashed" : "solid",
    borderWidth: "1px",
    borderColor: active
      ? readDesignTokenValue("appChrome.focusRing")
      : readDesignTokenValue("appChrome.panelBorder"),
    backgroundColor: active
      ? readDesignTokenValue("appChrome.statusReadySurface")
      : readDesignTokenValue("appChrome.panelSurface"),
    color: active
      ? readDesignTokenValue("appChrome.statusReadyText")
      : readDesignTokenValue("appChrome.textSecondary"),
    cursor: "pointer",
    fontSize: "0.78rem",
    fontWeight: 700,
    letterSpacing: "0.04em",
    textTransform: "uppercase"
  };
}

function buildCompatibilityBadgeStyle(active: boolean): CSSProperties {
  return {
    display: "inline-flex",
    alignItems: "center",
    justifyContent: "center",
    minHeight: "16px",
    paddingLeft: "5px",
    paddingRight: "5px",
    borderRadius: "4px",
    borderColor: active
      ? readDesignTokenValue("appChrome.focusRing")
      : readDesignTokenValue("appChrome.panelBorder"),
    borderStyle: "solid",
    borderWidth: "1px",
    backgroundColor: active
      ? readDesignTokenValue("appChrome.statusReadySurface")
      : readDesignTokenValue("appChrome.controlSurface"),
    color: active
      ? readDesignTokenValue("appChrome.statusReadyText")
      : readDesignTokenValue("appChrome.textSecondary"),
    fontSize: "0.56rem",
    fontWeight: 700,
    lineHeight: 1,
    letterSpacing: "0.04em",
    textTransform: "uppercase"
  };
}
