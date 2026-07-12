import {
  DEFAULT_BACKDROP_SETTINGS,
  DEFAULT_DECORATION_SETTINGS,
  mergeBackdropSettings,
  type BackdropSettings,
  type DecorationSettings
} from "@andromeda/renderer";

export type CurveMode = "linear" | "sqrt" | "cbrt" | "log2" | "log10" | "power";

export const CURVE_MODES: readonly CurveMode[] = [
  "linear",
  "sqrt",
  "cbrt",
  "log2",
  "log10",
  "power"
];

export interface AxisSettings {
  readonly mode: CurveMode;
  readonly powerExponent: number;
  readonly min: number;
  readonly max: number;
  readonly multiplier: number;
}

export interface RingAxisSettings extends AxisSettings {
  readonly baseOffset: number;
}

export interface LayoutSettings {
  readonly size: AxisSettings;
  readonly ringDistance: RingAxisSettings;
  readonly decorations: DecorationSettings;
  readonly backdrop: BackdropSettings;
}

export const DEFAULT_SIZE_AXIS: AxisSettings = {
  mode: "log10",
  powerExponent: 0.5,
  min: 2,
  max: 8,
  multiplier: 1.6
};

export const DEFAULT_RING_DISTANCE_AXIS: RingAxisSettings = {
  mode: "log10",
  powerExponent: 0.5,
  min: 90,
  max: 280,
  multiplier: 38,
  baseOffset: 80
};

export const DEFAULT_LAYOUT_SETTINGS: LayoutSettings = {
  size: DEFAULT_SIZE_AXIS,
  ringDistance: DEFAULT_RING_DISTANCE_AXIS,
  decorations: DEFAULT_DECORATION_SETTINGS,
  backdrop: DEFAULT_BACKDROP_SETTINGS
};

/**
 * Each curve's normalizer is tuned so a 1k-LOC project lands near the same
 * raw output (~3.0) the original log10 formula produced. With the default
 * multiplier 1.6 that lands at ~4.8, matching the pre-adjuster look. Power
 * mode is intentionally un-normalized — the user is choosing an arbitrary
 * exponent and can dial multiplier + min/max from the live preview.
 */
export function rawCurveValue(loc: number, mode: CurveMode, exponent: number): number {
  const safeLoc = loc > 0 ? loc : 0;
  switch (mode) {
    case "linear":
      return safeLoc * 0.003;
    case "sqrt":
      return Math.sqrt(safeLoc + 1) * 0.0948;
    case "cbrt":
      return Math.cbrt(safeLoc + 1) * 0.3;
    case "log2":
      return Math.log2(safeLoc + 10) * 0.301;
    case "log10":
      return Math.log10(safeLoc + 10);
    case "power":
      return Math.pow(safeLoc + 1, exponent);
  }
}

function clamp(value: number, min: number, max: number): number {
  if (!Number.isFinite(value)) {
    return min;
  }
  if (value < min) return min;
  if (value > max) return max;
  return value;
}

export function applySizeCurve(loc: number, axis: AxisSettings): number {
  const raw = rawCurveValue(loc, axis.mode, axis.powerExponent);
  return clamp(raw * axis.multiplier, axis.min, axis.max);
}

export function applyRingCurve(loc: number, axis: RingAxisSettings): number {
  const raw = rawCurveValue(loc, axis.mode, axis.powerExponent);
  return clamp(axis.baseOffset + raw * axis.multiplier, axis.min, axis.max);
}

const STORAGE_KEY = "andromeda-mono.layout.v1";

interface PersistedLayoutShape {
  size?: Partial<AxisSettings>;
  ringDistance?: Partial<RingAxisSettings>;
  decorations?: Partial<DecorationSettings>;
  backdrop?: Partial<BackdropSettings>;
}

function isCurveMode(value: unknown): value is CurveMode {
  return typeof value === "string" && (CURVE_MODES as readonly string[]).includes(value);
}

function asNumber(value: unknown, fallback: number): number {
  return typeof value === "number" && Number.isFinite(value) ? value : fallback;
}

function mergeAxis(stored: Partial<AxisSettings> | undefined, fallback: AxisSettings): AxisSettings {
  if (stored === undefined) {
    return fallback;
  }
  return {
    mode: isCurveMode(stored.mode) ? stored.mode : fallback.mode,
    powerExponent: asNumber(stored.powerExponent, fallback.powerExponent),
    min: asNumber(stored.min, fallback.min),
    max: asNumber(stored.max, fallback.max),
    multiplier: asNumber(stored.multiplier, fallback.multiplier)
  };
}

function mergeRingAxis(
  stored: Partial<RingAxisSettings> | undefined,
  fallback: RingAxisSettings
): RingAxisSettings {
  const baseAxis = mergeAxis(stored, fallback);
  return {
    ...baseAxis,
    baseOffset: asNumber(stored?.baseOffset, fallback.baseOffset)
  };
}

function mergeDecorations(
  stored: Partial<DecorationSettings> | undefined,
  fallback: DecorationSettings
): DecorationSettings {
  if (stored === undefined) {
    return fallback;
  }
  return {
    homePlanetRadiusMultiplier: asNumber(
      stored.homePlanetRadiusMultiplier,
      fallback.homePlanetRadiusMultiplier
    ),
    haloShellMultiplier: asNumber(stored.haloShellMultiplier, fallback.haloShellMultiplier),
    haloRingInnerMultiplier: asNumber(stored.haloRingInnerMultiplier, fallback.haloRingInnerMultiplier),
    haloRingOuterMultiplier: asNumber(stored.haloRingOuterMultiplier, fallback.haloRingOuterMultiplier),
    shipSizeMultiplier: asNumber(stored.shipSizeMultiplier, fallback.shipSizeMultiplier),
    shipSizeFloor: asNumber(stored.shipSizeFloor, fallback.shipSizeFloor),
    shipOrbitBaseMultiplier: asNumber(stored.shipOrbitBaseMultiplier, fallback.shipOrbitBaseMultiplier),
    shipOrbitIndexStep: asNumber(stored.shipOrbitIndexStep, fallback.shipOrbitIndexStep),
    labelOffsetMultiplier: asNumber(stored.labelOffsetMultiplier, fallback.labelOffsetMultiplier),
    focusTargetRadiusRatio: asNumber(stored.focusTargetRadiusRatio, fallback.focusTargetRadiusRatio)
  };
}

export function loadLayoutSettings(): LayoutSettings {
  if (typeof window === "undefined" || typeof window.localStorage === "undefined") {
    return DEFAULT_LAYOUT_SETTINGS;
  }
  try {
    const raw = window.localStorage.getItem(STORAGE_KEY);
    if (raw === null) {
      return DEFAULT_LAYOUT_SETTINGS;
    }
    const parsed = JSON.parse(raw) as PersistedLayoutShape;
    return {
      size: mergeAxis(parsed.size, DEFAULT_SIZE_AXIS),
      ringDistance: mergeRingAxis(parsed.ringDistance, DEFAULT_RING_DISTANCE_AXIS),
      decorations: mergeDecorations(parsed.decorations, DEFAULT_DECORATION_SETTINGS),
      backdrop: mergeBackdropSettings(parsed.backdrop, DEFAULT_BACKDROP_SETTINGS)
    };
  } catch {
    return DEFAULT_LAYOUT_SETTINGS;
  }
}

export function saveLayoutSettings(settings: LayoutSettings): void {
  if (typeof window === "undefined" || typeof window.localStorage === "undefined") {
    return;
  }
  try {
    window.localStorage.setItem(STORAGE_KEY, JSON.stringify(settings));
  } catch {
    // Quota exceeded / private mode — fail silent, settings will reset on reload.
  }
}
