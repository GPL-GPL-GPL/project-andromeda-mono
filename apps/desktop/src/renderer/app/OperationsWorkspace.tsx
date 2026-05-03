import { type CSSProperties, type ReactElement } from "react";

import type {
  WorkflowAtlas3dLayoutMode,
  WorkflowAtlas3dSceneInput,
  WorkflowAtlas3dSelection
} from "@andromeda/renderer";
import { readDesignTokenValue } from "@andromeda/shared/design/tokens";
import type { ProjectStar } from "@andromeda/shared/domain/types";

import { ExecutionRunsWorkspace } from "./ExecutionRunsWorkspace";
import { WorkflowAtlas3DControls } from "./WorkflowAtlas3DView";

export interface OperationsWorkflowAtlasState {
  readonly active: boolean;
  readonly input: WorkflowAtlas3dSceneInput;
  readonly layoutMode: WorkflowAtlas3dLayoutMode;
  readonly selection: WorkflowAtlas3dSelection | null;
  readonly positionCount: number;
  readonly onOpen: () => void;
  readonly onClose: () => void;
  readonly onLayoutModeChange: (mode: WorkflowAtlas3dLayoutMode) => void;
  readonly onResetPositions: () => void;
  readonly onFocusSelection: () => void;
}

export interface OperationsWorkspaceProps {
  readonly composerStarId: string | null;
  readonly stars: readonly ProjectStar[];
  readonly catalogRoot?: string;
  readonly onOpenProjectObservatory?: (projectId: string) => void;
  readonly onWorkflowAtlasInputChange?: (input: WorkflowAtlas3dSceneInput | null) => void;
  readonly workflowAtlas?: OperationsWorkflowAtlasState;
}

export function OperationsWorkspace(props: OperationsWorkspaceProps): ReactElement {
  const atlasState = props.workflowAtlas;
  const atlasActive = atlasState?.active === true;
  return (
    <div data-component="andromeda-operations-workspace" style={buildWorkspaceStyle()}>
      <div data-component="andromeda-operations-subview-toggle" style={buildToggleRowStyle()}>
        <button
          type="button"
          data-action="operations-show-runs"
          aria-pressed={!atlasActive}
          style={buildToggleButtonStyle(!atlasActive)}
          onClick={atlasState?.onClose}
        >
          Runs
        </button>
        <button
          type="button"
          data-action="operations-show-workflow-atlas"
          aria-pressed={atlasActive}
          style={buildToggleButtonStyle(atlasActive)}
          onClick={atlasState?.onOpen}
        >
          Atlas 3D
        </button>
      </div>
      {atlasActive && atlasState !== undefined ? (
        <WorkflowAtlas3DControls
          input={atlasState.input}
          layoutMode={atlasState.layoutMode}
          selection={atlasState.selection}
          positionCount={atlasState.positionCount}
          onLayoutModeChange={atlasState.onLayoutModeChange}
          onResetPositions={atlasState.onResetPositions}
          onFocusSelection={atlasState.onFocusSelection}
          onClose={atlasState.onClose}
        />
      ) : (
        <ExecutionRunsWorkspace
          catalog={props.stars.map((star) => star.catalogEntry)}
          composerStarId={props.composerStarId}
          {...(props.catalogRoot !== undefined ? { catalogRoot: props.catalogRoot } : {})}
          {...(props.onOpenProjectObservatory !== undefined
            ? { onOpenProjectObservatory: props.onOpenProjectObservatory }
            : {})}
          {...(props.onWorkflowAtlasInputChange !== undefined
            ? { onWorkflowAtlasInputChange: props.onWorkflowAtlasInputChange }
            : {})}
        />
      )}
    </div>
  );
}

function buildWorkspaceStyle(): CSSProperties {
  return {
    display: "grid",
    gap: "12px",
    minWidth: 0
  };
}

function buildToggleRowStyle(): CSSProperties {
  return {
    display: "grid",
    gridTemplateColumns: "repeat(2, minmax(0, 1fr))",
    gap: "8px",
    padding: "4px",
    border: `1px solid ${readDesignTokenValue("appChrome.panelBorder")}`,
    borderRadius: "8px",
    backgroundColor: readDesignTokenValue("appChrome.panelSurface")
  };
}

function buildToggleButtonStyle(active: boolean): CSSProperties {
  return {
    minHeight: "32px",
    border: `1px solid ${
      active
        ? readDesignTokenValue("appChrome.focusRing")
        : readDesignTokenValue("appChrome.panelBorder")
    }`,
    borderRadius: "6px",
    backgroundColor: active
      ? readDesignTokenValue("appChrome.controlSurfaceHover")
      : readDesignTokenValue("appChrome.controlSurface"),
    color: readDesignTokenValue("appChrome.textPrimary"),
    fontSize: "0.74rem",
    fontWeight: 650,
    cursor: "pointer"
  };
}
