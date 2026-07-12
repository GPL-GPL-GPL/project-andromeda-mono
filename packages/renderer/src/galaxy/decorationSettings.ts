/**
 * Per-instance decoration multipliers consumed by `DefaultGalaxyScene` to
 * scale home, halo, ship, label, and focus geometry relative to scene
 * anchors. App.tsx pushes these into the scene via `setDecorationSettings`
 * whenever the layout adjuster panel emits a change. Defaults match the
 * constants the scene shipped with before the adjuster existed.
 */
export interface DecorationSettings {
  readonly homePlanetRadiusMultiplier: number;
  readonly haloShellMultiplier: number;
  readonly haloRingInnerMultiplier: number;
  readonly haloRingOuterMultiplier: number;
  readonly shipSizeMultiplier: number;
  readonly shipSizeFloor: number;
  readonly shipOrbitBaseMultiplier: number;
  readonly shipOrbitIndexStep: number;
  readonly labelOffsetMultiplier: number;
  readonly focusTargetRadiusRatio: number;
}

export const DEFAULT_DECORATION_SETTINGS: DecorationSettings = {
  homePlanetRadiusMultiplier: 1,
  haloShellMultiplier: 1.55,
  haloRingInnerMultiplier: 1.7,
  haloRingOuterMultiplier: 2.05,
  shipSizeMultiplier: 0.18,
  shipSizeFloor: 0.6,
  shipOrbitBaseMultiplier: 2.2,
  shipOrbitIndexStep: 0.4,
  labelOffsetMultiplier: 1.4,
  focusTargetRadiusRatio: 0.18
};
