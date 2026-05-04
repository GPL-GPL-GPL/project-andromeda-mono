import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { DEFAULT_BACKDROP_SETTINGS, DEFAULT_DECORATION_SETTINGS } from "@andromeda/renderer";

import {
  applyRingCurve,
  applySizeCurve,
  DEFAULT_LAYOUT_SETTINGS,
  loadLayoutSettings,
  rawCurveValue,
  saveLayoutSettings,
  type LayoutSettings
} from "./layoutSettings";

interface InMemoryStorage {
  store: Record<string, string>;
  getItem: (key: string) => string | null;
  setItem: (key: string, value: string) => void;
  removeItem: (key: string) => void;
  clear: () => void;
  key: (index: number) => string | null;
  readonly length: number;
}

function makeStorage(): InMemoryStorage {
  const store: Record<string, string> = {};
  return {
    store,
    getItem: (key: string) => (key in store ? store[key] ?? null : null),
    setItem: (key: string, value: string) => {
      store[key] = value;
    },
    removeItem: (key: string) => {
      delete store[key];
    },
    clear: () => {
      for (const key of Object.keys(store)) {
        delete store[key];
      }
    },
    key: (index: number) => Object.keys(store)[index] ?? null,
    get length(): number {
      return Object.keys(store).length;
    }
  };
}

describe("rawCurveValue", () => {
  it("produces approximately the same output across modes for 1k LOC at the default multiplier", () => {
    const targets = ["log10", "log2", "linear", "sqrt", "cbrt"] as const;
    const values = targets.map((mode) => rawCurveValue(1_000, mode, 0.5));
    for (const value of values) {
      expect(value).toBeGreaterThan(2.5);
      expect(value).toBeLessThan(3.5);
    }
  });

  it("monotonically increases as LOC grows for log10 mode", () => {
    const a = rawCurveValue(100, "log10", 0.5);
    const b = rawCurveValue(10_000, "log10", 0.5);
    const c = rawCurveValue(1_000_000, "log10", 0.5);
    expect(a).toBeLessThan(b);
    expect(b).toBeLessThan(c);
  });

  it("treats non-finite or negative LOC as zero", () => {
    expect(rawCurveValue(-100, "log10", 0.5)).toBeCloseTo(Math.log10(10), 4);
    expect(rawCurveValue(0, "log10", 0.5)).toBeCloseTo(Math.log10(10), 4);
  });
});

describe("applySizeCurve", () => {
  it("matches the original formula at default settings (continuity guarantee)", () => {
    const radius = applySizeCurve(1500, DEFAULT_LAYOUT_SETTINGS.size);
    const expected = Math.log10(1510) * 1.6;
    expect(radius).toBeCloseTo(expected, 5);
  });

  it("clamps below min", () => {
    const radius = applySizeCurve(0, { ...DEFAULT_LAYOUT_SETTINGS.size, min: 5, max: 9 });
    expect(radius).toBe(5);
  });

  it("clamps above max", () => {
    const radius = applySizeCurve(50_000_000, { ...DEFAULT_LAYOUT_SETTINGS.size, max: 6 });
    expect(radius).toBe(6);
  });
});

describe("applyRingCurve", () => {
  it("applies the base offset before clamping", () => {
    const distance = applyRingCurve(0, DEFAULT_LAYOUT_SETTINGS.ringDistance);
    // log10(10) * 38 = 38; + 80 baseOffset = 118; falls inside [90, 280].
    expect(distance).toBeCloseTo(118, 1);
  });

  it("clamps a saturating LOC to max", () => {
    const distance = applyRingCurve(10_000_000, DEFAULT_LAYOUT_SETTINGS.ringDistance);
    expect(distance).toBe(280);
  });
});

describe("layout settings persistence", () => {
  let storage: InMemoryStorage;

  beforeEach(() => {
    storage = makeStorage();
    vi.stubGlobal("window", { localStorage: storage });
  });

  afterEach(() => {
    vi.unstubAllGlobals();
  });

  it("returns defaults when localStorage is empty", () => {
    expect(loadLayoutSettings()).toEqual(DEFAULT_LAYOUT_SETTINGS);
  });

  it("saves and round-trips settings", () => {
    const tweaked: LayoutSettings = {
      size: { ...DEFAULT_LAYOUT_SETTINGS.size, mode: "linear", max: 30, multiplier: 0.005 },
      ringDistance: { ...DEFAULT_LAYOUT_SETTINGS.ringDistance, mode: "sqrt", max: 600 },
      decorations: {
        ...DEFAULT_DECORATION_SETTINGS,
        homePlanetRadiusMultiplier: 1.8,
        haloShellMultiplier: 2.5
      },
      backdrop: { ...DEFAULT_BACKDROP_SETTINGS, starCount: 1200, parallaxStrength: 0.3 }
    };
    saveLayoutSettings(tweaked);
    const loaded = loadLayoutSettings();
    expect(loaded.size.mode).toBe("linear");
    expect(loaded.size.max).toBe(30);
    expect(loaded.ringDistance.mode).toBe("sqrt");
    expect(loaded.ringDistance.max).toBe(600);
    expect(loaded.decorations.homePlanetRadiusMultiplier).toBe(1.8);
    expect(loaded.decorations.haloShellMultiplier).toBe(2.5);
    // Untouched fields keep defaults.
    expect(loaded.decorations.shipOrbitBaseMultiplier).toBe(
      DEFAULT_DECORATION_SETTINGS.shipOrbitBaseMultiplier
    );
    expect(loaded.backdrop.starCount).toBe(1200);
    expect(loaded.backdrop.parallaxStrength).toBe(0.3);
  });

  it("falls back to defaults on corrupt JSON", () => {
    storage.setItem("andromeda-mono.layout.v1", "{not valid json");
    const loaded = loadLayoutSettings();
    expect(loaded).toEqual(DEFAULT_LAYOUT_SETTINGS);
  });

  it("merges partial stored payloads with defaults (forward compatibility)", () => {
    storage.setItem(
      "andromeda-mono.layout.v1",
      JSON.stringify({ size: { mode: "log2" } })
    );
    const loaded = loadLayoutSettings();
    expect(loaded.size.mode).toBe("log2");
    expect(loaded.size.multiplier).toBe(DEFAULT_LAYOUT_SETTINGS.size.multiplier);
    expect(loaded.ringDistance).toEqual(DEFAULT_LAYOUT_SETTINGS.ringDistance);
    expect(loaded.decorations).toEqual(DEFAULT_LAYOUT_SETTINGS.decorations);
    expect(loaded.backdrop).toEqual(DEFAULT_LAYOUT_SETTINGS.backdrop);
  });

  it("rejects unknown curve modes during merge", () => {
    storage.setItem(
      "andromeda-mono.layout.v1",
      JSON.stringify({ size: { mode: "garbage-mode" } })
    );
    const loaded = loadLayoutSettings();
    expect(loaded.size.mode).toBe(DEFAULT_LAYOUT_SETTINGS.size.mode);
  });

  it("merges partial backdrop settings with defaults", () => {
    storage.setItem(
      "andromeda-mono.layout.v1",
      JSON.stringify({ backdrop: { starCount: 1500, parallaxStrength: 9 } })
    );
    const loaded = loadLayoutSettings();
    expect(loaded.backdrop.starCount).toBe(1500);
    expect(loaded.backdrop.parallaxStrength).toBe(1);
    expect(loaded.backdrop.brightness).toBe(DEFAULT_BACKDROP_SETTINGS.brightness);
  });
});
