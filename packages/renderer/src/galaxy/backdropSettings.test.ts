import { describe, expect, it } from "vitest";

import {
  DEFAULT_BACKDROP_SETTINGS,
  mergeBackdropSettings,
  normalizeBackdropSettings
} from "./backdropSettings";

describe("BackdropSettings", () => {
  it("normalizes settings into documented bounds", () => {
    const normalized = normalizeBackdropSettings({
      enabled: true,
      starCount: 9000,
      brightness: 9,
      accentRatio: 1,
      accentBrightness: 9,
      distancePadding: 9000,
      depthMultiplier: 9,
      parallaxStrength: 9,
      seed: 42.9
    });

    expect(normalized.starCount).toBe(3000);
    expect(normalized.brightness).toBe(2);
    expect(normalized.accentRatio).toBe(0.4);
    expect(normalized.accentBrightness).toBe(3);
    expect(normalized.distancePadding).toBe(1200);
    expect(normalized.depthMultiplier).toBe(3);
    expect(normalized.parallaxStrength).toBe(1);
    expect(normalized.seed).toBe(42);
  });

  it("merges partial settings with defaults", () => {
    const merged = mergeBackdropSettings({ starCount: 1200 });

    expect(merged.starCount).toBe(1200);
    expect(merged.brightness).toBe(DEFAULT_BACKDROP_SETTINGS.brightness);
    expect(merged.parallaxStrength).toBe(DEFAULT_BACKDROP_SETTINGS.parallaxStrength);
  });
});
