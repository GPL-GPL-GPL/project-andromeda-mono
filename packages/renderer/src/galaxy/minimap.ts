import { createElement, type ReactElement } from "react";

import type { GalaxyPosition, ProjectStar } from "@andromeda/shared/domain/types";
import { readDesignTokenValue } from "@andromeda/shared/design/tokens";

export interface MinimapPin {
  readonly starId: string;
  readonly position: GalaxyPosition;
  readonly isSelected: boolean;
}

export interface MinimapState {
  readonly pins: readonly MinimapPin[];
  readonly hoveredStarId: string | null;
  readonly focusedStarId: string | null;
}

export interface Minimap {
  buildState(stars: readonly ProjectStar[], focusedStarId: string | null): MinimapState;
  projectToPlane(position: GalaxyPosition): { readonly u: number; readonly v: number };
}

export interface MinimapProjectionExtent {
  readonly halfWidth: number;
  readonly halfDepth: number;
}

const DEFAULT_PROJECTION_EXTENT: MinimapProjectionExtent = {
  halfWidth: 1024,
  halfDepth: 1024
};

export class DefaultMinimap implements Minimap {
  private readonly extent: MinimapProjectionExtent;

  public constructor(extent: MinimapProjectionExtent = DEFAULT_PROJECTION_EXTENT) {
    this.extent = extent;
  }

  public buildState(stars: readonly ProjectStar[], focusedStarId: string | null): MinimapState {
    const pins: MinimapPin[] = stars.map((star) => ({
      starId: star.catalogEntry.id,
      position: star.position,
      isSelected:
        focusedStarId !== null
          ? star.catalogEntry.id === focusedStarId
          : star.catalogEntry.lifecycle === "selected"
    }));

    return {
      pins,
      hoveredStarId: null,
      focusedStarId
    };
  }

  public projectToPlane(position: GalaxyPosition): { readonly u: number; readonly v: number } {
    const halfWidth = this.extent.halfWidth === 0 ? 1 : this.extent.halfWidth;
    const halfDepth = this.extent.halfDepth === 0 ? 1 : this.extent.halfDepth;
    const u = clampUnitInterval((position.x + halfWidth) / (2 * halfWidth));
    // Top-down: flip z so larger z values plot lower on the panel.
    const v = clampUnitInterval((halfDepth - position.z) / (2 * halfDepth));
    return { u, v };
  }
}

function clampUnitInterval(value: number): number {
  if (!Number.isFinite(value)) {
    return 0.5;
  }
  if (value < 0) {
    return 0;
  }
  if (value > 1) {
    return 1;
  }
  return value;
}

export interface MinimapPanelProps {
  readonly state: MinimapState;
  readonly onPinSelected: (starId: string) => void;
}

export function MinimapPanel(props: MinimapPanelProps): ReactElement {
  const { state, onPinSelected } = props;
  const borderColor = readDesignTokenValue("appChrome.panelBorder");
  const focusColor = readDesignTokenValue("appChrome.focusRing");
  const catalogFieldColor = readDesignTokenValue("galaxyRealms.projectCatalogField");
  const catalogGateColor = readDesignTokenValue("galaxyRealms.projectCatalogGate");
  const infrastructureColor = readDesignTokenValue("mechanicalWorlds.infrastructureWorldCore");
  const panelSurface = readDesignTokenValue("appChrome.panelSurface");
  const textPrimary = readDesignTokenValue("appChrome.textPrimary");

  const minimap = new DefaultMinimap();

  const pinNodes = state.pins.map((pin) => {
    const projected = minimap.projectToPlane(pin.position);
    const isFocused = state.focusedStarId === pin.starId;
    return createElement(
      "li",
      {
        key: pin.starId,
        "data-star-id": pin.starId,
        onClick: (): void => onPinSelected(pin.starId),
        style: {
          color: pin.isSelected || isFocused ? focusColor : catalogFieldColor,
          borderColor: pin.isSelected || isFocused ? catalogGateColor : infrastructureColor,
          borderStyle: "solid",
          borderWidth: "1px",
          listStyle: "none",
          position: "absolute",
          left: `${(projected.u * 100).toFixed(2)}%`,
          top: `${(projected.v * 100).toFixed(2)}%`,
          transform: "translate(-50%, -50%)",
          padding: "2px 4px",
          fontSize: "0.7rem",
          cursor: "pointer"
        }
      },
      pin.starId
    );
  });

  return createElement(
    "aside",
    {
      "aria-label": "Galaxy minimap",
      style: {
        position: "relative",
        backgroundColor: panelSurface,
        color: textPrimary,
        borderColor: borderColor,
        borderStyle: "solid",
        borderWidth: "1px",
        borderRadius: "8px",
        width: "240px",
        height: "240px",
        overflow: "hidden"
      }
    },
    createElement(
      "ul",
      {
        style: {
          position: "absolute",
          inset: 0,
          margin: 0,
          padding: 0,
          listStyle: "none"
        }
      },
      ...pinNodes
    )
  );
}
