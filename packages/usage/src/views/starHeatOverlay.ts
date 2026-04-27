import { createElement, type ReactElement } from "react";
import {
  Color,
  Mesh,
  MeshBasicMaterial,
  Object3D,
  RingGeometry,
  type BufferGeometry,
  type Material
} from "three";

import { getColorDesignToken, readDesignTokenValue } from "@andromeda/shared/design/tokens";
import type {
  GalaxyPosition,
  ProjectStar,
  ProjectStarOverlay
} from "@andromeda/shared/domain/types";

import { heatThresholds, heatTierTokenPaths, type HeatTier } from "./types";

/**
 * Payload accepted by `UsageOverlayRenderer.render`. Mirrored locally instead
 * of imported from `@andromeda/renderer` so the usage package stays
 * self-contained — the renderer track defines an identically-shaped type
 * that this duck-typed interface is structurally compatible with.
 */
export interface UsageOverlayPayload {
  readonly overlay: ProjectStarOverlay & { readonly kind: "usage" };
  readonly anchorPosition: GalaxyPosition;
  readonly heatColorTokenPath: string;
  readonly heatLevel?: "cool" | "warm" | "hot";
}

/**
 * Renderer interface for usage-heat overlays. Mirrored locally to keep this
 * package free of `@andromeda/renderer` imports; the renderer track exposes
 * the same shape so a `StarHeatOverlayThree` can be dropped in there.
 */
export interface UsageOverlayRenderer {
  render(payload: UsageOverlayPayload): void;
  clear(overlayId: string): void;
}

export interface StarHeatOverlayProps {
  readonly projectId: string;
  readonly costUsd: number;
  readonly tier?: HeatTier;
}

/**
 * Pure logic port for classifying a project star into a heat tier and resolving
 * the matching design-token color. Shared between the renderer overlay and the
 * cost-trace chart so they stay visually coherent.
 */
export interface StarHeatOverlay {
  classify(costUsd: number): HeatTier;
  colorFor(tier: HeatTier): string;
}

export class DefaultStarHeatOverlay implements StarHeatOverlay {
  /**
   * Bucket boundaries are inclusive at the upper edge:
   *   cost <  warmAtUsd   -> "cool"
   *   cost >= warmAtUsd && cost < hotAtUsd -> "warm"
   *   cost >= hotAtUsd    -> "hot"
   */
  public classify(costUsd: number): HeatTier {
    if (costUsd >= heatThresholds.hotAtUsd) {
      return "hot";
    }
    if (costUsd >= heatThresholds.warmAtUsd) {
      return "warm";
    }
    return "cool";
  }

  public colorFor(tier: HeatTier): string {
    return readDesignTokenValue(heatTierTokenPaths[tier]);
  }
}

/**
 * React skeleton — Phase 2 will mount this on the project star realm. For now
 * it renders a minimal swatch + label so the component participates in the
 * compile + visual-token graph.
 */
export function StarHeatOverlayComponent(props: StarHeatOverlayProps): ReactElement {
  const overlay = new DefaultStarHeatOverlay();
  const tier = props.tier ?? overlay.classify(props.costUsd);
  const color = overlay.colorFor(tier);
  const labelColor = readDesignTokenValue("appChrome.textSecondary");
  const surfaceColor = readDesignTokenValue("appChrome.panelSurface");

  return createElement(
    "div",
    {
      role: "img",
      "aria-label": `Star heat overlay for ${props.projectId}`,
      "data-project-id": props.projectId,
      "data-heat-tier": tier,
      style: {
        display: "inline-flex",
        alignItems: "center",
        gap: "6px",
        backgroundColor: surfaceColor,
        padding: "4px 8px",
        borderRadius: "999px"
      }
    },
    createElement("span", {
      key: "swatch",
      style: {
        width: "10px",
        height: "10px",
        borderRadius: "999px",
        backgroundColor: color
      }
    }),
    createElement(
      "span",
      {
        key: "label",
        style: { color: labelColor, fontSize: "0.78rem" }
      },
      `${tier} ($${props.costUsd.toFixed(2)})`
    )
  );
}

/**
 * Three.js heat-ring overlay descriptor for projecting cost heat onto a
 * project star. Implements `UsageOverlayRenderer` so the Phase 2 renderer
 * can drive it via the standard overlay-payload route. A second method
 * (`updateForStar`) accepts a `ProjectStar` + a raw `costSpentUsd` value
 * directly, which is the shape used by the observatory dashboard.
 *
 * NOTE: `UsageOverlayRenderer.render` is `void`-returning; the Phase 2
 * renderer reads the underlying `Object3D` via `getOverlayObject(overlayId)`
 * after `render`, since the interface signature does not return geometry.
 */
export class StarHeatOverlayThree implements UsageOverlayRenderer {
  private readonly overlays = new Map<
    string,
    { readonly mesh: Mesh; readonly geometry: BufferGeometry; readonly material: Material }
  >();
  private readonly classifier = new DefaultStarHeatOverlay();

  public render(payload: UsageOverlayPayload): void {
    const overlayId = payload.overlay.id;
    this.disposeOverlay(overlayId);

    const colorHex = readDesignTokenValue(payload.heatColorTokenPath);
    const innerRadius = 1;
    const outerRadius = 1.4;
    const segments = 48;
    const geometry = new RingGeometry(innerRadius, outerRadius, segments);
    const material = new MeshBasicMaterial({
      color: new Color(colorHex),
      transparent: true,
      opacity: 0.8
    });
    const mesh = new Mesh(geometry, material);
    mesh.position.set(
      payload.anchorPosition.x,
      payload.anchorPosition.y,
      payload.anchorPosition.z
    );
    mesh.userData = { overlayId, kind: "usage" };
    this.overlays.set(overlayId, { mesh, geometry, material });
  }

  public clear(overlayId: string): void {
    this.disposeOverlay(overlayId);
  }

  /**
   * Updates (or creates) a heat ring projected onto the supplied
   * `ProjectStar`. The cost value is bucketed via the shared classifier so
   * the ring color matches the chart trace.
   */
  public updateForStar(star: ProjectStar, costSpentUsd: number): Object3D {
    const overlayId = `usage-heat-${star.catalogEntry.id}`;
    const tier = this.classifier.classify(costSpentUsd);
    const tokenPath = heatTierTokenPaths[tier];
    // Validate the token path resolves to a color before we wire it through.
    getColorDesignToken(tokenPath);
    this.render({
      overlay: { id: overlayId, kind: "usage", severity: "info" },
      anchorPosition: star.position,
      heatColorTokenPath: tokenPath
    });
    const record = this.overlays.get(overlayId);
    if (record === undefined) {
      throw new Error(`Star heat overlay was not registered for ${overlayId}`);
    }
    return record.mesh;
  }

  /**
   * Releases all GPU-backed geometry/material handles. Call when the
   * observatory unmounts or the renderer tears down.
   */
  public dispose(): void {
    for (const overlayId of [...this.overlays.keys()]) {
      this.disposeOverlay(overlayId);
    }
  }

  private disposeOverlay(overlayId: string): void {
    const record = this.overlays.get(overlayId);
    if (record === undefined) {
      return;
    }
    record.geometry.dispose();
    record.material.dispose();
    this.overlays.delete(overlayId);
  }
}
