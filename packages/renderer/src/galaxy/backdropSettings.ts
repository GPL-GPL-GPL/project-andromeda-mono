export interface BackdropSettings {
  readonly enabled: boolean;
  readonly starCount: number;
  readonly brightness: number;
  readonly accentRatio: number;
  readonly accentBrightness: number;
  readonly distancePadding: number;
  readonly depthMultiplier: number;
  readonly parallaxStrength: number;
  readonly seed: number;
}

export const DEFAULT_BACKDROP_SETTINGS: BackdropSettings = {
  enabled: true,
  starCount: 900,
  brightness: 0.72,
  accentRatio: 0.08,
  accentBrightness: 1.25,
  distancePadding: 240,
  depthMultiplier: 1.35,
  parallaxStrength: 0.18,
  seed: 1337
};

export const BACKDROP_SETTING_LIMITS = {
  starCount: { min: 0, max: 3000 },
  brightness: { min: 0, max: 2 },
  accentRatio: { min: 0, max: 0.4 },
  accentBrightness: { min: 0, max: 3 },
  distancePadding: { min: 0, max: 1200 },
  depthMultiplier: { min: 1, max: 3 },
  parallaxStrength: { min: 0, max: 1 }
} as const;

function finiteNumber(value: number, fallback: number): number {
  return Number.isFinite(value) ? value : fallback;
}

function clamp(value: number, min: number, max: number): number {
  const finite = finiteNumber(value, min);
  if (finite < min) return min;
  if (finite > max) return max;
  return finite;
}

function clampInteger(value: number, min: number, max: number): number {
  return Math.round(clamp(value, min, max));
}

export function normalizeBackdropSettings(settings: BackdropSettings): BackdropSettings {
  return {
    enabled: settings.enabled,
    starCount: clampInteger(
      settings.starCount,
      BACKDROP_SETTING_LIMITS.starCount.min,
      BACKDROP_SETTING_LIMITS.starCount.max
    ),
    brightness: clamp(
      settings.brightness,
      BACKDROP_SETTING_LIMITS.brightness.min,
      BACKDROP_SETTING_LIMITS.brightness.max
    ),
    accentRatio: clamp(
      settings.accentRatio,
      BACKDROP_SETTING_LIMITS.accentRatio.min,
      BACKDROP_SETTING_LIMITS.accentRatio.max
    ),
    accentBrightness: clamp(
      settings.accentBrightness,
      BACKDROP_SETTING_LIMITS.accentBrightness.min,
      BACKDROP_SETTING_LIMITS.accentBrightness.max
    ),
    distancePadding: clamp(
      settings.distancePadding,
      BACKDROP_SETTING_LIMITS.distancePadding.min,
      BACKDROP_SETTING_LIMITS.distancePadding.max
    ),
    depthMultiplier: clamp(
      settings.depthMultiplier,
      BACKDROP_SETTING_LIMITS.depthMultiplier.min,
      BACKDROP_SETTING_LIMITS.depthMultiplier.max
    ),
    parallaxStrength: clamp(
      settings.parallaxStrength,
      BACKDROP_SETTING_LIMITS.parallaxStrength.min,
      BACKDROP_SETTING_LIMITS.parallaxStrength.max
    ),
    seed: Math.trunc(finiteNumber(settings.seed, DEFAULT_BACKDROP_SETTINGS.seed))
  };
}

export function mergeBackdropSettings(
  stored: Partial<BackdropSettings> | undefined,
  fallback: BackdropSettings = DEFAULT_BACKDROP_SETTINGS
): BackdropSettings {
  if (stored === undefined) {
    return fallback;
  }
  return normalizeBackdropSettings({
    enabled: typeof stored.enabled === "boolean" ? stored.enabled : fallback.enabled,
    starCount: finiteNumber(stored.starCount ?? Number.NaN, fallback.starCount),
    brightness: finiteNumber(stored.brightness ?? Number.NaN, fallback.brightness),
    accentRatio: finiteNumber(stored.accentRatio ?? Number.NaN, fallback.accentRatio),
    accentBrightness: finiteNumber(
      stored.accentBrightness ?? Number.NaN,
      fallback.accentBrightness
    ),
    distancePadding: finiteNumber(
      stored.distancePadding ?? Number.NaN,
      fallback.distancePadding
    ),
    depthMultiplier: finiteNumber(
      stored.depthMultiplier ?? Number.NaN,
      fallback.depthMultiplier
    ),
    parallaxStrength: finiteNumber(
      stored.parallaxStrength ?? Number.NaN,
      fallback.parallaxStrength
    ),
    seed: finiteNumber(stored.seed ?? Number.NaN, fallback.seed)
  });
}
