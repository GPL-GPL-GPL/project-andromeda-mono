import { describe, expect, it } from "vitest";
import { renderToStaticMarkup } from "react-dom/server";

import { DEFAULT_LAYOUT_SETTINGS } from "./layoutSettings";
import { LayoutAdjusterPanel } from "./LayoutAdjusterPanel";

function expectControlDescribed(markup: string, control: string): void {
  expect(markup).toMatch(
    new RegExp(`data-control="${control}"[^>]*aria-describedby="[^"]+"`)
  );
}

function expectTooltipText(markup: string, tooltip: string): void {
  expect(markup).toContain(tooltip);
}

describe("LayoutAdjusterPanel", () => {
  it("renders custom hover tooltips for size curve parameters", () => {
    const markup = renderToStaticMarkup(
      <LayoutAdjusterPanel
        settings={{
          ...DEFAULT_LAYOUT_SETTINGS,
          size: { ...DEFAULT_LAYOUT_SETTINGS.size, mode: "power" }
        }}
        onChange={() => undefined}
        initialCollapsed={false}
        initialOpenSection="size"
      />
    );

    expect(markup).not.toContain("title=");
    expect(markup).toContain('role="tooltip"');
    expectControlDescribed(markup, "curve-mode");
    expectControlDescribed(markup, "power-exponent");
    expectControlDescribed(markup, "multiplier");
    expectControlDescribed(markup, "min");
    expectControlDescribed(markup, "max");
    expectTooltipText(markup, "Chooses the math curve used to turn lines of code into this layout value.");
    expectTooltipText(markup, "Sets the exponent used by the power curve mode.");
    expectTooltipText(markup, "Scales the raw curve output before min and max limits are applied.");
    expectTooltipText(markup, "Sets the smallest value this layout axis can produce.");
    expectTooltipText(markup, "Sets the largest value this layout axis can produce.");
  });

  it("renders custom hover tooltips for ring-distance parameters", () => {
    const markup = renderToStaticMarkup(
      <LayoutAdjusterPanel
        settings={DEFAULT_LAYOUT_SETTINGS}
        onChange={() => undefined}
        initialCollapsed={false}
        initialOpenSection="ringDistance"
      />
    );

    expect(markup).not.toContain("title=");
    expect(markup).toContain('role="tooltip"');
    expectControlDescribed(markup, "curve-mode");
    expectControlDescribed(markup, "base-offset");
    expectTooltipText(markup, "Chooses the math curve used to turn lines of code into this layout value.");
    expectTooltipText(markup, "Adds a fixed starting distance before the ring-distance curve is applied.");
  });

  it("renders home planet size controls with the decoration controls", () => {
    const markup = renderToStaticMarkup(
      <LayoutAdjusterPanel
        settings={DEFAULT_LAYOUT_SETTINGS}
        onChange={() => undefined}
        initialCollapsed={false}
        initialOpenSection="decorations"
      />
    );

    expect(markup).toContain('data-section="decorations"');
    expect(markup).toContain('data-control="decoration-homePlanetRadiusMultiplier"');
    expect(markup).not.toContain("title=");
    expectControlDescribed(markup, "decoration-homePlanetRadiusMultiplier");
    expectControlDescribed(markup, "decoration-haloShellMultiplier");
    expectControlDescribed(markup, "decoration-haloRingInnerMultiplier");
    expectControlDescribed(markup, "decoration-haloRingOuterMultiplier");
    expectControlDescribed(markup, "decoration-shipSizeMultiplier");
    expectControlDescribed(markup, "decoration-shipSizeFloor");
    expectControlDescribed(markup, "decoration-shipOrbitBaseMultiplier");
    expectControlDescribed(markup, "decoration-shipOrbitIndexStep");
    expectControlDescribed(markup, "decoration-labelOffsetMultiplier");
    expectControlDescribed(markup, "decoration-focusTargetRadiusRatio");
    expectTooltipText(markup, "Scales the agent home planet and its home-target orbit radius.");
    expectTooltipText(markup, "Scales the selected planet atmosphere shell relative to planet radius.");
    expectTooltipText(markup, "Sets the inner radius of the selected planet ring relative to planet radius.");
    expectTooltipText(markup, "Sets the outer radius of the selected planet ring relative to planet radius.");
    expectTooltipText(markup, "Scales active mission ships relative to their target planet radius.");
    expectTooltipText(markup, "Sets the minimum active mission ship size regardless of target planet size.");
    expectTooltipText(markup, "Sets the base active mission orbit radius relative to target planet radius.");
    expectTooltipText(markup, "Adds extra orbit spacing when multiple active ships share the same target.");
    expectTooltipText(markup, "Offsets project labels above each planet relative to planet radius.");
    expectTooltipText(markup, "Controls how large a focused planet appears in the viewport.");
  });

  it("renders backdrop controls when the backdrop section is open", () => {
    const markup = renderToStaticMarkup(
      <LayoutAdjusterPanel
        settings={DEFAULT_LAYOUT_SETTINGS}
        onChange={() => undefined}
        initialCollapsed={false}
        initialOpenSection="backdrop"
      />
    );

    expect(markup).toContain('data-section="backdrop"');
    expect(markup).toContain('data-control="backdrop-enabled"');
    expect(markup).toContain('data-control="backdrop-starCount"');
    expect(markup).toContain('data-control="backdrop-brightness"');
    expect(markup).toContain('data-control="backdrop-accentRatio"');
    expect(markup).toContain('data-control="backdrop-accentBrightness"');
    expect(markup).toContain('data-control="backdrop-distancePadding"');
    expect(markup).toContain('data-control="backdrop-depthMultiplier"');
    expect(markup).toContain('data-control="backdrop-parallaxStrength"');
    expect(markup).toContain('data-control="backdrop-seed"');
    expect(markup).toContain('data-control="reset-backdrop"');
    expect(markup).not.toContain("title=");
    expectControlDescribed(markup, "backdrop-enabled");
    expectControlDescribed(markup, "backdrop-starCount");
    expectControlDescribed(markup, "backdrop-brightness");
    expectControlDescribed(markup, "backdrop-accentRatio");
    expectControlDescribed(markup, "backdrop-accentBrightness");
    expectControlDescribed(markup, "backdrop-distancePadding");
    expectControlDescribed(markup, "backdrop-depthMultiplier");
    expectControlDescribed(markup, "backdrop-parallaxStrength");
    expectControlDescribed(markup, "backdrop-seed");
    expectTooltipText(markup, "Shows or hides the generated starfield backdrop.");
    expectTooltipText(markup, "Sets how many generated backdrop stars fill the skybox.");
    expectTooltipText(markup, "Controls the base brightness of generated backdrop stars.");
    expectTooltipText(markup, "Controls the share of backdrop stars using the accent token color.");
    expectTooltipText(markup, "Controls brightness for accent-colored backdrop stars.");
    expectTooltipText(markup, "Adds empty space between the furthest planet and the skybox.");
    expectTooltipText(markup, "Scales perceived skybox depth around the galaxy.");
    expectTooltipText(markup, "Controls how strongly the backdrop follows camera movement.");
    expectTooltipText(markup, "Changes the deterministic generated star pattern.");
  });
});
