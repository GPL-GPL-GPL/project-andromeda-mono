import { describe, expect, it } from "vitest";
import { renderToStaticMarkup } from "react-dom/server";

import { DEFAULT_LAYOUT_SETTINGS } from "./layoutSettings";
import { LayoutAdjusterPanel } from "./LayoutAdjusterPanel";

describe("LayoutAdjusterPanel", () => {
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
  });
});
